import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Derives a 32-byte AES-256-GCM key from an explicit master secret string. */
export function deriveBridgeKey(masterSecret) {
  if (typeof masterSecret !== "string" || masterSecret.length < 16) {
    throw new Error("BRIDGE_MASTER_KEY must be at least 16 characters.");
  }
  return crypto.createHash("sha256").update(masterSecret, "utf8").digest();
}

/** Encrypts any JSON-serializable session payload with AES-256-GCM and a fresh 12-byte IV. */
export function encryptAuthState(keyBuf, payload) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyBuf, iv);
  const plain = Buffer.from(JSON.stringify(payload), "utf8");
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64");
}

/** Decrypts and authenticates an AES-256-GCM blob, throwing on any tampering or wrong key. */
export function decryptAuthState(keyBuf, encodedBlob) {
  const raw = Buffer.from(encodedBlob, "base64");
  if (raw.byteLength < 29) throw new Error("Encrypted auth blob is truncated.");
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", keyBuf, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plain.toString("utf8"));
}

/** Creates an encrypted disk-backed key-value store for WhatsApp linked-device auth state. */
export function createEncryptedAuthStore(dir, masterSecret) {
  const keyBuf = deriveBridgeKey(masterSecret);
  fs.mkdirSync(dir, { recursive: true });
  const fileFor = (name) => path.join(dir, `${String(name).replace(/[^A-Za-z0-9_.-]/g, "_")}.enc`);

  return {
    get(name) {
      const target = fileFor(name);
      if (!fs.existsSync(target)) return null;
      return decryptAuthState(keyBuf, fs.readFileSync(target, "utf8"));
    },
    set(name, value) {
      fs.writeFileSync(fileFor(name), encryptAuthState(keyBuf, value), { mode: 0o600 });
    },
    del(name) {
      const target = fileFor(name);
      if (fs.existsSync(target)) fs.unlinkSync(target);
    },
  };
}
