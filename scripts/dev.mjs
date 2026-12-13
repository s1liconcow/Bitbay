import http from "node:http";
import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { localMemory } from "./local-memory.mjs";
import worker from "../server/worker.js";
const root = path.resolve(process.env.BITBAY_DATA || process.env.RELAYDECK_DATA || ".local"),
  port = Number(process.env.PORT || 3000),
  host = process.env.HOST || "127.0.0.1";
mkdirSync(root, { recursive: true });
const secretFile = path.join(root, ".auth-secret");
try {
  writeFileSync(secretFile, randomBytes(40).toString("hex"), {
    mode: 0o600,
    flag: "wx",
  });
} catch (e) {
  if (e.code !== "EEXIST") throw e;
}
const digest = (b) => '"' + createHash("sha256").update(b).digest("hex") + '"';
const bucket = {
  async get(k) {
    try {
      const b = readFileSync(path.join(root, k));
      return { body: b, httpEtag: digest(b), size: b.length };
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  },
  async put(k, v, o) {
    const file = path.join(root, k),
      b = Buffer.from(v);
    let prev;
    try {
      prev = readFileSync(file);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    if (
      (o.onlyIf.has("If-None-Match") && prev) ||
      (o.onlyIf.has("If-Match") &&
        (!prev || digest(prev) !== o.onlyIf.get("If-Match")))
    )
      return null;
    mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + ".tmp";
    writeFileSync(temp, b, { mode: 0o600 });
    renameSync(temp, file);
    return { httpEtag: digest(b) };
  },
};
const mime = {
  ".css": "text/css",
  ".html": "text/html",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".vtt": "text/vtt",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".mjs": "application/javascript",
  ".js": "application/javascript",
};
const env = {
  GIT: bucket,
  OBJGIT_URL: process.env.BITBAY_OBJGIT_URL,
  OBJGIT_WORKSPACE: process.env.BITBAY_OBJGIT_WORKSPACE,
  OBJGIT_TOKEN: process.env.OBJGIT_TOKEN,
  MEMORY: localMemory(root),
  GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID,
  GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET,
  AUTH_SECRET: readFileSync(secretFile, "utf8"),
  SENDER: "local@bitbay.invalid",
  MAIL_SENDER: "workspace@bitbay.invalid",
  localMailbox: id => id + "@bitbay.invalid",
  ASSETS: {
    async fetch(req) {
      const p = new URL(req.url).pathname,
        base = path.resolve("dist/assets"),
        file = path.resolve(base, "." + p);
      if (!file.startsWith(base + path.sep))
        return new Response(null, { status: 404 });
      try {
        return new Response(
          req.method === "HEAD" ? null : await readFile(file),
          {
            headers: { "Content-Type": mime[path.extname(p)] || "text/plain" },
          },
        );
      } catch {
        return new Response(null, { status: 404 });
      }
    },
  },
  EMAIL: {
    async send(msg) {
      writeFileSync(path.join(root, ".last-email.json"), JSON.stringify(msg), {
        mode: 0o600,
      });
    },
  },
};
const srv = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://" + req.headers.host);
    const request = new Request(url, {
      method: req.method,
      headers: req.headers,
      ...(["GET", "HEAD"].includes(req.method)
        ? {}
        : { body: req, duplex: "half" }),
    });
    const out = await worker.fetch(request, env);
    res.statusCode = out.status;
    out.headers.forEach((v, k) => {
      if (k !== "set-cookie") res.setHeader(k, v);
    });
    if (out.headers.getSetCookie().length)
      res.setHeader("Set-Cookie", out.headers.getSetCookie());
    res.end(out.body ? Buffer.from(await out.arrayBuffer()) : undefined);
  } catch {
    res.writeHead(500);
    res.end("Local server error");
  }
});
srv.listen(port, host, () =>
  console.log("Bitbay listening on http://" + host + ":" + srv.address().port),
);
