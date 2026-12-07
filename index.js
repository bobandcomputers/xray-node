// Downloads Xray-core on first boot, writes config.json from env vars,
// then execs the xray binary. Designed for unprivileged Node.js app hosts
// where the platform forwards TCP to one app port.
const { execFileSync, spawnSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const os = require("os");
const https = require("https");

const ROOT = __dirname;
const BIN_DIR = path.join(ROOT, "bin");
const XRAY = path.join(BIN_DIR, "xray");
const CONFIG = path.join(ROOT, "config.json");
// Identity is persisted here so UUID and Reality keys survive restarts.
// Point XRAY_STATE at a mounted volume if the platform wipes the disk.
const STATE_FILE =
  process.env.XRAY_STATE || path.join(ROOT, "data", "state.json");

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
// Port: prefer explicit XRAY_PORT, then this platform's SERVER_PORT
// (Pterodactyl-style panels), then generic PORT, then 443.
const PORT =
  process.env.XRAY_PORT || process.env.SERVER_PORT || process.env.PORT || "443";
const ENV = {
  PORT,
  // "ws" works behind TLS-terminating proxies (bot-hosting domains);
  // "reality" needs a raw TCP port reachable from the internet.
  TRANSPORT: (process.env.XRAY_TRANSPORT || "ws").toLowerCase(),
  TLS: (process.env.XRAY_TLS || "on").toLowerCase(),
  PUBLIC_HOST: process.env.XRAY_HOST || "",
  PUBLIC_PORT: process.env.XRAY_PUBLIC_PORT || PORT,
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

// ---------- 2. identity: auto-generated, persisted across restarts ----------
function loadIdentity() {
  // Env overrides still win, for people who want to pin values manually.
  if (process.env.XRAY_UUID) {
    return {
      uuid: process.env.XRAY_UUID,
      privateKey: process.env.XRAY_PRIVKEY || "",
      publicKey: process.env.XRAY_PUBKEY || "",
      shortId: process.env.XRAY_SHORTID || crypto.randomBytes(8).toString("hex"),
      path: process.env.XRAY_PATH || "/" + crypto.randomBytes(6).toString("hex"),
    };
  }

  if (fs.existsSync(STATE_FILE)) {
    try {
      const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
      if (s.uuid && s.privateKey && s.publicKey) {
        if (!s.path) {
          // state from an older version - add the ws path and re-save
          s.path = "/" + crypto.randomBytes(6).toString("hex");
          fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
          fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
        }
        log(`reusing identity from ${STATE_FILE} (uuid ${s.uuid})`);
        return s;
      }
    } catch {
      log("state file unreadable - regenerating identity");
    }
  }

  const id = {
    uuid: crypto.randomUUID(),
    shortId: crypto.randomBytes(8).toString("hex"),
    // WebSocket path for ws transport; random so it's not guessable
    path: "/" + crypto.randomBytes(6).toString("hex"),
    privateKey: "",
    publicKey: "",
  };

  const gen = spawnSync(XRAY, ["x25519"], { encoding: "utf8" });
  if (gen.status !== 0) fail(`xray x25519 failed: ${gen.stderr}`);
  // Newer Xray prints `PrivateKey:` and `Password:` (the public key in
  // base64.RawURLEncoding); older versions printed `Private key:` /
  // `Public key:`. Accept both.
  id.privateKey = gen.stdout.match(/Private[Kk]ey:\s*(\S+)/)?.[1] || "";
  id.publicKey =
    gen.stdout.match(/Public key:\s*(\S+)/)?.[1] ||
    gen.stdout.match(/Password:\s*(\S+)/)?.[1] || "";
  if (!id.privateKey || !id.publicKey) fail("could not parse xray x25519 output");

  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(id, null, 2));
  log(`new identity generated and saved to ${STATE_FILE}`);
  return id;
}

// ---------- 3. generate config ----------
function writeConfig(id) {
  const stream =
    ENV.TRANSPORT === "reality"
      ? {
          network: "tcp",
          security: "reality",
          realitySettings: {
            show: false,
            dest: `${ENV.SNI}:443`,
            xver: 0,
            serverNames: [ENV.SNI],
            privateKey: id.privateKey,
            shortIds: [id.shortId],
          },
        }
      : {
          network: "ws",
          security: "none", // TLS is handled by the platform's proxy
          wsSettings: { path: id.path },
        };

  const config = {
    log: { loglevel: ENV.LOG_LEVEL },
    inbounds: [
      {
        tag: `vless-${ENV.TRANSPORT}`,
        listen: "0.0.0.0",
        port: Number(ENV.PORT),
        protocol: "vless",
        settings: {
          clients: [{ id: id.uuid, flow: ENV.TRANSPORT === "reality" ? ENV.FLOW : "" }],
          decryption: "none",
        },
        streamSettings: stream,
      },
    ],
    outbounds: [
      { tag: "direct", protocol: "freedom" },
      { tag: "block", protocol: "blackhole" },
    ],
  };

  fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));
  log(`config written to ${CONFIG} (transport ${ENV.TRANSPORT}, port ${ENV.PORT})`);
  return id;
}

// ---------- 4. run ----------
function buildLink(id) {
  const host = ENV.PUBLIC_HOST || "<your-app-host>";
  if (ENV.TRANSPORT === "reality") {
    return (
      `vless://${id.uuid}@${host}:${ENV.PUBLIC_PORT}` +
      `?encryption=none&flow=${ENV.FLOW}&security=reality&sni=${ENV.SNI}` +
      `&fp=chrome&pbk=${id.publicKey}&sid=${id.shortId}&type=tcp#xray-node`
    );
  }
  const security = ENV.TLS === "off" ? "none" : "tls";
  let q =
    `encryption=none&security=${security}&type=ws` +
    `&host=${host}&path=${encodeURIComponent(id.path)}`;
  if (security === "tls") q += `&sni=${host}`;
  return `vless://${id.uuid}@${host}:${ENV.PUBLIC_PORT}?${q}#xray-node`;
}

(async () => {
  await ensureBinary();
  const id = writeConfig(loadIdentity());

  log("");
  log("=========== CLIENT CONFIG ===========");
  log(buildLink(id));
  log("transport: " + ENV.TRANSPORT);
  log("uuid:      " + id.uuid);
  log("host:      " + (ENV.PUBLIC_HOST || "(set XRAY_HOST to fill this in)"));
  if (ENV.TRANSPORT === "reality") {
    log("publicKey: " + id.publicKey);
    log("shortId:   " + id.shortId);
    log("sni:       " + ENV.SNI);
  } else {
    log("path:      " + id.path);
  }
  log("=====================================");
  log("");

  log(`starting xray on port ${ENV.PORT}`);
  const r = run(XRAY, ["run", "-c", CONFIG, "-format", "json"]);
  // xray exiting normally shouldn't happen; surface its status to the platform
  process.exit(r.status ?? 1);
})().catch((e) => fail(e.message));
