import { traces } from "./trace.mjs";
import http from "node:http";
import { join, resolve, sep, extname } from "node:path";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import worker from "../../server/worker.js";
import { bucket, workspaces } from "./storage.mjs";
import { liveRooms, integrations, queue } from "./services.mjs";
import { applications } from "./apps.mjs";

const mime = {
  ".css": "text/css", ".html": "text/html; charset=utf-8", ".js": "text/javascript",
  ".mjs": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png",
  ".webp": "image/webp", ".mp4": "video/mp4", ".vtt": "text/vtt",
  ".woff2": "font/woff2", ".json": "application/json", ".txt": "text/plain",
  ".zip": "application/zip", ".gz": "application/gzip",
};
const root = resolve("assets");
const compressed = new Map(Object.entries(JSON.parse(readFileSync("br.json")))
  .map(([path, data]) => [path, Buffer.from(data, "base64")]));
const assets = {
  async fetch(req) {
    let path;
    try { path = resolve(root, "." + decodeURIComponent(new URL(req.url).pathname)); }
    catch { return new Response(null, { status: 400 }); }
    if (!path.startsWith(root + sep) || path.includes("\0"))
      return new Response(null, { status: 404 });
    try {
      const b = await readFile(path);
      return new Response(req.method === "HEAD" ? null : b, { headers: {
        "Content-Type": mime[extname(path)] || "application/octet-stream",
        "Content-Length": String(b.length),
      } });
    } catch (err) {
      if (["ENOENT", "ENOTDIR", "EISDIR"].includes(err.code))
        return new Response(null, { status: 404 });
      throw err;
    }
  },
};
const { ORIGIN, AUTH_SECRET, SOCKETS } = process.env;
const host = new URL(ORIGIN).host;
const GIT = bucket();
const env = {
  GIT, ASSETS: assets, ORIGIN, AUTH_SECRET, MEMORY: workspaces(GIT),
  ...traces(GIT), ...liveRooms(), ...integrations(process.env),
};
env.WORK = queue(env);
const apps = applications(env, JSON.parse(process.env.BITBAY_APPS || "{}"));
const tasks = new Set();
const execution = {
  waitUntil(p) {
    tasks.add(p);
    p.catch(() => console.warn("Deferred operation failed")).finally(() => tasks.delete(p));
  },
};
function request(req) {
  const url = new URL(req.url, ORIGIN);
  if (url.origin !== ORIGIN || !req.url.startsWith("/") || req.url.startsWith("//")) throw Error("Invalid target");
  return new Request(url, {
    method: req.method, headers: req.headers,
    ...(["GET", "HEAD"].includes(req.method) ? {} : { body: req, duplex: "half" }),
  });
}
const server = http.createServer(async (req, res) => {
  try {
    if (req.headers.host?.toLowerCase() !== host) return await apps.serve(req, res);
    const result = await worker.fetch(request(req), env, execution);
    res.statusCode = result.status;
    for (const [k, v] of result.headers)
      if (!["set-cookie", "transfer-encoding", "connection"].includes(k)) res.setHeader(k, v);
    const cookies = result.headers.getSetCookie();
    if (cookies.length) res.setHeader("Set-Cookie", cookies);
    const br = compressed.get(new URL(req.url, ORIGIN).pathname);
    if (br && result.status === 200) {
      res.setHeader("Vary", "Accept-Encoding");
      if ((req.headers["accept-encoding"] || "").split(",").some(v => v.trim() === "br")) {
        await result.body?.cancel();
        res.setHeader("Content-Encoding", "br");
        res.setHeader("Content-Length", br.length);
        return res.end(req.method === "HEAD" ? null : br);
      }
    }
    if (result.body) await pipeline(Readable.fromWeb(result.body), res);
    else res.end();
  } catch (error) {
    if (!res.headersSent) res.writeHead(500);
    res.end();
    if (!res.destroyed) console.warn("HTTP request failed", error.name);
  }
});
server.on("upgrade", async (req, socket, head) => {
  socket.on("error", () => socket.destroy());
  try {
    const r = request(req);
    if (req.headers.host?.toLowerCase() !== host || new URL(r.url).pathname !== "/api/live")
      return socket.destroy();
    await env.upgrade(req, socket, head, r, env);
  } catch { socket.destroy(); }
});
process.on("SIGTERM", async () => {
  server.close();
  env.WORK.stop();
  await Promise.allSettled(tasks);
  await apps.close();
  process.exit();
});
server.listen(join(SOCKETS, "app"), () => {
  const repair = () => env.WORK.recover().catch(() => {
    console.warn("Queue recovery failed, retrying");
    setTimeout(repair, 10000);
  });
  repair();
});
