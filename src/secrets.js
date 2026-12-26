// AES-256-GCM. Only someone holding SOURCES_KEY can turn a code back into a link.
const crypto = require("crypto");

const PREFIX = "enc:";

function key() {
  const secret = process.env.SOURCES_KEY;
  return secret ? crypto.createHash("sha256").update(secret).digest() : null;
}

function seal(text) {
  const k = key();
  if (!k) return "";
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", k, iv);
  const body = Buffer.concat([cipher.update(String(text), "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

// Returns "" for a missing key, a wrong key or an altered code.
function open(code) {
  const k = key();
  if (!k || !String(code).startsWith(PREFIX)) return "";
  try {
    const raw = Buffer.from(String(code).slice(PREFIX.length), "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", k, raw.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

module.exports = { PREFIX, seal, open };
