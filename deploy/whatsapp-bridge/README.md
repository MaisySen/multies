# Multies Linked-Device WhatsApp Bridge (`multies-whatsapp-bridge`)

Opt-in self-hosted sidecar enabling QR-linked 1:1 and WhatsApp Group chat sync with Multies using MIT-licensed `@whiskeysockets/baileys`.

## Notice & Account Safety
- **Opt-in self-hosted track**: Official Meta WhatsApp Cloud API (including Coexistence) remains the primary supported path. Only deploy this sidecar if your team explicitly chooses a linked-device session.
- **Anti-ban protections**: Multies refuses automated AI/agent/MCP outbound sends and enforces per-channel human pacing limits on `linked_device` channels.
- **Encrypted auth state**: Paired keys are sealed at rest with AES-256-GCM (`src/crypto-store.mjs`).
- **Lease fencing**: Every webhook delivery and outbound send enforces monotonic `leaseEpoch` verification so stale sidecar instances pause cleanly on HTTP 409.
