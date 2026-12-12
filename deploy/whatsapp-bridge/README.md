# Multies Linked-Device WhatsApp Bridge (`multies-whatsapp-bridge`)

Multi-tenant sidecar enabling **8-digit phone-number pairing codes** (same-phone setup on mobile) and **QR-linked 1:1 and WhatsApp Group chat sync** with Multies using MIT-licensed `@whiskeysockets/baileys`.

## 2-Minute Managed Deploy (1-Tap Connect for All Workspaces)

1. Deploy `deploy/whatsapp-bridge` using the included [`render.yaml`](./render.yaml) on Render's Free Tier (`$0/mo`, `/tmp/wa-auth`). Multies' Production and Staging Worker crons automatically ping `/health` to keep the container warm.
2. Copy the generated service URL and `BRIDGE_ADMIN_SECRET`.
3. Set the single Worker secret on Multies (fits under Cloudflare's 128 text-binding cap):

```bash
npx wrangler secret put WHATSAPP_BRIDGE_CONFIG
# Paste JSON: {"url":"https://your-bridge.onrender.com","secret":"<BRIDGE_ADMIN_SECRET>"}
```

Once `WHATSAPP_BRIDGE_CONFIG` is set, admins can connect personal or Business WhatsApp in ~10 seconds directly from Web (`Settings -> Channels` / `Settings -> Connections`) and Mobile (`WhatsApp & Channels` / `Connections`) without entering any URL.

## Self-Hosted Single-Tenant Mode

Set `MULTIES_CHANNEL_ID`, `MULTIES_BRIDGE_SECRET`, `BRIDGE_MASTER_KEY`, and `MULTIES_WEBHOOK_URL` as described in [`docker-compose.yml`](./docker-compose.yml) to isolate a single workspace's WhatsApp device on your own host.

## Notice & Account Safety
- **Opt-in linked-device track**: Official Meta WhatsApp Cloud API (including Coexistence) remains available whenever `META_*` keys are configured.
- **Anti-ban protections**: Multies refuses automated AI/agent/MCP outbound sends and enforces per-channel human pacing limits (10 sends/min) on `linked_device` channels.
- **Encrypted auth state**: Paired keys and the multi-tenant session registry are sealed at rest with AES-256-GCM (`src/crypto-store.mjs`).
- **Lease fencing**: Every webhook delivery, pairing code request, and outbound send enforces monotonic `leaseEpoch` verification so stale sidecar instances pause cleanly on HTTP 409.
