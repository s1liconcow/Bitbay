import { Buffer } from "node:buffer";
import { check } from "./domain.js";

export const zero = "0".repeat(40);
export const maxBytes = 8 * 1024 * 1024;
export const pkt = (s) => {
  const b = Buffer.from(s);
  return Buffer.concat([
    Buffer.from((b.length + 4).toString(16).padStart(4, "0")),
    b,
  ]);
};
export const flush = Buffer.from("0000");
export function unpackLines(b) {
  let i = 0;
  const lines = [];
  while (i + 4 <= b.length) {
    const hdr = b.subarray(i, i + 4).toString();
    check(/^[0-9a-f]{4}$/i.test(hdr), "Invalid Git packet.");
    const n = parseInt(hdr, 16);
    i += 4;
    if (n === 0) break;
    check(n >= 4 && i + n - 4 <= b.length, "Incomplete Git packet.");
    lines.push(
      b
        .subarray(i, i + n - 4)
        .toString()
        .replace(/\n$/, ""),
    );
    i += n - 4;
  }
  return { lines, offset: i };
}
export async function boundedBytes(request, limit = maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body || []) {
    size += chunk.length;
    check(size <= limit, "Request is too large.", 413);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
