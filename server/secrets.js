import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { check } from "./domain.js";

export function key(context, tenant, id) {
  check(
    context.emailSecret?.length >= 32,
    "Workspace encryption is unavailable.",
    503,
  );
  return createHmac("sha256", context.emailSecret)
    .update("integration/v1/" + tenant + "/" + id)
    .digest();
}
export function seal(value, k) {
  const nonce = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", k, nonce);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString("base64");
}
export function unseal(value, k) {
  const data = Buffer.from(value, "base64"),
    dec = createDecipheriv("aes-256-gcm", k, data.subarray(0, 12));
  dec.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([dec.update(data.subarray(28)), dec.final()]);
}
