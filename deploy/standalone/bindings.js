// Loaded as an ES module inside workerd. Its only outbound capability is
// this app's own Unix-socket service, never Bitbay's object-store bridge.
import { env } from "cloudflare:workers";
export const wasm = WebAssembly;
async function call(path, body) {
  const r = await env.STORAGE.fetch("http://storage/" + path, { method: "POST", body });
  if (!r.ok) throw Error("App storage operation failed");
  return r;
}
function statement(sql, args = []) {
  const query = { sql, args };
  async function all() { return (await sqlite.batch([query]))[0]; }
  return {
    ...query, bind: (...args) => statement(sql, args), all, run: all,
    async first(column) {
      const row = (await all()).results[0];
      return column ? row?.[column] ?? null : row ?? null;
    },
    async raw() { return (await all()).results.map(Object.values); },
  };
}
export const sqlite = env.SQL === "on" ? {
  prepare: statement,
  async batch(queries) {
    return (await call("sql", JSON.stringify(queries.map(({ sql, args }) => ({ sql, args }))))).json();
  },
} : undefined;

export const objects = env.OBJECTS === "on" ? {
  async put(key, data) {
    return (await call("put?k=" + encodeURIComponent(key), data)).json();
  },
  async get(key) {
    const r = await call("get?k=" + encodeURIComponent(key));
    if (r.status === 204) return null;
    return { key, body: r.body, size: Number(r.headers.get("Content-Length")),
      text: () => r.text(), json: () => r.json(), arrayBuffer: () => r.arrayBuffer() };
  },
  async delete(key) { await call("delete?k=" + encodeURIComponent(key)); },
  async list(options = {}) {
    return (await call("list", JSON.stringify(options))).json();
  },
} : undefined;
