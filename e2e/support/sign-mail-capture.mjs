#!/usr/bin/env node
/**
 * Local-only SMTP receiver for e-sign browser tests. It accepts mail on loopback, writes the test outbox,
 * and never relays. Use with SMTP_HOST=127.0.0.1 and SMTP_PORT pointing here, not the LogOutbound driver.
 */
import { createServer } from "node:net";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import PostalMime from "postal-mime";

const port = Number(process.argv[2] ?? 8875);
const outbox = process.argv[3] ?? ".data/sign-e2e-outbox";
mkdirSync(outbox, { recursive: true });
let count = 0;

createServer((socket) => {
  socket.setTimeout(10_000, () => socket.destroy());
  socket.on("error", () => socket.destroy());
  const line = (s) => socket.write(`${s}\r\n`);
  let recipients = [];
  let data = null;
  let size = 0;
  line("220 localhost test mailbox");
  const lines = createInterface({ input: socket, crlfDelay: Infinity });
  lines.on("line", async (s) => {
    if (data) {
      if (s === ".") {
        const message = data.join("\r\n");
        const to = recipients;
        data = null;
        recipients = [];
        try {
          const { subject, text, attachments } = await PostalMime.parse(message);
          const attachmentHashes = attachments.map(({ content }) => createHash("sha256").update(Buffer.from(content)).digest("hex"));
          writeFileSync(join(outbox, `${Date.now()}-${String(++count).padStart(6, "0")}.json`), JSON.stringify({ to, subject, text, attachmentHashes }), { mode: 0o600 });
          line("250 accepted into the synthetic outbox");
        } catch { line("451 could not capture test mail"); }
      } else {
        size += Buffer.byteLength(s) + 2;
        if (size > 8 * 1024 * 1024) { socket.end("552 test message too large\r\n"); return; }
        data.push(s.startsWith("..") ? s.slice(1) : s);
      }
      return;
    }
    if (/^(EHLO|HELO) /i.test(s)) line("250 localhost");
    else if (/^MAIL FROM:/i.test(s)) { recipients = []; line("250 ok"); }
    else if (/^RCPT TO:/i.test(s)) {
      const recipient = /<([^<>]+@example\.com)>/i.exec(s)?.[1];
      if (!recipient) line("550 only example.com fixture recipients accepted");
      else { recipients.push(recipient.toLowerCase()); line("250 ok"); }
    } else if (/^DATA$/i.test(s) && recipients.length) { data = []; size = 0; line("354 end with a single dot"); }
    else if (/^RSET$/i.test(s)) { recipients = []; line("250 ok"); }
    else if (/^QUIT$/i.test(s)) socket.end("221 bye\r\n");
    else line("502 not supported");
  });
}).listen(port, "127.0.0.1", () => console.log(`Sign test mailbox on 127.0.0.1:${port}`));
