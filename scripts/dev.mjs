import http from "node:http";
import { Readable } from "node:stream";
import { readFile, mkdir, writeFile, rename } from "node:fs/promises";
import { resolve, extname, basename } from "node:path";
import { createHash } from "node:crypto";
import { handleApi } from "../src/server.js";
import { renderPage } from "../src/page.js";

const root = resolve("public"),
  stateRoot = resolve(".sites-runtime/data");
await mkdir(stateRoot, { recursive: true });
const locks = new Map();
const fileFor = (key) =>
  resolve(stateRoot, createHash("sha256").update(key).digest("hex") + ".json");
async function readKey(key) {
  try {
    return JSON.parse(await readFile(fileFor(key), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
const bucket = {
  async get(key) {
    const file = await readKey(key);
    if (!file) return null;
    const bytes = Buffer.from(file.value, "base64");
    return {
      ...file,
      body: bytes,
      json: async () => JSON.parse(bytes.toString("utf8")),
    };
  },
  async put(key, value, options = {}) {
    const prev = locks.get(key) || Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        const old = await readKey(key),
          only = options.onlyIf || {};
        if (
          (only.etagDoesNotMatch === "*" && old) ||
          (only.etagMatches && old?.etag !== only.etagMatches)
        )
          return null;
        const buf = Buffer.from(value),
          etag = createHash("sha256").update(buf).digest("hex");
        const file = {
          value: buf.toString("base64"),
          etag,
          httpMetadata: options.httpMetadata,
          customMetadata: options.customMetadata,
        };
        await writeFile(fileFor(key) + ".tmp", JSON.stringify(file));
        await rename(fileFor(key) + ".tmp", fileFor(key));
        return { etag };
      });
    locks.set(key, next);
    try {
      return await next;
    } finally {
      if (locks.get(key) === next) locks.delete(key);
    }
  },
};
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
function arg(flag, fallback) {
  const index = process.argv.indexOf(flag);
  return index < 0 ? fallback : process.argv[index + 1];
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://" + req.headers.host);
    if (url.pathname.startsWith("/api/")) {
      const headers = new Headers(req.headers);
      if (
        headers.has("origin") &&
        new URL(headers.get("origin")).host ===
          String(req.headers["x-forwarded-host"] || req.headers.host)
      )
        url.protocol = new URL(headers.get("origin")).protocol;
      const request = new Request(url, {
        method: req.method,
        headers,
        body: ["GET", "HEAD"].includes(req.method)
          ? undefined
          : Readable.toWeb(req),
        duplex: "half",
      });
      const response = await handleApi(request, {
        BUCKET: bucket,
        LOCAL_PREVIEW: true,
      });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    const path = resolve(
      root,
      "." +
        decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname),
    );
    if (!path.startsWith(root + "/")) {
      res.writeHead(404);
      res.end();
      return;
    }
    const body = await readFile(path);
    res.writeHead(200, {
      "Content-Type":
        mime[extname(basename(path))] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    if (path === resolve(root, "index.html")) {
      const request = new Request(url, { headers: req.headers });
      res.end(
        await renderPage(
          request,
          { BUCKET: bucket, LOCAL_PREVIEW: true },
          body.toString("utf8"),
        ),
      );
    } else {
      res.end(body);
    }
  } catch (e) {
    res.writeHead(e.code === "ENOENT" ? 404 : 500);
    res.end(e.code === "ENOENT" ? "Not found" : "Request failed");
  }
});
server.on("error", async (error) => {
  const message = "Foundry preview could not start: " + error.message;
  console.error(message);
  await writeFile(resolve(".sites-runtime/preview-error.log"), message + "\n");
  process.exitCode = 1;
});
server.listen(Number(arg("--port", 4173)), arg("--host", "127.0.0.1"), () =>
  console.log("Foundry preview is ready."),
);
