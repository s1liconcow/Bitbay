import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { devUser, workspaceAuth } from "./auth.js";
import { renderPage } from "./page.js";
import { handleApi, publicAssetPath, signInResponse } from "./server.js";
import { fileStorage, s3Storage } from "./storage.js";

const development = process.argv.includes("--dev");
const env = process.env;
const publicRoot = fileURLToPath(new URL("../public", import.meta.url));
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function argument(flag) {
  const index = process.argv.indexOf(flag);
  return index < 0 ? undefined : process.argv[index + 1];
}

function hostedOrigin(value) {
  const url = URL.parse(value ?? "");
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Set BITBAY_ORIGIN to the workspace's HTTPS origin.");
  return url.origin;
}

const origin = !development || env.BITBAY_ORIGIN ? hostedOrigin(env.BITBAY_ORIGIN) : null;
const identify = development ? devUser : workspaceAuth(env.BITBAY_USERS);
const storage = development
  ? await fileStorage(env.BITBAY_DATA_DIR)
  : s3Storage({
      bucket: env.BITBAY_S3_BUCKET,
      region: env.AWS_REGION ?? env.AWS_DEFAULT_REGION,
      endpoint: env.BITBAY_S3_ENDPOINT,
      pathStyle: env.BITBAY_S3_PATH_STYLE,
      prefix: env.BITBAY_S3_PREFIX,
    });

async function route(request) {
  const pathname = new URL(request.url).pathname;
  const user = identify(request);
  const workspace = { storage, user };
  if (pathname.startsWith("/api/")) return handleApi(request, workspace);
  if (!user) return signInResponse();

  const path = resolve(publicRoot, "." + publicAssetPath(decodeURIComponent(pathname)));
  if (!path.startsWith(publicRoot + sep) || !["GET", "HEAD"].includes(request.method))
    return new Response("Not found", { status: 404 });
  const body = await readFile(path);
  const page = path === resolve(publicRoot, "index.html");
  let content = request.method === "HEAD" ? null : body;
  if (page && content) content = await renderPage(body.toString("utf8"), workspace);
  return new Response(content, {
    headers: {
      "Content-Type": mime[extname(path)] || "application/octet-stream",
      "Cache-Control": page ? "private, no-store" : "private, no-cache",
    },
  });
}

const server = createServer(async (req, res) => {
  try {
    if (!req.url.startsWith("/")) {
      res.writeHead(400).end("Invalid request target");
      return;
    }
    const base = origin ?? new URL("http://" + (req.headers.host || "localhost")).origin;
    const request = new Request(base + req.url, {
      method: req.method,
      headers: req.headers,
      body: ["GET", "HEAD"].includes(req.method) ? undefined : Readable.toWeb(req),
      duplex: "half",
    });
    const response = await route(request);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (!response.body || request.method === "HEAD") res.end();
    else await pipeline(Readable.fromWeb(response.body), res);
  } catch (error) {
    if (res.headersSent) {
      res.destroy(error);
      return;
    }
    if (["ENOENT", "ENOTDIR", "EISDIR"].includes(error.code)) {
      res.writeHead(404).end("Not found");
      return;
    }
    console.error("bitbay HTTP:", error.name);
    res.writeHead(500).end("Request failed");
  }
});

const host = argument("--host") ?? env.HOST ?? (development ? "127.0.0.1" : "0.0.0.0");
const port = Number(argument("--port") ?? env.PORT ?? 4173);
server.listen(port, host, () =>
  console.log("bitbay listening on " + host + ":" + server.address().port),
);
