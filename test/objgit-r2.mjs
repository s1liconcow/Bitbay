// Local integration test. Build the pinned daemon first with deploy/objgit/build.sh.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { Miniflare } from "miniflare";
import { appStorage, tenantStorage } from "../server/tenants.js";
import { editFile, ensureRepo, GitStore, repoView } from "../server/git.js";
import { transact } from "../server/state.js";

const token = randomBytes(32).toString("hex");
const credentials = { accessKeyId: "local", secretAccessKey: "local-test-secret" };
const mf = new Miniflare({
  cf: false, enableDevRegistry: false,
  workers: [{
    config: {
      name: "objgit", compatibilityDate: "2026-11-01",
      env: {
        GIT: { type: "r2", name: "workspace" },
        PACKS: { type: "r2", name: "packs", dev: { experimentalS3Credentials: credentials } },
      },
    },
    legacy: { serviceWorkerScript: 'addEventListener("fetch", e => e.respondWith(new Response("ok")))' },
  }],
});

let daemon;
async function start() {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const addr = "127.0.0.1:" + probe.address().port;
  probe.close();
  await once(probe, "close");
  daemon = spawn("dist/objgit/objgitd", [
    "-http-bind=" + addr, "-metrics-bind=", "-allow-push", "-erofs-snapshots=false",
    "-snapshot-cache-bytes=0", "-slog-level=ERROR",
  ], {
    stdio: "inherit",
    env: {
      R2_ENDPOINT: (await mf.ready).origin + "/cdn-cgi/local/r2/s3",
      AWS_ACCESS_KEY_ID: credentials.accessKeyId, AWS_SECRET_ACCESS_KEY: credentials.secretAccessKey,
      AWS_REQUEST_CHECKSUM_CALCULATION: "when_required", AWS_RESPONSE_CHECKSUM_VALIDATION: "when_required",
      BUCKET: "packs", OBJGIT_TOKEN: token,
    },
  });
  const origin = "http://" + addr;
  for (let i = 0; i < 80 && daemon.exitCode === null; i++) {
    const res = await fetch(origin + "/original/app.git/info/refs?service=git-receive-pack").catch(() => null);
    if (res) {
      assert.equal(res.status, 401);
      return origin;
    }
    await delay(50);
  }
  throw new Error("ObjGit failed to start");
}
async function stop() {
  if (daemon && daemon.exitCode === null) {
    daemon.kill();
    await once(daemon, "exit");
  }
}
try {
  const GIT = await mf.getR2Bucket("GIT"), packs = await mf.getR2Bucket("PACKS");
  const id = crypto.randomUUID();
  const legacy = tenantStorage(appStorage({ GIT }), id);
  await transact(legacy, null, s => s.repos.unshift({ id: "app", refs: {}, created: 1000 }));
  const base = (await ensureRepo(legacy, "app")).refs.main;
  const before = (await GIT.list({ prefix: "workspaces/" + id + "/git/" })).objects;
  assert.ok(before.length > 0);
  async function connect() {
    const env = { GIT, OBJGIT_URL: await start(), OBJGIT_TOKEN: token };
    return { env, storage: tenantStorage(appStorage(env), id) };
  }
  const { storage } = await connect();
  assert.equal((await repoView(storage, "app", "main")).head, base);
  const { result } = await editFile(storage, { name: "Ada" }, {
    repo: "app", base, path: "README.md", content: "R2 test", message: "Edit", requestId: "r2",
  });
  const keys = (await packs.list({ prefix: id + "/app/" })).objects.map(o => o.key);
  assert.ok(keys.includes(id + "/app/packed-refs"));
  assert.ok(keys.some(key => key.endsWith(".bin")));
  assert.ok(keys.some(key => key.endsWith(".cue")));
  assert.equal((await GIT.list({ prefix: "workspaces/" + id + "/git/" })).objects.length, before.length);
  await stop();
  // Neither a warm daemon cache nor the old loose objects may hide a missing pack.
  await GIT.delete(before.map(o => o.key));
  const next = await connect();
  const view = await repoView(next.storage, "app", "main", "README.md");
  assert.equal(view.content, "R2 test");
  assert.deepEqual(view.commits.map(c => c.oid), [result.head, base]);
  const other = tenantStorage(appStorage(next.env), crypto.randomUUID());
  await assert.rejects(new GitStore(other, "app").object(view.head), { status: 404 });
  const race = await Promise.allSettled(["one", "two"].map(content =>
    editFile(next.storage, { name: "Ada" }, {
      repo: "app", base: view.head, path: "README.md", content, message: content, requestId: content,
    }),
  ));
  assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(race.find(r => r.status === "rejected").reason.status, 409);
  const winner = race.find(r => r.status === "fulfilled").value.result.head;
  assert.equal((await repoView(next.storage, "app", "main")).head, winner);
  console.log("ObjGit passed R2 migration, restart, isolation and concurrent edits");
  const suite = spawn(process.execPath, [
    "--test", "--test-name-pattern=provider can stream|GitHub |Git skills pin|a channel ticket builds|flush-only|upgrading a skills repo",
    "test/workflow.test.mjs",
  ], { stdio: "inherit", env: {
    ...process.env, BITBAY_TEST_OBJGIT_URL: next.env.OBJGIT_URL, BITBAY_TEST_OBJGIT_TOKEN: token,
  } });
  assert.equal((await once(suite, "exit"))[0], 0);
} finally {
  await stop();
  await mf.dispose();
}
