// Run against the actual packaged executable, outside the source tree.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";

const binary = fileURLToPath(new URL("../../dist/bitbay-server", import.meta.url));
async function port() {
  const s = createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const address = "127.0.0.1:" + s.address().port;
  s.close();
  await once(s, "close");
  return address;
}
async function running(t) {
  const dir = await mkdtemp(join(tmpdir(), "bitbay-e2e-"));
  const processes = new Set();
  async function stop(p, signal = "SIGTERM") {
    if (p.exitCode === null && !p.signalCode) {
      p.kill(signal);
      await once(p, "exit");
    }
    processes.delete(p);
  }
  t.after(async () => {
    await Promise.all([...processes].map(p => stop(p, "SIGKILL")));
    await rm(dir, { recursive: true, force: true });
  });
  const secret = crypto.randomUUID();
  function start(addr, id, opts = [], config = {}) {
    const p = spawn(binary, ["-listen", addr, "-data", join(dir, id),
      ...(opts.includes("-bucket") ? [] : ["-local", join(dir, "archive")]), ...opts], {
      cwd: dir, stdio: ["ignore", "ignore", "pipe"],
      env: { BITBAY_AUTH_SECRET: secret, BITBAY_RAFT_KEY: secret, ...config },
    });
    p.log = "";
    p.stderr.on("data", b => { p.log = (p.log + b).slice(-2000); });
    processes.add(p);
    return p;
  }
  async function ready(addrs) {
    for (let i = 0; i < 200; i++) {
      const active = await Promise.all(addrs.map(async addr => {
        try { return (await fetch("http://" + addr + "/readyz", { signal: AbortSignal.timeout(1000) })).ok; }
        catch { return false; }
      }));
      if (active.filter(Boolean).length === 1) return active.indexOf(true);
      await delay(100);
    }
    assert.fail("No unique leader. " + [...processes].map(p => p.log).join("\n"));
  }
  return { dir, start, stop, ready };
}

const marker = "standalone-" + crypto.randomUUID();
async function session(addr, origin = "http://" + addr) {
  const res = await fetch("http://" + addr + "/api/state");
  assert.equal(res.status, 200);
  const { user, state } = await res.json();
  const cookie = res.headers.get("set-cookie").split(";")[0];
  const headers = { Cookie: cookie, Origin: origin, "X-Bitbay-Request": "1", "Content-Type": "application/json" };
  async function post(payload) {
    const r = await fetch("http://" + addr + "/api/command",
      { method: "POST", headers, body: JSON.stringify({ requestId: crypto.randomUUID(), ...payload }) });
    const body = await r.json();
    assert.equal(r.status, 200, body.error);
    return body.result;
  }
  return { post, headers, user, state, message: () => post({ type: "message.post", channel: "engineering", body: marker }) };
}
async function restored(addr, headers) {
  const response = await fetch("http://" + addr + "/api/state", { headers });
  assert.equal(response.status, 200);
  const { state } = await response.json();
  assert.equal(state.messages.filter(m => m.body === marker).length, 1);
}

test("embedded assets, live updates, Git smart HTTP, auth, cold archive restore", async t => {
  const { dir, start, stop, ready } = await running(t);
  const addr = await port(), root = "http://" + addr;
  const p = start(addr, "ssd1", ["-flush", "2ms"]);
  await ready([addr]);
  assert.match(await (await fetch(root + "/app")).text(), /app.js/);
  const script = await fetch(root + "/app.js", { headers: { "Accept-Encoding": "br" } });
  assert.equal(script.headers.get("content-encoding"), "br");
  assert.ok((await script.text()).includes("Bitbay"));
  assert.equal((await fetch(root + "/cli/latest.json")).status, 200);
  assert.doesNotMatch(await (await fetch(root + "/install.sh")).text(), /bitbay\.dchalloner\.workers\.dev/);
  const { headers, message, post, user, state } = await session(addr);
  const socket = new WebSocket("ws://" + addr + "/api/live", { headers });
  await once(socket, "open");
  const event = once(socket, "message", { signal: AbortSignal.timeout(15000) });
  await message();
  assert.equal((await event)[0].toString(), "changed");
  socket.close();
  const repo = state.repos.find(r => r.skillLibrary).id;
  const { token } = await post({ type: "repo.key", repo });
  const gitURL = root + "/git/" + user.workspaceId + "/" + repo + ".git";
  const clone = () => execFileSync("git", ["-c", "http.extraHeader=Authorization: Basic " +
    Buffer.from("bitbay:" + token).toString("base64"), "clone", "--quiet", gitURL, join(dir, crypto.randomUUID())],
    { cwd: dir, timeout: 20000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  assert.equal((await fetch(gitURL + "/info/refs?service=git-upload-pack")).status, 401);
  clone();
  const login = await fetch(root + "/auth/email/start", { method: "POST", headers,
    body: JSON.stringify({ signup: true, email: "dev@example.org" }) });
  assert.equal(login.status, 200);
  const outbox = join(dir, "ssd1/outbox");
  const mail = JSON.parse(await readFile(join(outbox, (await readdir(outbox))[0])));
  const code = mail.text.match(/\d{8}/)[0];
  const emailCookie = login.headers.getSetCookie()[0].split(";")[0];
  await stop(p, "SIGKILL");
  start(addr, "ssd2");
  await ready([addr]);
  await restored(addr, headers);
  const verified = await fetch(root + "/auth/email/verify", {
    method: "POST", headers: { ...headers, Cookie: emailCookie }, body: JSON.stringify({ code }),
  });
  assert.equal(verified.status, 200);
  clone();
});

test("three voters retain acknowledged staged writes after leader death and reject minority traffic", async t => {
  const { start, stop, ready } = await running(t);
  const addrs = await Promise.all([port(), port(), port()]);
  const peers = (await Promise.all([port(), port(), port()])).map((a, i) => i + "=" + a).join(",");
  const launch = (addr, i) => start(addr, "voter" + i, ["-node", String(i), "-peers", peers,
    "-origin", "http://localhost:3000", "-ack", "ssd", "-flush", "30s"]);
  const nodes = addrs.map(launch);
  const leader = await ready(addrs);
  const addr = addrs[leader];
  // Each voter is reached on a distinct port in this test. Preserve the
  // canonical host as an ingress with a leader-only health check would.
  const { request } = await import("node:http");
  function via(i, method, path, headers = {}, data) {
    return new Promise((resolve, reject) => {
      const r = request("http://" + addrs[i] + path, { method, headers: { ...headers, host: "localhost:3000" } }, res => {
        let body = "";
        res.on("data", b => body += b);
        res.on("end", () => resolve({ status: res.statusCode, body, cookie: res.headers["set-cookie"]?.[0] }));
      });
      r.on("error", reject);
      r.end(data);
    });
  }
  const first = await via(leader, "GET", "/api/state");
  assert.equal(first.status, 200, nodes[leader].log);
  const headers = { Cookie: first.cookie.split(";")[0], Origin: "http://localhost:3000", "X-Bitbay-Request": "1" };
  const result = await via(leader, "POST", "/api/command", headers,
    JSON.stringify({ requestId: crypto.randomUUID(), type: "message.post", channel: "engineering", body: marker }));
  assert.equal(result.status, 200, result.body.slice(0, 120) + nodes[leader].log);
  await stop(nodes[leader], "SIGKILL");
  const next = await ready(addrs);
  assert.notEqual(addrs[next], addr);
  assert.ok(JSON.parse((await via(next, "GET", "/api/state", headers)).body).state.messages.some(m => m.body === marker));
  const other = 3 - leader - next;
  await stop(nodes[other], "SIGKILL");
  await delay(1500);
  assert.equal((await via(next, "GET", "/api/state", headers)).status, 503);
  nodes[leader] = launch(addr, leader);
  const elected = await ready(addrs);
  assert.ok(JSON.parse((await via(elected, "GET", "/api/state", headers)).body).state.messages.some(m => m.body === marker));
});

test("signed S3 PUT, conditional HEAD and empty-SSD recovery on an S3 emulator", async t => {
  const { Miniflare } = await import("miniflare");
  const creds = { accessKeyId: "local", secretAccessKey: "local-test-secret" };
  const mf = new Miniflare({
    cf: false, enableDevRegistry: false,
    workers: [{
      config: {
        name: "standalone", compatibilityDate: "2026-11-01",
        env: { STORE: { type: "r2", name: "testing", dev: { experimentalS3Credentials: creds } } },
      },
      legacy: { serviceWorkerScript: 'addEventListener("fetch", e => e.respondWith(new Response("ok")))' },
    }],
  });
  t.after(() => mf.dispose());
  const { start, ready, stop } = await running(t);
  const addr = await port();
  const endpoint = (await mf.ready).origin + "/cdn-cgi/local/r2/s3";
  function run(id) {
    return start(addr, id, ["-bucket", "testing", "-region", "auto", "-prefix", "integration/test",
      "-endpoint", endpoint, "-flush", "3ms"], {
      AWS_ACCESS_KEY_ID: creds.accessKeyId, AWS_SECRET_ACCESS_KEY: creds.secretAccessKey,
    });
  }
  const p = run("a");
  await ready([addr]);
  const { message, headers } = await session(addr);
  await message();
  const store = await mf.getR2Bucket("STORE");
  assert.ok((await store.head("integration/test/HEAD")).size);
  assert.ok((await store.list({ prefix: "integration/test/packs/" })).objects.length > 1);
  await stop(p);
  run("b");
  await ready([addr]);
  await restored(addr, headers);
});
