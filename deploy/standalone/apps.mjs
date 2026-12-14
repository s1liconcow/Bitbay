import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile, mkdtemp, access } from "node:fs/promises";
import http from "node:http";
import { join, resolve } from "node:path";
import { constants } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { siteFiles } from "../../server/cloudflare.js";
import { GitStore, validPath, boundedBytes } from "../../server/git.js";
import { appStorage, tenantStorage, validTenant } from "../../server/tenants.js";
import { workspaceClosed } from "../../server/auth-store.js";
import { database } from "./storage.mjs";

// Only explicitly pinned, published Git commits qualify. A branch update,
// unapproved candidate or demo never becomes executable by changing a ref.
export async function approved(env, spec) {
  const { workspace, repo, head, release, directory = "", worker, objects, sqlite } = spec;
  if (!validTenant(workspace) || workspace.startsWith("demo-") || !/^[a-z0-9][a-z0-9-]*$/.test(repo) ||
      !/^[0-9a-f]{40}$/.test(head) || !release || (!directory && !worker) ||
      [worker, objects, sqlite].some(v => v !== undefined && typeof v !== "boolean") ||
      (!worker && (sqlite || objects)) ||
      (directory && directory !== "." && (!validPath(directory) || /(^|\/)\./.test(directory))))
    throw Error("Invalid app pin");
  const root = appStorage(env), storage = tenantStorage(root, workspace);
  if (await workspaceClosed(root, workspace)) throw Error("Workspace closed");
  const raw = await storage.get("workspace.json");
  if (!raw) throw Error("Unknown workspace");
  const state = JSON.parse(Buffer.from(raw.body));
  if (!state.repos.some(r => r.id === repo && !r.skillLibrary) ||
      !state.releases?.some(r => r.id === release && r.repo === repo && r.head === head && r.deployStatus !== "Rolled back"))
    throw Error("No matching published release");
  return siteFiles(new GitStore(storage, repo), head, { directory, app: worker });
}

function sqlBatch(db, queries) {
  if (!Array.isArray(queries) || !queries.length || queries.length > 64) throw Error("Invalid batch");
  // Keep SQL confined to the app image. In particular, ATTACH, VACUUM INTO,
  // arbitrary PRAGMAs, extension loading and transaction control are off.
  const forbidden = new Set(["ATTACH", "DETACH", "PRAGMA", "TRANSACTION", "SAVEPOINT",
    "CREATE_VTABLE", "DROP_VTABLE"].map(k => constants["SQLITE_" + k]));
  db.setAuthorizer(code => forbidden.has(code) ? constants.SQLITE_DENY : constants.SQLITE_OK);
  try {
    let total = 0;
    return queries.map(({ sql, args }) => {
      const stmt = db.prepare(sql);
      try {
        const results = [];
        for (const row of stmt.iterate(...args)) {
          total += JSON.stringify(row).length;
          if (results.length >= 10000 || total > 4 * 2 ** 20) throw Error("Too many results");
          results.push(row);
        }
        return { success: true, results, meta: db.prepare("SELECT changes() AS changes, last_insert_rowid() AS last_row_id").get() };
      } finally { stmt.close(); }
    });
  } finally { db.setAuthorizer(null); }
}

export function resources(git, spec) {
  // The service closes over a trusted namespace. No request can select a
  // different app's SQL image, workspace objects, credentials or Git keys.
  const base = "apps/" + spec.workspace + "/" + spec.repo + "/";
  const prefix = base + "objects/";
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://storage");
      const k = url.searchParams.get("k");
      const input = await boundedBytes({ body: req }, 8 * 2 ** 20);
      const json = v => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(v));
      if (url.pathname === "/sql" && spec.sqlite)
        return json(await database(git, base + "db", true, db => sqlBatch(db, JSON.parse(input))));
      if (!spec.objects) return res.writeHead(403).end();
      if (url.pathname === "/list") {
        const { prefix: filter = "", cursor = "", limit = 1000 } = JSON.parse(input);
        if (!Number.isInteger(limit) || limit < 1 || limit > 1000 || typeof filter !== "string")
          throw Error("Invalid list");
        const keys = (await git.keys(prefix + filter)).map(s => s.slice(prefix.length)).sort();
        const objects = [];
        for (const key of keys) {
          if (key <= cursor) continue;
          const o = await git.get(prefix + key);
          if (o?.body[0] !== 1) continue;
          if (objects.length === limit) return json({ objects, truncated: true, cursor: objects.at(-1).key });
          objects.push({ key, size: o.size - 1 });
        }
        return json({ objects, truncated: false });
      }
      if (!k || Buffer.byteLength(k) > 1024) throw Error("Invalid key");
      const key = prefix + k;
      if (url.pathname === "/get") {
        const v = await git.get(key);
        if (v?.body[0] !== 1) return res.writeHead(204).end();
        return res.writeHead(200, { "Content-Length": v.size - 1 }).end(v.body.subarray(1));
      }
      if (url.pathname === "/put" || url.pathname === "/delete") {
        await git.put(key, url.pathname === "/put" ? Buffer.concat([Buffer.of(1), input]) : Buffer.of(0));
        return json({ key: k, size: input.length });
      }
      res.writeHead(404).end();
    } catch { res.writeHead(400).end(); }
  });
}

// Trusted configuration only. Embed validated module bytes as separate
// files. Neither Worker source nor repository paths are Cap'n Proto syntax.
export async function launch(git, spec, modules, sockets, binary = resolve("workerd")) {
  const dir = await mkdtemp(join(sockets, "site-"));
  const socketPath = join(dir, "http"), api = join(dir, "storage");
  const quote = JSON.stringify;
  const list = [];
  for (const { name, base64 } of modules) {
    if (name === "bitbay.js") continue;
    if (name !== "worker.js" && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.wasm$/.test(name))
      throw Error("Invalid module");
    await writeFile(join(dir, name), Buffer.from(base64, "base64"));
    list.push("(name = " + quote(name) + ", " + (name === "worker.js" ? "esModule" : "wasm") + " = embed " + quote(name) + ")");
  }
  await writeFile(join(dir, "bitbay.js"), BITBAY_BINDINGS);
  await writeFile(join(dir, "entry.js"), `import app from "./worker.js";
    import { sqlite, objects } from "./bitbay.js";
    export default { fetch(req, env, ctx) { return app.fetch(req, { DB: sqlite, BUCKET: objects }, ctx); } };`);
  const conf = `using W = import "/workerd/workerd.capnp";
  const config :W.Config = (
    sockets = [(name = "http", address = ${quote("unix:" + socketPath)}, http = (forwardedProtoHeader = "X-Forwarded-Proto"), service = "site")],
    services = [
      (name = "site", worker = (
        compatibilityDate = "2026-11-01", globalOutbound = "blocked",
        modules = [(name = "entry.js", esModule = embed "entry.js"),
          (name = "bitbay.js", esModule = embed "bitbay.js"), ${list.join(",")}],
        bindings = [
          (name = "STORAGE", service = "private"),
          (name = "SQL", text = "${spec.sqlite ? "on" : "off"}"),
          (name = "OBJECTS", text = "${spec.objects ? "on" : "off"}")
        ])),
      (name = "blocked", network = (allow = [])),
      (name = "private", external = (address = ${quote("unix:" + api)}, http = ()))
    ]);`;
  await writeFile(join(dir, "site.capnp"), conf);
  const server = resources(git, spec);
  server.listen(api);
  await once(server, "listening");
  const child = spawn(binary, ["serve", "site.capnp"], { cwd: dir, env: {}, stdio: "ignore" });
  let dead = false;
  const close = () => {
    dead = true;
    if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    server.close();
  };
  child.once("exit", close);
  child.once("error", close);
  for (let i = 0; i < 200 && !dead; i++) {
    if (await access(socketPath).then(() => true, () => false))
      return { socketPath, close, get dead() { return dead; } };
    await delay(25);
  }
  close();
  throw Error("Worker startup failed");
}

export function applications(env, config) {
  const sites = new Map();
  for (const [host, spec] of Object.entries(config)) {
    if (!/^[a-z0-9.-]+(:\d+)?$/.test(host) || host.split(":")[0] === new URL(env.ORIGIN).hostname)
      throw Error("Use a separate hostname for each workspace app");
    sites.set(host, { spec });
  }
  return {
    async serve(req, res) {
      const site = sites.get(req.headers.host?.toLowerCase());
      if (!site) return res.writeHead(421).end();
      let path;
      try { path = decodeURIComponent(new URL(req.url, "https://site").pathname); }
      catch { return res.writeHead(400).end(); }
      try {
        site.files ||= approved(env, site.spec);
        const { manifest, assets, modules } = await site.files;
        const asset = manifest[path.endsWith("/") ? path + "index.html" : path];
        if (asset && ["GET", "HEAD"].includes(req.method)) {
          const file = assets[asset.hash];
          return res.writeHead(200, { "Content-Type": file.mime, "X-Content-Type-Options": "nosniff" })
            .end(req.method === "HEAD" ? null : Buffer.from(file.base64, "base64"));
        }
        if (!modules.length) return res.writeHead(404).end();
        site.runtime ||= launch(env.GIT, site.spec, modules, process.env.SOCKETS);
        const runtime = await site.runtime;
        if (runtime.dead) throw Error("Worker exited");
        const upstream = http.request({
          socketPath: runtime.socketPath, method: req.method, path: req.url,
          headers: { ...req.headers, "x-forwarded-proto": new URL(env.ORIGIN).protocol.slice(0, -1) },
        }, reply => {
          res.writeHead(reply.statusCode, reply.headers);
          reply.pipe(res);
          reply.on("error", () => res.destroy());
        });
        upstream.setTimeout(30000, () => { runtime.close(); upstream.destroy(); });
        upstream.on("error", () => {
          if (!res.headersSent) res.writeHead(502);
          res.end();
        });
        res.on("close", () => upstream.destroy());
        req.pipe(upstream);
      } catch {
        site.files = undefined;
        if (site.runtime) await site.runtime.then(r => r.close(), () => {});
        site.runtime = undefined;
        res.writeHead(503).end();
      }
    },
    async close() {
      for (const site of sites.values()) if (site.runtime) await site.runtime.then(r => r.close(), () => {});
    },
  };
}
