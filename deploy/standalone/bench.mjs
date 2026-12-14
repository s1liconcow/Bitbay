// End-to-end loopback benchmark against an isolated demo workspace.
// Includes HTTP, Worker code, JSON parsing, conditional writes and body I/O.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const dir = await mkdtemp(join(tmpdir(), "bitbay-bench-"));
const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const addr = "127.0.0.1:" + probe.address().port, origin = "http://" + addr;
probe.close();
await once(probe, "close");
const command = fileURLToPath(new URL("../../dist/bitbay-server", import.meta.url));
const server = spawn(command, ["-data", "ssd", "-local", "archive", "-listen", addr,
  "-ack", "ssd", "-flush", "100ms"], { cwd: dir, env: {}, stdio: "inherit" });
try {
  for (let i = 0; i < 300; i++) {
    if (await fetch(origin + "/readyz").then(r => r.ok, () => false)) break;
    if (server.exitCode !== null) throw Error("Server failed to start");
    await delay(100);
  }
  const r = await fetch(origin + "/api/state");
  assert.equal(r.status, 200);
  await r.arrayBuffer();
  const headers = { Cookie: r.headers.get("set-cookie").split(";")[0],
    "Content-Type": "application/json", Origin: origin, "X-Bitbay-Request": "1" };
  async function call(write) {
    const r = await fetch(origin + (write ? "/api/command" : "/api/state"), {
      headers, ...(write && { method: "POST", body: JSON.stringify({
        type: "message.post", channel: "engineering", body: "Test message", requestId: crypto.randomUUID(),
      }) }),
    });
    assert.equal(r.status, 200);
    await r.arrayBuffer();
  }
  await call(true);
  for (let i = 0; i < 30; i++) await call(false);
  for (const [write, concurrency, count] of [[false, 8, 500], [true, 1, 100]]) {
    const samples = [];
    const start = performance.now();
    await Promise.all(Array.from({ length: concurrency }, async (_, i) => {
      for (; i < count; i += concurrency) {
        const at = performance.now();
        await call(write);
        samples.push(performance.now() - at);
      }
    }));
    const elapsed = performance.now() - start;
    samples.sort((a, b) => a - b);
    console.log({ route: write ? "message.post" : "/api/state", concurrency, count,
      requestsPerSecond: Math.round(count * 1000 / elapsed),
      medianMs: +samples[Math.floor(count / 2)].toFixed(2),
      p95Ms: +samples[Math.ceil(count * .95) - 1].toFixed(2) });
  }
} finally {
  if (server.exitCode === null && !server.signalCode) {
    server.kill();
    await once(server, "exit");
  }
  await rm(dir, { recursive: true, force: true });
}
