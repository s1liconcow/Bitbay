import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import nodemailer from "nodemailer";
import { serveApplication } from "./application.js";
import { fileStorage, s3Storage } from "./storage.js";

const development = process.argv.includes("--dev");
const useDevIdentity = development && !process.argv.includes("--auth");
const env = process.env;
const publicRoot = fileURLToPath(new URL("../public", import.meta.url));
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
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
const storage = development
  ? await fileStorage(env.BITBAY_DATA_DIR)
  : s3Storage({
      bucket: env.BITBAY_S3_BUCKET,
      region: env.AWS_REGION ?? env.AWS_DEFAULT_REGION,
      endpoint: env.BITBAY_S3_ENDPOINT,
      pathStyle: env.BITBAY_S3_PATH_STYLE,
      prefix: env.BITBAY_S3_PREFIX,
    });

let sendMail;
if (!useDevIdentity && env.BITBAY_SMTP_URL && env.BITBAY_EMAIL_FROM) {
  const smtp = new URL(env.BITBAY_SMTP_URL);
  if (!["smtp:", "smtps:"].includes(smtp.protocol)) throw new Error("Set BITBAY_SMTP_URL to an SMTP server.");
  const transport = nodemailer.createTransport({
    host: smtp.hostname,
    port: smtp.port ? Number(smtp.port) : smtp.protocol === "smtps:" ? 465 : 587,
    secure: smtp.protocol === "smtps:",
    requireTLS: !development && smtp.protocol === "smtp:",
    auth: smtp.username ? { user: decodeURIComponent(smtp.username), pass: decodeURIComponent(smtp.password) } : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
  sendMail = async (message) => {
    const result = await transport.sendMail({ from: { address: env.BITBAY_EMAIL_FROM, name: "bitbay" }, ...message });
    if (!result.accepted.length) throw new Error("Email was not queued.");
  };
}

async function publicFile(request, pathname) {
  const path = resolve(publicRoot, "." + decodeURIComponent(pathname));
  if (!path.startsWith(publicRoot + sep))
    return new Response("Not found", { status: 404 });
  const body = await readFile(path);
  return new Response(request.method === "HEAD" ? null : body, {
    headers: { "Content-Type": mime[extname(path)] || "application/octet-stream" },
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
    const response = await serveApplication(request, {
      storage, publicFile, development: useDevIdentity, origin, ip: req.socket.remoteAddress ?? "unknown",
      owner: env.BITBAY_OWNER, emailSecret: env.BITBAY_AUTH_SECRET, sendMail,
    });
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    const headers = Object.fromEntries(response.headers);
    if (headers["set-cookie"]) headers["set-cookie"] = response.headers.getSetCookie();
    res.writeHead(response.status, headers);
    if (!response.body || request.method === "HEAD") res.end();
    else await pipeline(Readable.fromWeb(response.body), res);
  } catch (error) {
    if (res.headersSent) {
      res.destroy(error);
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
