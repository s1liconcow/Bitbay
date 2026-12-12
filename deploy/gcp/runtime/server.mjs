import http from "node:http";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import worker from "../../../server/worker.js";
import { performWork, signal, wake } from "../../../server/background.js";
import {
  tenantStorage,
  r2Storage,
  validTenant,
} from "../../../server/tenants.js";
import { bodyOf } from "../../../server/http.js";

function appRequest(req, origin) {
  const h = new Headers();
  for (let i = 0; i < req.rawHeaders.length; i += 2)
    h.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
  // Only accept the proxy-appended address. Caller-provided Cloudflare headers
  // are untrusted on the independently accessible run.app interface.
  h.delete("CF-Connecting-IP");
  const forwarded = (h.get("x-forwarded-for") || "").split(",").at(-1).trim();
  h.set(
    "CF-Connecting-IP",
    isIP(forwarded) ? forwarded : req.socket.remoteAddress || "unknown",
  );
  const url = new URL(req.url, origin);
  if (url.origin !== origin) throw Error("Invalid request target");
  return new Request(url, {
    method: req.method,
    headers: h,
    ...(["GET", "HEAD"].includes(req.method)
      ? {}
      : { body: req, duplex: "half" }),
  });
}
async function respond(res, response) {
  res.statusCode = response.status;
  for (const [k, v] of response.headers)
    if (k !== "set-cookie" && !["transfer-encoding", "connection"].includes(k))
      res.setHeader(k, v);
  const cookies = response.headers.getSetCookie();
  if (cookies.length) res.setHeader("Set-Cookie", cookies);
  if (response.body) await pipeline(Readable.fromWeb(response.body), res);
  else res.end();
}

export function appServer({ role, env, liveURL }) {
  if (!["web", "work"].includes(role)) throw Error("Invalid process role");
  const server = http.createServer(async (req, res) => {
    try {
      if (req.url === "/healthz") {
        res.writeHead(200).end("ok");
        return;
      }
      const request = appRequest(req, env.ORIGIN);
      if (role === "work") {
        // Only the dispatch identity has run.invoker on this service.
        if (req.method !== "POST" || req.url !== "/tasks/work") {
          res.writeHead(404).end();
          return;
        }
        const { tenant, key } = await bodyOf(request, 16000);
        if (
          !validTenant(tenant) ||
          typeof key !== "string" ||
          !key ||
          key.length > 1000
        ) {
          res.writeHead(400).end();
          return;
        }
        const store = tenantStorage(r2Storage(env.GIT, env.MEMORY || env.LIVE), tenant);
        await performWork(env, store, key);
        await wake(env, store);
        await signal(env, store);
        res.writeHead(204).end();
        return;
      }
      if (req.url.startsWith("/tasks/")) {
        res.writeHead(404).end();
        return;
      }
      // Complete queue dispatch before ending the HTTP request on request-billed Cloud Run.
      await respond(res, await worker.fetch(request, env));
    } catch (e) {
      console.error(
        JSON.stringify({ event: "http_error", role, error: e.name }),
      );
      if (!res.headersSent) res.writeHead(role === "work" ? 503 : 500);
      res.end();
    }
  });
  if (role === "web")
    server.on("upgrade", async (req, socket, head) => {
      socket.on("error", () => socket.destroy());
      let remote;
      try {
        const request = appRequest(req, env.ORIGIN);
        if (new URL(request.url).pathname !== "/api/live") {
          socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
          return;
        }
        let room;
        const auth = {
          ...env,
          LIVE: {
            getByName(id) {
              return {
                fetch() {
                  room = id;
                  return new Response(null, { status: 204 });
                },
              };
            },
          },
        };
        const result = await worker.fetch(request, auth);
        if (result.status !== 204 || !room) {
          socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
          return;
        }
        const headers = { connection: "Upgrade", upgrade: "websocket" };
        for (const key of [
          "sec-websocket-key",
          "sec-websocket-version",
          "sec-websocket-protocol",
          "sec-websocket-extensions",
        ])
          if (req.headers[key]) headers[key] = req.headers[key];
        remote = http.request(
          new URL("/rooms/" + encodeURIComponent(room) + "/socket", liveURL),
          { headers },
        );
        remote.setTimeout(10000, () => remote.destroy());
        remote.on("upgrade", (reply, peer, extra) => {
          remote.setTimeout(0);
          const lines = ["HTTP/1.1 101 Switching Protocols"];
          for (let i = 0; i < reply.rawHeaders.length; i += 2)
            lines.push(reply.rawHeaders[i] + ": " + reply.rawHeaders[i + 1]);
          socket.write(lines.join("\r\n") + "\r\n\r\n");
          if (extra.length) socket.write(extra);
          if (head.length) peer.write(head);
          socket.on("close", () => peer.destroy());
          peer.on("close", () => socket.destroy());
          peer.on("error", () => socket.destroy());
          socket.pipe(peer).pipe(socket);
        });
        remote.on("response", (r) => {
          r.resume();
          socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
        });
        remote.on("error", () => socket.destroy());
        socket.on("close", () => remote.destroy());
        remote.end();
      } catch {
        remote?.destroy();
        socket.destroy();
      }
    });
  return server;
}
