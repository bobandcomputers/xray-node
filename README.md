# xray-node

Xray-core (VLESS + Reality) packaged as a Node.js app for app-hosting panels
that only offer runtimes like Node.js / Python / PHP — no Docker, no TUN.
Clients connect with **v2rayN / v2rayNG / Nekoray**.

## How it works

`start.js` does three things on boot:

1. Downloads the Xray-core binary (linux x64/arm64) into `bin/` if missing
2. Writes `config.json` from environment variables
3. Runs `xray run -c config.json`

The app listens on the platform's assigned port (`PORT` env, default 443).

## Deploy

1. Push this folder's contents to a repo (or upload as archive)
2. In the panel: source = your repo, runtime = **Node.js**, version 18+
3. Set environment variables (see table below)
4. Start. The first boot downloads Xray — watch the log for
   `Reality PUBLIC key (needed by clients): ...` and copy that key.

## Environment variables

| Variable | Required | Meaning |
|---|---|---|
| `XRAY_UUID` | **yes** | Client UUID. Generate: `cat /proc/sys/kernel/random/uuid` |
| `XRAY_PRIVKEY` | **yes** | Reality private key. Generate once: `xray x25519` (any machine with xray, or locally via the released binary) |
| `XRAY_PUBKEY` | no | The matching public key — printed to the log at boot if you skip this |
| `XRAY_SNI` | no | Borrowed TLS identity (default `www.microsoft.com`) |
| `XRAY_SHORTID` | no | Reality shortId, hex (default `0123456789abcdef` first 8) |
| `XRAY_PORT` | no | Inbound port if the platform doesn't set `PORT` |
| `XRAY_VERSION` | no | Xray-core release tag (default `v25.9.11`) |

`XRAY_UUID` and `XRAY_PRIVKEY` are required for a stable setup — without
`XRAY_PRIVKEY` a new key pair is generated on every restart and every client
config breaks.

## Import into v2rayN

Build the share link from your values:

```
vless://UUID@HOST:PORT?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.microsoft.com&fp=chrome&pbk=REALITY_PUBLIC_KEY&sid=0123456789abcdef&type=tcp#my-node
```

In v2rayN: **Servers → Import from clipboard**.

## Notes

- Works only over **TCP**. WireGuard / UDP is impossible on these hosts.
- Check the platform's ToS — many app hosts ban proxies and will terminate
  the deployment.
- `bin/` and `config.json` are created at runtime; you don't need to commit
  them (add to `.gitignore` if you fork this).
