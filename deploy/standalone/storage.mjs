import http from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { initializeMemory, memoryOperation } from "../../server/memory-store.js";
import { mailOperation } from "../../server/mail-store.js";
import { Problem } from "../../server/domain.js";
import { validTenant } from "../../server/tenants.js";

const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });
function request(path, method = "GET", body, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: join(process.env.SOCKETS, "store"), path, method,
      signal: AbortSignal.timeout(50000), agent, headers,
    }, res => {
      const chunks = [];
      res.on("data", b => chunks.push(b));
      res.on("error", reject);
      res.on("end", () => {
        const status = res.statusCode;
        if (status === 507)
          return reject(new Problem("Storage writeback limit reached. Retry after the archive recovers.", 503));
        if (![200, 304, 404, 412].includes(status))
          return reject(new Problem("Storage unavailable. Retry with the same request ID.", 503));
        resolve({ status, tag: res.headers.etag, data: Buffer.concat(chunks) });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

// Revalidate on every mutable read. The ETag includes the committed sequence
// so even A -> B -> A cannot match an ancient workspace transaction.
export function bucket() {
  const hot = new Map();
  let bytes = 0;
  function cache(key, o) {
    bytes -= hot.get(key)?.size || 0;
    hot.delete(key);
    if (o && o.size <= 2 ** 20) {
      hot.set(key, o);
      bytes += o.size;
    }
    while (bytes > 32 * 2 ** 20 || hot.size > 2048) {
      const k = hot.keys().next().value;
      bytes -= hot.get(k).size;
      hot.delete(k);
    }
    return o;
  }
  return {
    async get(key) {
      const old = hot.get(key);
      const r = await request("/object?k=" + encodeURIComponent(key), "GET", undefined,
        old ? { "If-None-Match": old.httpEtag } : {});
      if (r.status === 304) return old;
      if (r.status === 404) return null;
      return cache(key, { httpEtag: r.tag, body: r.data, size: r.data.length });
    },
    async put(key, value, { onlyIf = new Headers() } = {}) {
      const b = Buffer.from(value);
      const match = onlyIf.get("If-Match") || onlyIf.get("If-None-Match");
      const r = await request("/object?k=" + encodeURIComponent(key), "PUT", b,
        match ? { "If-Match": match } : {});
      if (r.status === 412) return null;
      return cache(key, { httpEtag: r.tag, body: b, size: b.length });
    },
    async keys(prefix, suffix = "") {
      return JSON.parse((await request("/keys?" + new URLSearchParams({ prefix, suffix }))).data);
    },
  };
}

// Serialize one SQLite image per workspace. A failed CAS discards the whole
// uncommitted image. No independent, SSD-only SQL state can survive failover.
const locks = new Map();
export async function database(git, key, write, operation) {
  const prior = locks.get(key);
  const { promise, resolve } = Promise.withResolvers();
  locks.set(key, promise);
  await prior;
  try {
    const saved = await git.get(key);
    const db = new DatabaseSync(":memory:");
    try {
      if (saved) db.deserialize(saved.body);
      db.exec("PRAGMA temp_store=MEMORY; BEGIN");
      const value = operation(db);
      db.exec("COMMIT");
      if (write) {
        const image = db.serialize();
        if (saved && saved.body.equals(image)) return value;
        const onlyIf = new Headers(saved ? { "If-Match": saved.httpEtag } : { "If-None-Match": "*" });
        if (!await git.put(key, image, { onlyIf }))
          throw new Problem("Database changed. Retry this operation.", 409);
      }
      return value;
    } finally {
      db.close();
    }
  } finally {
    resolve();
    if (locks.get(key) === promise) locks.delete(key);
  }
}
export function workspaces(git) {
  return {
    getByName(id) {
      if (!validTenant(id)) throw Error("Invalid tenant");
      function run(name, write, f) {
        return database(git, "sql/" + id + "/" + name, write, db =>
          f((statement, ...args) => db.prepare(statement).all(...args)));
      }
      return {
        memory: r => run("memory", ["index", "contribute"].includes(r.op), sql => {
          initializeMemory(sql);
          return memoryOperation(sql, r);
        }),
        mail: r => run("mail", !["list", "get"].includes(r.op), sql => mailOperation(sql, r)),
      };
    },
  };
}
