import { createHash } from "node:crypto";

const digest = value => createHash("sha256").update(value).digest("hex");
const chunk = 64 * 1024;

// Bitbay's private run-trace protocol. Only the existing lease-checked
// server functions call this adapter. A single conditional tail update
// commits each idempotency receipt and the corresponding byte offset.
export function traces(git) {
  return {
    TRACE_URL: "https://in-process.invalid", TRACE_TOKEN: "internal",
    async traceFetch(url, { method, headers, body }) {
      const base = "traces/" + digest(url.pathname) + "/";
      const key = base + "tail";
      if (method === "GET") {
        const saved = await git.get(key);
        if (!saved) return new Response(null, { status: 404 });
        const { parts, tail, length } = JSON.parse(saved.body);
        const [, from, through] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range);
        const start = Number(from), end = Math.min(length, Number(through) + 1);
        if (start >= end) return new Response(null, { status: 416 });
        const bytes = [];
        for (let n = Math.floor(start / chunk); n * chunk < end; n++) {
          const data = n < parts.length ? (await git.get(base + parts[n])).body : Buffer.from(tail, "base64");
          bytes.push(data.subarray(Math.max(0, start - n * chunk), end - n * chunk));
        }
        return new Response(Buffer.concat(bytes), {
          status: 206, headers: { "Content-Range": `bytes ${start}-${end - 1}/${length}` },
        });
      }
      const id = headers["Idempotency-Key"], sum = digest(body);
      for (let i = 0; i < 12; i++) {
        const saved = await git.get(key);
        const state = saved ? JSON.parse(saved.body) : { parts: [], tail: "", length: 0, seen: {} };
        if (Object.hasOwn(state.seen, id))
          return new Response(null, { status: state.seen[id] === sum ? 200 : 409 });
        let data = Buffer.concat([Buffer.from(state.tail, "base64"), Buffer.from(body)]);
        if (data.length >= chunk) {
          const part = data.subarray(0, chunk), name = digest(part);
          await git.put(base + name, part, { onlyIf: new Headers({ "If-None-Match": "*" }) });
          state.parts.push(name);
          data = data.subarray(chunk);
        }
        state.tail = data.toString("base64");
        state.length += Buffer.byteLength(body);
        state.seen[id] = sum;
        const onlyIf = new Headers(saved ? { "If-Match": saved.httpEtag } : { "If-None-Match": "*" });
        if (await git.put(key, JSON.stringify(state), { onlyIf })) return new Response(null, { status: 201 });
      }
      return new Response(null, { status: 503 });
    },
  };
}
