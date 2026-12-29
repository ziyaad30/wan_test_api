import crypto from "node:crypto";

function getKey() {
  const secret = process.env.NANO_BANANA_STATE_SECRET || process.env.API_ACCESS_TOKEN;
  if (!secret) {
    throw new Error("Set NANO_BANANA_STATE_SECRET in Netlify environment variables.");
  }
  return crypto.createHash("sha256").update(secret, "utf8").digest();
}

export async function enc({ data }) {
  if (data == null) throw new Error("Data is required for encryption.");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getKey(), iv);
  const plaintext = Buffer.from(typeof data === "string" ? data : JSON.stringify(data), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const token = Buffer.concat([Buffer.from([1]), iv, tag, encrypted]).toString("base64url");
  return { uuid: token };
}

export async function dec({ uuid }) {
  if (typeof uuid !== "string" || !uuid) throw new Error("Task token is required.");
  try {
    const packed = Buffer.from(uuid, "base64url");
    if (packed.length < 30 || packed[0] !== 1) throw new Error("Invalid token format.");
    const iv = packed.subarray(1, 13);
    const tag = packed.subarray(13, 29);
    const encrypted = packed.subarray(29);
    const decipher = crypto.createDecipheriv("aes-256-gcm", getKey(), iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
    return { text: JSON.parse(plaintext) };
  } catch {
    throw new Error("Invalid or expired task_id. Ensure NANO_BANANA_STATE_SECRET has not changed.");
  }
}
