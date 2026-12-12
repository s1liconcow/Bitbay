import test from "node:test";
import assert from "node:assert/strict";
import { appStorage, tenantStorage } from "../server/tenants.js";
import { ensureRepo, GitStore, repoView, transport } from "../server/git.js";
import { flush, pkt, unpackLines, zero } from "../server/git-wire.js";
import { readState } from "../server/state.js";
import { blankState } from "../server/seed.js";

const origin = "https://git.example.test", token = "service".repeat(6);

// A single initial push contains a complete pack. Retain its bytes independently
// of the workspace and fault the confirmation and readback boundaries.
function fixture() {
  const state = blankState();
  state.repos.push({ id: "app", refs: {}, created: 1234, keys: [] },
    { id: "skills", skillLibrary: true, skillLibraryVersion: 2, refs: {} });
  const calls = [], tips = new Map();
  let body = JSON.stringify(state);
  const env = {
    OBJGIT_URL: origin, OBJGIT_TOKEN: token, OBJGIT_WORKSPACE: "original",
    GIT: {
      async get(key) { return key === "workspace.json" ? { body, httpEtag: "1" } : null; },
      async put(key, value) {
        assert.equal(key, "workspace.json");
        body = value;
        return { httpEtag: "2" };
      },
    },
    async objgitFetch(url, init) {
      calls.push({ url, init });
      const reply = data => new Response(data, { headers: { "Content-Type": init.headers.Accept } });
      if (init.method === "GET") {
        const refs = [...tips].map(([oid]) => oid + " refs/heads/bitbay/" + oid);
        if (!refs.length) refs.push(zero + " capabilities^{}");
        refs[0] += "\0report-status";
        return reply(Buffer.concat([pkt("# service=git-receive-pack\n"), flush, ...refs.map(pkt), flush]));
      }
      const { lines, offset } = unpackLines(init.body);
      if (url.endsWith("git-receive-pack")) {
        const [, oid, ref] = lines[0].split("\0")[0].split(" ");
        tips.set(oid, init.body.subarray(offset));
        if (env.fault === "lost") throw Error("network failure");
        return reply(Buffer.concat([pkt("unpack ok\n"), pkt("ok " + ref + "\n"), flush]));
      }
      const pack = tips.get(lines[0].split(" ")[1]);
      if (!pack) return new Response(null, { status: 404 });
      return reply(Buffer.concat([pkt("NAK\n"), env.fault === "corrupt" ? pack.subarray(1) : pack]));
    },
  };
  return { calls, env, tips, storage: () => tenantStorage(appStorage(env), "original") };
}

test("ObjGit does not publish a tip on a lost response or failed verification and reuses it on retry", async () => {
  const f = fixture();
  for (const fault of ["lost", "corrupt"]) {
    f.env.fault = fault;
    await assert.rejects(ensureRepo(f.storage(), "app"), { status: 502 });
    assert.deepEqual((await readState(f.storage())).state.repos[0].refs, {});
  }
  f.env.fault = null;
  const view = await repoView(f.storage(), "app", "main", "README.md");
  assert.match(view.content, /^# app/);
  assert.deepEqual(view.refs, { main: view.head });
  assert.deepEqual([...f.tips.keys()], [view.head]);
  assert.equal(f.calls.filter(c => c.url.endsWith("git-receive-pack") && c.init.body).length, 1);
  const req = new Request("https://bitbay.test/git/original/app.git/git-upload-pack", {
    method: "POST", headers: { Authorization: "Basic client-secret", Cookie: "member" },
    body: Buffer.concat([pkt("want " + view.head + "\n"), flush, pkt("done\n")]),
  });
  const res = await transport(req, f.storage(), "app", "git-upload-pack", {});
  assert.deepEqual(Buffer.from(await res.arrayBuffer()).subarray(8), f.tips.get(view.head));
  for (const { url, init } of f.calls) {
    assert.ok(url.startsWith(origin + "/original/app.git/"));
    assert.equal(init.headers.Authorization, "Bearer " + token);
    assert.equal(init.headers.Cookie, undefined);
    assert.equal(init.redirect, "manual");
  }
});

test("ObjGit is scoped to the selected workspace and fails closed on an unsafe endpoint or redirect", async () => {
  const f = fixture();
  const other = crypto.randomUUID();
  assert.equal(tenantStorage(appStorage(f.env), other).objgit, undefined);
  for (const url of ["http://git.example.test", origin + "/path", "https://user:password@git.example.test", "invalid"]) {
    assert.throws(() => appStorage({ ...f.env, OBJGIT_URL: url }), { status: 503 });
  }
  assert.throws(() => appStorage({ ...f.env, OBJGIT_TOKEN: "" }), { status: 503 });
  assert.throws(() => new GitStore(f.storage(), "../other"), { status: 400 });
  f.env.objgitFetch = async () => Response.redirect("https://elsewhere.example.test");
  await assert.rejects(ensureRepo(f.storage(), "app"), { status: 502 });
  assert.deepEqual((await readState(f.storage())).state.repos[0].refs, {});
});
