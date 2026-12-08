import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// The public HTTPS entry point only exposes authenticated run streams.
// The VM, journal, peer ports and all other proxy operations stay private.
export function gateway({ upstream, token }) {
  if (!upstream || !token || token.length < 32)
    throw Error("Configure append upstream and bearer");
  const expected = Buffer.from("Bearer " + token);
  return http.createServer(async (req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200).end("ok");
      return;
    }
    const supplied = Buffer.from(req.headers.authorization || "");
    if (
      expected.length !== supplied.length ||
      !timingSafeEqual(expected, supplied)
    ) {
      res.writeHead(401).end();
      return;
    }
    if (
      !/^\/v1\/objects\/runs\/[a-z0-9-]{1,80}\/[a-zA-Z0-9_-]{1,120}$/.test(
        req.url,
      )
    ) {
      res.writeHead(404).end();
      return;
    }
    if (!["POST", "GET", "HEAD"].includes(req.method)) {
      res.writeHead(405).end();
      return;
    }
    try {
      const headers = new Headers({ Authorization: "Bearer " + token });
      for (const name of [
        "range",
        "if-none-match",
        "idempotency-key",
        "append-offset",
        "content-type",
      ])
        if (req.headers[name]) headers.set(name, req.headers[name]);
      const response = await fetch(new URL(req.url, upstream), {
        method: req.method,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(45000),
        ...(req.method === "POST" ? { body: req, duplex: "half" } : {}),
      });
      res.statusCode = response.status;
      for (const [key, value] of response.headers)
        if (
          !["connection", "transfer-encoding", "content-encoding"].includes(key)
        )
          res.setHeader(key, value);
      res.setHeader("Cache-Control", "private, no-store");
      if (response.body) await pipeline(Readable.fromWeb(response.body), res);
      else res.end();
    } catch {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }
  });
}
