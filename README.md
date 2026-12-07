# xray-node

Xray-core (VLESS + Reality) packaged as a Node.js app for app-hosting panels
that only offer runtimes like Node.js / Python / PHP — no Docker, no TUN.
Clients connect with **v2rayN / v2rayNG / Nekoray**.

## How it works

`index.js` does four things on boot:

1. Downloads the Xray-core binary (linux x64/arm64) into `bin/` if missing
2. Loads or creates the **identity** — UUID, Reality key pair and shortId —
   and saves it to `data/state.json` so it survives restarts
3. Writes `config.json` from that identity
4. Runs `xray run -c config.json` and prints the ready-made `vless://` link
   to the log

No environment variables are required. The only thing you do after start is
copy the `vless://` link from the log.

## Deploy

1. Push this folder's contents to a repo (or upload as archive)
2. In the panel: source = your repo, runtime = **Node.js**, version 18+
3. Set one optional env var if the platform gives your app a public hostname:
   `XRAY_HOST=your-app-host.example.com` — this only affects the link printed
   in the log; leave it out and replace the host in the link manually
4. Start. The first boot downloads Xray and generates the identity; the log
   shows a `=========== CLIENT CONFIG ===========` block with the full
   `vless://` link — paste it into v2rayN (**Servers → Import from clipboard**)

If the platform wipes the filesystem on restart, mount a volume at `./data/`
or set `XRAY_STATE=/path/to/volume/state.json`. Without persistence a new
key pair is generated each boot and clients must be re-imported.

## Environment variables (all optional)

| Variable | Meaning |
|---|---|
| `XRAY_HOST` | Public hostname used in the printed link |
| `XRAY_PUBLIC_PORT` | Public port if it differs from the app's internal port |
| `XRAY_TRANSPORT` | `ws` (default — works behind the platform's TLS proxy) or `reality` (needs a raw TCP port) |
| `XRAY_TLS` | `off` only if the proxy does NOT terminate TLS (default `on`) |
| `XRAY_PATH` | Fixed ws path instead of the generated one |
| `XRAY_PORT` | Inbound port override (default: `SERVER_PORT`, then `PORT`, then 443) |
| `XRAY_STATE` | Where the identity file lives (default `data/state.json`) |
| `XRAY_UUID` / `XRAY_PRIVKEY` / `XRAY_PUBKEY` / `XRAY_SHORTID` | Pin identity values manually instead of auto-generation |
| `XRAY_SNI` | Borrowed TLS identity for reality mode (default `www.microsoft.com`) |
| `XRAY_VERSION` | Xray-core release tag (default `v25.9.11`) |

Transport notes: app-hosting panels proxy your HTTPS domain through their own
TLS certificate, which breaks Reality handshakes — that's why the default is
`ws` (VLESS over WebSocket, TLS handled by the proxy). Switch to `reality`
only if your panel exposes a raw TCP port that is directly reachable from
the internet.

## Import into v2rayN

Copy the `vless://` link from the log → **Servers → Import from clipboard**.
To build it by hand instead:

```
vless://UUID@HOST:PORT?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.microsoft.com&fp=chrome&pbk=REALITY_PUBLIC_KEY&sid=SHORTID&type=tcp#my-node
```

## Notes

- Works only over **TCP**. WireGuard / UDP is impossible on these hosts.
- Check the platform's ToS — many app hosts ban proxies and will terminate
  the deployment.
- `bin/` and `config.json` are created at runtime; you don't need to commit
  them (add to `.gitignore` if you fork this).
