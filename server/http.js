import { Problem } from "./domain.js";

export function jsonResponse(value, status = 200, headers) {
  const result = new Headers(headers);
  result.set("Content-Type", "application/json; charset=utf-8");
  result.set("Cache-Control", "private, no-store");
  result.set("X-Content-Type-Options", "nosniff");
  return new Response(JSON.stringify(value), { status, headers: result });
}

export async function bodyOf(request, max = 150000) {
  if (Number(request.headers.get("Content-Length") || 0) > max)
    throw new Problem("This request is too large.", 413);
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for await (const chunk of request.body || []) {
    size += chunk.byteLength;
    if (size > max) throw new Problem("This request is too large.", 413);
    text += decoder.decode(chunk, { stream: true });
  }
  text += decoder.decode();
  try {
    const data = JSON.parse(text);
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {}
  throw new Problem("A JSON object is required.");
}

export function mutationOrigin(request, origin = new URL(request.url).origin) {
  if (
    request.headers.get("Origin") !== origin ||
    (request.headers.get("X-Bitbay-Request") ?? request.headers.get("X-Relaydeck-Request")) !== "1"
  )
    throw new Problem("This action must come from the workspace.", 403);
}
