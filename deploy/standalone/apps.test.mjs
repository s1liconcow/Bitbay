import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { request } from "node:http";
import { GitStore } from "../../server/git.js";
import { appStorage, tenantStorage } from "../../server/tenants.js";
import { approved, launch } from "./apps.mjs";
import { workspaces } from "./storage.mjs";

function memoryBucket() {
  const entries = new Map();
  return {
    async get(key) { return entries.get(key); },
    async put(key, value, { onlyIf } = {}) {
      const prior = entries.get(key);
      if (onlyIf?.has("If-None-Match") && prior ||
          onlyIf?.has("If-Match") && onlyIf.get("If-Match") !== prior?.httpEtag) return null;
      const o = { body: Buffer.from(value), size: value.length, httpEtag: crypto.randomUUID() };
      entries.set(key, o);
      return o;
    },
    async keys(prefix) { return [...entries.keys()].filter(k => k.startsWith(prefix)); },
  };
}

test("mail and searchable notes survive discarding all local handles", async () => {
  const git = memoryBucket();
  const room = () => workspaces(git).getByName("original");
  const entry = { id: "one", at: 1, kind: "note", text: "restore", author: "Ada",
    role: "provider", run: null, issue: null, repo: null };
  await room().memory({ op: "contribute", entry });
  assert.equal((await room().memory({ op: "query", match: "restore", limit: 5 })).entries[0].id, "one");
  const address = "a@example.org";
  await room().mail({ address, op: "receive", message: { id: "1", at: 1,
    subject: "subject", body: "message", correspondent: "b@example.org", replyTo: null,
    messageId: null, parent: null, author: null } });
  assert.equal((await room().mail({ op: "list", address, folder: "inbox" })).unread, 1);
});

test("pinned release in real workerd, Wasm, SQL and object capability isolation", async t => {
  const sockets = await mkdtemp(join(tmpdir(), "bb-w-"));
  const git = memoryBucket(), env = { GIT: git };
  const repo = "hello", workspace = "original";
  const store = tenantStorage(appStorage(env), workspace);
  const db = new GitStore(store, repo);
  const tree = {};
  const source = `import answer from "./answer.wasm";
    import { objects, sqlite, wasm } from "./bitbay.js";
    export default { async fetch(req, env) {
      if (new URL(req.url).pathname === "/disabled")
        return Response.json({disabled: !sqlite && !env.DB && !objects && !env.BUCKET});
      if (new URL(req.url).pathname === "/escape") {
        try { await sqlite.prepare("ATTACH ':memory:' AS other").run(); return new Response("bad"); }
        catch { return new Response("denied"); }
      }
      if (new URL(req.url).pathname === "/read")
        return Response.json({name: await sqlite.prepare("SELECT name FROM person").first("name"),
          value: await (await objects.get("greet")).text()});
      const {exports} = await wasm.instantiate(answer);
      await sqlite.batch([sqlite.prepare("CREATE TABLE person(name TEXT)"),
        sqlite.prepare("INSERT INTO person VALUES (?)").bind("Ada")]);
      await objects.put("greet","hello");
      await objects.put("remove","gone");
      await objects.delete("remove");
      return Response.json({answer: exports.answer(), row: await env.DB.prepare("SELECT * FROM person").first(),
        objects: (await env.BUCKET.list()).objects, gone: await objects.get("remove")});
    }}`;
  for (const [name, bytes] of Object.entries({
    ".bitbay/worker.js": source,
    ".bitbay/answer.wasm": Buffer.from("0061736d010000000105016000017f03020100070a0106616e7377657200000a06010400412a0b", "hex"),
    "public/index.html": "home", "public/.env": "private",
  })) tree[name] = { mode: "100644", oid: await db.save("blob", Buffer.from(bytes)) };
  const head = await db.commit(tree, null, "Ada", "launch");
  const spec = { repo, workspace, release: "rel-one", head, directory: "public", worker: true, sqlite: true, objects: true };
  const state = { repos: [{ id: repo }], releases: [] };
  await store.put("workspace.json", JSON.stringify(state));
  await assert.rejects(approved(env, spec), /published/);
  state.releases.push({ id: spec.release, repo, head });
  await store.put("workspace.json", JSON.stringify(state));
  await assert.rejects(approved(env, { ...spec, head: "0".repeat(40) }), /published/);
  const { modules, manifest } = await approved(env, spec);
  assert.deepEqual(Object.keys(manifest), ["/index.html"]);
  globalThis.BITBAY_BINDINGS = await readFile("bindings.js", "utf8");
  let app;
  t.after(async () => {
    app?.close();
    await rm(sockets, { recursive: true, force: true });
  });
  const start = cfg => launch(git, cfg, modules, sockets, resolve("../../node_modules/@cloudflare/workerd-linux-64/bin/workerd"));
  async function get(path) {
    const req = request({ path, socketPath: app.socketPath });
    req.end();
    const [res] = await once(req, "response");
    let text = "";
    for await (const chunk of res) text += chunk;
    assert.equal(res.statusCode, 200, text);
    return text;
  }
  app = await start(spec);
  assert.deepEqual(JSON.parse(await get("/")), { answer: 42, row: { name: "Ada" },
    objects: [{ key: "greet", size: 5 }], gone: null });
  assert.equal(await get("/escape"), "denied");
  app.close();
  app = await start(spec);
  assert.deepEqual(JSON.parse(await get("/read")), { name: "Ada", value: "hello" });
  app.close();
  app = await start({ ...spec, sqlite: false, objects: false });
  assert.deepEqual(JSON.parse(await get("/disabled")), { disabled: true });
});

test("run log replay, conflicting retry and reads across a sealed chunk", async () => {
  const { traces } = await import("./trace.mjs");
  const { readTracePage } = await import("../../server/run-trace.js");
  const git = memoryBucket();
  const tenant = { workspaceId: "original" };
  const url = new URL("https://in-process.invalid/v1/objects/runs/original/run-one");
  async function send(id, value) {
    return (await traces(git).traceFetch(url, {
      method: "POST", headers: { "Idempotency-Key": id },
      body: JSON.stringify({ id, text: value }) + "\n",
    })).status;
  }
  const message = "é".repeat(650);
  for (let i = 0; i < 60; i++) assert.equal(await send(String(i), message), 201);
  assert.equal(await send("0", message), 200);
  assert.equal(await send("0", "other"), 409);
  const first = await readTracePage(traces(git), tenant, "run-one", "0");
  assert.ok(first.more);
  const second = await readTracePage(traces(git), tenant, "run-one", String(first.next));
  assert.equal(second.more, false);
  assert.deepEqual([...first.entries, ...second.entries].map(r => r.id), Array.from({ length: 60 }, (_, i) => String(i)));
});
