// Downloads Xray-core on first boot, writes config.json from env vars,
// then execs the xray binary. Designed for unprivileged Node.js app hosts
// where the platform forwards TCP to one app port.
const { execFileSync, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");
const https = require("https");

const ROOT = __dirname;
const BIN_DIR = path.join(ROOT, "bin");
const XRAY = path.join(BIN_DIR, "xray");
const CONFIG = path.join(ROOT, "config.json");

// ---------- helpers ----------
function log(msg) {
  console.log(`[xray-node] ${msg}`);
}

function fail(msg) {
  console.error(`[xray-node] FATAL: ${msg}`);
  process.exit(1);
}

// Plain-https download (follows redirects) without external deps.
function download(url, dest) {
  return new Promise((resolve, reject) => {
    const get = (u, redirects) => {
      if (redirects > 5) return reject(new Error("too many redirects"));
      https
        .get(u, { headers: { "User-Agent": "xray-node" } }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            return get(res.headers.location, redirects + 1);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`HTTP ${res.statusCode} for ${u}`));
          }
          const out = fs.createWriteStream(dest);
          res.pipe(out);
          out.on("finish", () => out.close(resolve));
          out.on("error", reject);
        })
        .on("error", reject);
    };
    get(url, 0);
  });
}

// Run a command, inheriting stdio.
function run(cmd, args) {
  return spawnSync(cmd, args, { stdio: "inherit" });
}

// ---------- config from env ----------
const ENV = {
  PORT: process.env.PORT || process.env.XRAY_PORT || "443",
  UUID:
    process.env.XRAY_UUID ||
    // Deterministic fallback so first boot works without setup.
    // REPLACE on a real deployment - see README.
    "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  SNI: process.env.XRAY_SNI || "www.microsoft.com",
  FLOW: process.env.XRAY_FLOW || "xtls-rprx-vision",
  LOG_LEVEL: process.env.XRAY_LOGLEVEL || "warning",
};

// ---------- 1. fetch xray binary if missing ----------
async function ensureBinary() {
  if (fs.existsSync(XRAY)) {
    log("xray binary already present, skipping download");
    return;
  }
  fs.mkdirSync(BIN_DIR, { recursive: true });

  const arch = os.arch() === "arm64" ? "arm64" : "64";
  const version = process.env.XRAY_VERSION || "v25.9.11";
  const file = `Xray-linux-${arch}.zip`;
  const url = `https://github.com/XTLS/Xray-core/releases/download/${version}/${file}`;
  const zip = path.join(BIN_DIR, file);

  log(`downloading ${url}`);
  await download(url, zip);

  // unzip -o into BIN_DIR (busybox hosts may lack unzip; try python as fallback)
  const unzip = run("unzip", ["-o", zip, "xray", "-d", BIN_DIR]);
  if (unzip.status !== 0) {
    log("unzip failed, trying python3 fallback");
    const py = run("python3", [
      "-c",
      `import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extract("xray", sys.argv[2])`,
      zip,
      BIN_DIR,
    ]);
    if (py.status !== 0) fail("could not unzip xray (no unzip or python3?)");
  }

  fs.chmodSync(XRAY, 0o755);
  fs.rmSync(zip, { force: true });
  log("xray binary ready");
}

// ---------- 2. generate config ----------
function writeConfig() {
  // shortId: 8 hex chars (Xray accepts up to 16)
  const shortId = process.env.XRAY_SHORTID || "0123456789abcdef".slice(0, 8);
  // publicKey must be the Reality key pair's public half; without it
  // clients cannot connect. Generate a pair if not provided.
  const config = {
    log: { loglevel: ENV.LOG_LEVEL },
    inbounds: [
      {
        tag: "vless-reality",
        listen: "0.0.0.0",
        port: Number(ENV.PORT),
        protocol: "vless",
        settings: {
          clients: [{ id: ENV.UUID, flow: ENV.FLOW }],
          decryption: "none",
        },
        streamSettings: {
          network: "tcp",
          security: "reality",
          realitySettings: {
            show: false,
            dest: `${ENV.SNI}:443`,
            xver: 0,
            serverNames: [ENV.SNI],
            privateKey: process.env.XRAY_PRIVKEY || "",
            shortIds: [shortId],
          },
        },
      },
    ],
    outbounds: [
      { tag: "direct", protocol: "freedom" },
      { tag: "block", protocol: "blackhole" },
    ],
  };

  // Reality requires a real key pair; generate with `xray x25519` on first boot.
  if (!process.env.XRAY_PRIVKEY) {
    log("XRAY_PRIVKEY not set - generating a Reality key pair");
    const gen = spawnSync(XRAY, ["x25519"], { encoding: "utf8" });
    if (gen.status !== 0) fail(`xray x25519 failed: ${gen.stderr}`);
    // Newer Xray prints `PrivateKey:` and `Password:` (the public key in
    // base64.RawURLEncoding); older versions printed `Private key:` /
    // `Public key:`. Accept both.
    const priv = gen.stdout.match(/Private[Kk]ey:\s*(\S+)/)?.[1];
    const pub =
      gen.stdout.match(/Public key:\s*(\S+)/)?.[1] ||
      gen.stdout.match(/Password:\s*(\S+)/)?.[1];
    if (!priv || !pub) fail("could not parse xray x25519 output");
    config.inbounds[0].streamSettings.realitySettings.privateKey = priv;
    log(`Reality PUBLIC key (needed by clients): ${pub}`);
    log("Save it - it changes on every boot unless you set XRAY_PRIVKEY + XRAY_PUBKEY.");
  }

  fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));
  log(`config written to ${CONFIG} (port ${ENV.PORT}, sni ${ENV.SNI})`);
}

// ---------- 3. run ----------
(async () => {
  await ensureBinary();
  writeConfig();

  log(`starting xray on port ${ENV.PORT}`);
  const r = run(XRAY, ["run", "-c", CONFIG, "-format", "json"]);
  // xray exiting normally shouldn't happen; surface its status to the platform
  process.exit(r.status ?? 1);
})().catch((e) => fail(e.message));
