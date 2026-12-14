import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { runInNewContext } from "node:vm";
import { spawn, execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHmac, createHash, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import worker from "../server/worker.js";
import { localMemory } from "../scripts/local-memory.mjs";
import { directory } from "../server/chief.js";
import { downloadFile } from "../server/files.js";
import { artifactResponse } from "../server/evidence.js";
import { logRun } from "../server/delivery.js";
import { publicText, syncActivity } from "../server/memory-index.js";
import { appStorage, r2Storage, tenantStorage } from "../server/tenants.js";
import { editAuth, randomToken, tokenHash } from "../server/auth-store.js";
import { command, providerWork, credentials } from "../server/operations.js";
import { transact, publicState, readState } from "../server/state.js";
import { GitStore, repoView } from "../server/git.js";
import { librarySkills, starterSkills } from "../public/skills.js";
import { templateInstructions } from "../server/templates.js";
import { blankState } from "../server/seed.js";
import { templateHandle, templateOptions, starterTemplates } from "../public/templates.js";
import { agentDirectory, explicitAgents } from "../public/team.js";
import { boardLabels } from "../public/workflow.js";
import { installer, version } from "../scripts/cli-release.mjs";

// Exercise the same protocol fixtures against the release binary or the
// standalone download. Node-only test runs keep covering the latter.
function startProvider(options) {
  const cli = process.env.BITBAY_TEST_CLI;
  return cli
    ? spawn(cli, ["provider", "start", "--no-input"], options)
    : spawn(process.execPath, ["cli/internal/provider/runner.mjs"], options);
}

test("Mission Control receives progress before inference completes and retains usage after completion", async (t) => {
  const jobs = [], notifications = [];
  let respond, entered;
  const started = new Promise((resolve) => { entered = resolve; });
  const env = {
    WORK: { async sendBatch(batch) { jobs.push(...batch); } },
    LIVE: { getByName() { return { async changed() { notifications.push(Date.now()); } }; } },
    AI: { async run() {
      entered();
      return new Promise((resolve) => { respond = resolve; });
    } },
  };
  const f = await memoryFixture(t, env);
  await f.doCommand("message.post", { channel: "engineering", body: "@chief What should I work on next?" });
  const { performWork } = await import("../server/background.js");
  const work = performWork(env, f.storage, jobs[0].body.key, { storage: f.root, origin: f.origin });
  await started;
  const during = (await f.api("/api/state")).value.state.chiefSessions[0];
  assert.equal(during.status, "Running");
  assert.equal(during.log.at(-1).text, "Requesting a model response.");
  assert.ok(notifications.length >= 2);
  respond({ response: { reply: "Your queue is ready.", actions: [] }, usage: { prompt_tokens: 1000, completion_tokens: 100 }, reasoning: "PRIVATE_REASONING_SENTINEL" });
  await work;
  const after = (await f.api("/api/state")).value.state;
  const task = after.chiefSessions[0];
  assert.equal(task.status, "Completed");
  assert.equal(task.usage.costUsd, 0.0005183);
  assert.equal(task.usage.calls, 1);
  assert.equal(task.usage.inputTokens, 1000);
  assert.ok(task.completed >= task.started);
  assert.ok(task.log.some((l) => l.text.startsWith("Model response received")));
  assert.ok(!JSON.stringify(after).includes("PRIVATE_REASONING_SENTINEL"));
  await performWork(env, f.storage, jobs[0].body.key, { storage: f.root, origin: f.origin });
  assert.equal((await readState(f.storage)).state.work[0].usage.calls, 1);
});

function bucket() {
  const objects = new Map();
  return {
    async get(key) {
      const obj = objects.get(key);
      return obj && { ...obj };
    },
    async put(key, value, { onlyIf }) {
      const old = objects.get(key);
      if (
        (onlyIf.has("If-None-Match") && old) ||
        (onlyIf.has("If-Match") && old?.httpEtag !== onlyIf.get("If-Match"))
      )
        return null;
      const body = Buffer.from(value),
        httpEtag = '"' + createHash("sha256").update(body).digest("hex") + '"';
      objects.set(key, { body, httpEtag, size: body.length });
      return { httpEtag };
    },
  };
}

test("CLI task credentials can use workspace repos and artifacts, then expire with the task", async (t) => {
  const f = await fixture(); t.after(f.close);
  await f.doCommand("repo.create", { name: "primary" });
  await f.doCommand("repo.create", { name: "reference" });
  const issue = await f.doCommand("issue.create", { title: "Use workspace tools" });
  await f.doCommand("run.queue", { issue: issue.id, repo: "primary", harness: "Codex CLI" });
  const provider = await f.doCommand("provider.create", { name: "CLI workstation", harness: "Codex CLI" });
  const { job } = await providerWork(f.storage, credentials(provider.token, "rdp"), "claim", { protocol: 5, models: [], mcpServers: [] });
  const headers = { Authorization: "Bearer " + job.agentToken };
  const call = (command, args = {}) => f.api("/api/cli", { command, args, requestId: crypto.randomUUID() }, headers);
  assert.deepEqual((await call("repos.list")).value.map((r) => r.id), ["primary", "reference", "skills"]);
  assert.equal((await call("repos.read", { repo: "reference", path: "README.md" })).status, 200);
  assert.equal((await call("repos.create", { name: "agent-created" })).status, 200);
  const { authorizeGit } = await import("../server/operations.js");
  const git = await authorizeGit(f.storage, "reference", job.agentToken, { storage: f.root });
  assert.equal(git.branch, job.branch);
  assert.equal(git.write, true);
  const uploaded = await fetch(f.origin + "/api/cli/artifact?name=reports%2Fresult.txt", { method: "POST", headers, body: "artifact from CLI" });
  assert.equal(uploaded.status, 201);
  const file = await uploaded.json();
  assert.equal((await call("artifacts.list")).value[0].name, "reports/result.txt");
  const downloaded = await fetch(f.origin + "/api/cli/artifact?id=" + file.id, { headers });
  assert.equal(await downloaded.text(), "artifact from CLI");
  const report = await fetch(f.origin + "/api/cli/artifact?name=report.html", {
    method: "POST", headers, body: "<h1>Review</h1><script>throw Error()</script>",
  });
  const path = "/api/artifacts/" + (await report.json()).id;
  const preview = await f.request(path + "?preview=1");
  assert.equal(preview.headers.get("Content-Type"), "text/html");
  assert.match(preview.headers.get("Content-Security-Policy"), /^sandbox; default-src 'none'/);
  assert.match((await f.request(path)).headers.get("Content-Disposition"), /^attachment/);
  assert.equal((await call("workspace.rename", { name: "not an exposed tool" })).status, 404);
  await f.doCommand("run.cancel", { id: job.id });
  assert.equal((await call("repos.list")).status, 401);
  await f.doCommand("provider.revoke", { id: provider.id });
  assert.equal((await f.api("/api/cli", { command: "repos.list" }, { Authorization: "Bearer " + provider.token })).status, 401);
});
async function server(handler) {
  const instance = http.createServer(handler);
  instance.listen(0, "127.0.0.1");
  await once(instance, "listening");
  return {
    origin: "http://127.0.0.1:" + instance.address().port,
    close: () => {
      instance.closeAllConnections();
      instance.close();
    },
  };
}
async function fixture(bindings = {}) {
  if (process.env.BITBAY_TEST_OBJGIT_URL) {
    bindings = {
      OBJGIT_URL: process.env.BITBAY_TEST_OBJGIT_URL,
      OBJGIT_TOKEN: process.env.BITBAY_TEST_OBJGIT_TOKEN,
      ...bindings,
    };
  }
  const git = bucket(),
    root = appStorage({ GIT: git, ...bindings });
  const app = await server(async (req, res) => {
    try {
      const url = "http://" + req.headers.host + req.url;
      const request = new Request(url, {
        method: req.method,
        headers: req.headers,
        ...(["GET", "HEAD"].includes(req.method)
          ? {}
          : { body: req, duplex: "half" }),
      });
      const out = await worker.fetch(request, {
        GIT: git,
        ORIGIN: app.origin,
        AUTH_SECRET: "x".repeat(64),
        ...bindings,
      });
      res.writeHead(out.status, Object.fromEntries(out.headers));
      res.end(Buffer.from(await out.arrayBuffer()));
    } catch (e) {
      res.writeHead(500);
      res.end("Test adapter error");
    }
  });
  const tenant = crypto.randomUUID(),
    session = randomToken();
  await editAuth({ storage: root }, (auth, at) => {
    auth.members.push({
      id: "qa",
      name: "QA engineer",
      email: "qa@example.test",
      handle: randomToken(),
    });
    auth.memberships.push({
      workspaceId: tenant,
      accountId: "qa",
      id: "qa",
      role: "owner",
    });
    auth.sessions.push({
      hash: tokenHash(session),
      origin: app.origin,
      memberId: "qa",
      workspaceId: tenant,
      created: at,
      expires: at + 3600000,
    });
  });
  const storage = tenantStorage(root, tenant);
  const request = (path, body, headers = {}, redirect = "follow") =>
    fetch(app.origin + path, {
      redirect,
      method: body ? "POST" : "GET",
      headers: {
        Cookie: "__Host-relaydeck-session=" + session,
        Origin: app.origin,
        "Content-Type": "application/json",
        "X-Relaydeck-Request": "1",
        ...headers,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const api = async (path, body, headers) => {
    const res = await request(path, body, headers);
    return { status: res.status, value: await res.json() };
  };
  const doCommand = async (type, values = {}) => {
    const res = await api("/api/command", {
      type,
      requestId: crypto.randomUUID(),
      ...values,
    });
    assert.equal(res.status, 200, res.value.error);
    return res.value.result;
  };
  return { ...app, git, tenant, root, storage, request, api, doCommand };
}
test("workspace removal requires a same-origin owner session and exact confirmation for the target", async t => {
  const f = await fixture();
  t.after(f.close);
  await f.doCommand("workspace.rename", { name: "Workshop" });
  const id = f.tenant, path = "/api/workspaces/archive";
  const body = { id, confirmation: "Workshop" };
  const other = await f.api("/api/workspaces", { operationId: crypto.randomUUID() });
  assert.equal((await f.api(path)).status, 405);
  assert.equal((await f.api(path, body, { Cookie: "" })).status, 401);
  assert.equal((await f.api(path, body, { Origin: "https://other.test" })).status, 403);
  assert.equal((await f.api(path, { id })).status, 400);
  assert.equal((await f.api(path, { ...body, confirmation: "workshop" })).status, 400);
  assert.equal((await f.api(path + "?workspace=" + other.value.workspaceId, body)).status, 400);
  assert.equal((await f.api("/api/workspaces/delete", body)).status, 409);
  for (const role of ["admin", "operator", "viewer", "removed"]) {
    await editAuth({ storage: f.root }, (state, at) => {
      const seat = state.memberships.find(s => s.workspaceId === id);
      seat.role = role === "removed" ? "owner" : role;
      if (role === "removed") seat.removed = at;
    });
    assert.equal((await f.api(path, body)).status, 403);
  }
  assert.equal((await f.api("/api/state")).value.user.workspaceId, other.value.workspaceId);
});

test("archive closes all member and service access, cancels invites and preserves work for restore", async t => {
  const queue = [];
  const f = await fixture({
    EMAIL: { async send() {} },
    WORK: { async sendBatch(batch) { queue.push(...batch); } },
  });
  t.after(f.close);
  const id = f.tenant, token = randomToken();
  const admin = { Cookie: "__Host-bitbay-session=" + token };
  await editAuth({ storage: f.root }, (s, at) => {
    s.members.push({ id: "a", name: "Admin", email: "a@example.test" });
    s.memberships.push({ id: "a", accountId: "a", workspaceId: id, role: "admin" });
    s.sessions.push({ hash: tokenHash(token), memberId: "a", workspaceId: id,
      origin: f.origin, created: at, expires: at + 3600000 });
  });
  await f.doCommand("workspace.rename", { name: "Shared" });
  const invite = await f.api("/api/workspace/invitations", {
    name: "Guest", email: "guest@example.test", role: "viewer",
  });
  const link = new URL(invite.value.acceptUrl).hash.slice("#invite=".length);
  await f.doCommand("repo.create", { name: "app" });
  const key = await f.doCommand("repo.key", { repo: "app" });
  const git = () => f.request("/git/" + id + "/app.git/info/refs?service=git-upload-pack",
    undefined, { Authorization: "Basic " + Buffer.from("user:" + key.token).toString("base64") });
  const provider = await f.doCommand("provider.create", { name: "QA", harness: "Codex CLI" });
  const bearer = { Authorization: "Bearer " + provider.token };
  const cli = () => f.api("/api/cli", { command: "status" }, bearer);
  assert.equal((await cli()).status, 200);
  assert.equal((await git()).status, 200);
  await f.doCommand("message.post", { channel: "engineering", body: "@chief Plan the release" });
  const other = (await f.api("/api/workspaces", { operationId: crypto.randomUUID() })).value.workspaceId;
  await f.api("/api/workspaces/select", { id });
  const archive = () => f.api("/api/workspaces/archive", { id, confirmation: "Shared" });
  const concurrent = await Promise.all([archive(), archive()]);
  assert.equal(concurrent.filter(r => r.status === 200).length, 1);
  assert.ok(concurrent.every(r => [200, 403, 409].includes(r.status)));
  assert.equal((await f.api("/api/state")).value.user.workspaceId, other);
  const list = (await f.api("/api/workspaces")).value;
  assert.deepEqual(list.workspaces.map(w => w.id), [other]);
  const [archived] = list.archived;
  assert.equal(archived.id, id);
  assert.equal(archived.name, "Shared");
  assert.deepEqual((await f.api("/api/workspaces", undefined, admin)).value, { workspaces: [], archived: [] });
  assert.equal((await f.api("/api/state", undefined, admin)).value.state, null);
  for (const headers of [admin, {}]) {
    for (const path of ["/api/state", "/api/workspace/access", "/api/live"])
      assert.equal((await f.api(path + "?workspace=" + id, undefined, headers)).status, 403);
    assert.equal((await f.api("/api/workspaces/select", { id }, headers)).status, 403);
  }
  for (const action of ["restore", "delete"])
    assert.equal((await f.api("/api/workspaces/" + action, { ...archived, confirmation: "Shared" }, admin)).status, 403);
  assert.equal((await f.api("/auth/invite/branding", { invite: link })).status, 404);
  assert.equal((await cli()).status, 403);
  assert.equal((await git()).status, 403);
  assert.equal((await f.api("/api/provider/claim", { protocol: 5 }, bearer)).status, 403);
  assert.equal((await f.api("/hooks/slack/" + id + "/" + crypto.randomUUID(), {})).status, 403);
  let ack = false;
  await worker.queue({ messages: [{ body: queue[0].body, ack() { ack = true; }, retry() {} }] }, { GIT: f.git });
  assert.ok(ack);
  assert.equal((await readState(f.storage)).state.work[0].status, "queued");
  assert.equal((await f.api("/api/workspaces/restore", archived)).status, 200);
  assert.equal((await f.api("/api/state", undefined, admin)).value.user.role, "admin");
  const access = (await f.api("/api/workspace/access")).value;
  assert.deepEqual(access.invitations, []);
  assert.deepEqual(access.events.slice(0, 2).map(e => e.action), ["Restored workspace", "Archived workspace"]);
  assert.equal((await cli()).status, 200);
  assert.equal((await git()).status, 200);
});

test("username defaults for legacy owners and edits stay with the signed-in account", async t => {
  const f = await mailFixture(t);
  const profile = async () => (await f.api("/api/passkeys")).value;
  assert.equal((await profile()).name, "QA engineer");
  await editAuth({ storage: f.root }, s => { s.members[0].name = "Workspace Owner"; });
  assert.equal((await profile()).name, "qa");
  const update = (name, headers) => f.api("/auth/profile", { name, id: "other" }, headers);
  assert.equal((await update("test", { Cookie: "" })).status, 401);
  for (const invalid of [" ", "a".repeat(71), "a\nb"])
    assert.equal((await update(invalid)).status, 400);
  assert.equal((await update("  Casey  ")).value.name, "Casey");
  assert.equal((await profile()).email, "qa@example.test");
  assert.equal((await f.api("/api/state")).value.user.name, "Casey");
  await update("Workspace Owner");
  assert.equal((await profile()).name, "Workspace Owner");
});

test("deletion is final, rejects stale confirmations and leaves the last workspace's account usable", async t => {
  const f = await mailFixture(t);
  await f.connect();
  const id = f.tenant, confirmation = "Untitled workspace";
  const list = async () => (await f.api("/api/workspaces")).value;
  assert.equal((await f.api("/api/workspaces/archive", { id, confirmation })).value.workspaceId, null);
  const [archived] = (await list()).archived;
  assert.equal((await f.api("/api/state")).value.state, null);
  assert.equal((await f.api("/api/command", { type: "workspace.rename", name: "Gone" })).status, 403);
  assert.match(await f.receive("Subject: Test\r\n\r\nHello"), /unavailable/);
  const remove = body => f.api("/api/workspaces/delete", body);
  assert.equal((await remove(archived)).status, 400);
  assert.equal((await remove({ ...archived, confirmation, archivedAt: archived.archivedAt - 1 })).status, 409);
  assert.equal((await f.api("/api/workspaces/restore", archived)).status, 200);
  assert.equal((await remove({ ...archived, confirmation })).status, 409);
  await f.api("/api/workspaces/archive", { id, confirmation });
  const [latest] = (await list()).archived;
  assert.equal((await remove({ ...latest, confirmation })).status, 200);
  assert.deepEqual(await list(), { workspaces: [], archived: [] });
  assert.equal((await f.api("/api/workspaces/restore", latest)).status, 403);
  assert.equal((await f.api("/api/state?workspace=" + id)).status, 403);
  assert.equal((await f.api("/api/passkeys")).status, 200);
  assert.match(await f.receive("Subject: Test\r\n\r\nHello"), /unavailable/);
  const operationId = crypto.randomUUID();
  const next = (await f.api("/api/workspaces", { operationId })).value.workspaceId;
  assert.ok(next && next !== id);
  assert.equal((await f.api("/api/state")).value.user.workspaceId, next);
  await f.api("/api/workspaces/archive", { id: next, confirmation });
  assert.equal((await f.api("/api/workspaces", { operationId })).status, 403);
});

test("workspace branding persists, merges independent edits and keeps logos tenant-scoped", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const scoped = (path, id = f.tenant) => path + "?workspace=" + id;
  const state = async (id) => (await f.api(scoped("/api/state", id))).value.state.branding;
  const save = (patch, requestId = crypto.randomUUID()) =>
    f.api(scoped("/api/command"), { type: "workspace.branding", requestId, ...patch });
  const defaults = { theme: "bitbay", name: "", accent: "", logo: "" };
  assert.deepEqual(await state(), defaults);
  const { value: second } = await f.api("/api/workspaces", { operationId: crypto.randomUUID() });
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jr0kAAAAASUVORK5CYII=";
  const id = crypto.randomUUID();
  const changes = { theme: "relaydeck", logo: "data:image/png;base64," + png };
  const writes = await Promise.all([save(changes, id), save({ name: "Studio & Press", accent: "#AA4422" })]);
  assert.ok(writes.every((w) => w.status === 200));
  const current = await state(), logo = "/api/branding/logo/" + current.logo;
  assert.equal(current.theme, "relaydeck");
  assert.equal(current.name, "Studio & Press");
  assert.equal(current.accent, "#aa4422");
  assert.equal(current.logo, createHash("sha256").update(Buffer.from(png, "base64")).digest("hex"));
  const image = await f.request(scoped(logo));
  assert.equal(image.headers.get("Content-Type"), "image/png");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(png, "base64"));
  assert.deepEqual(await state(second.workspaceId), defaults);
  assert.equal((await f.request(scoped(logo, second.workspaceId))).status, 404);
  assert.equal((await f.request(scoped(logo), undefined, { Cookie: "" })).status, 401);
  assert.equal((await save({ theme: "unknown" })).status, 400);
  assert.equal((await save({ accent: "paper" })).status, 400);
  assert.equal((await save({ logo: "photo.jpg" })).status, 400);
  assert.deepEqual(await state(), current);
  await save(defaults);
  await save(changes, id);
  assert.deepEqual(await state(), defaults);
  assert.equal((await f.request(scoped(logo))).status, 404);
  for (const role of ["viewer", "operator", "admin"]) {
    await editAuth({ storage: f.root }, (s) => {
      s.memberships.find((m) => m.workspaceId === f.tenant).role = role;
    });
    assert.equal((await save({ name: "Shared branding" })).status, role === "admin" ? 200 : 403);
  }
});
const publicAssets = {
  async fetch(req) {
    const path = new URL(req.url).pathname;
    return new Response(await readFile(new URL("../public" + path, import.meta.url)));
  },
};
test("workspace branding reaches the initial HTML, account, access and valid invitation", async (t) => {
  let mail;
  const f = await fixture({
    EMAIL: { send: async (msg) => { mail = msg; } },
    ASSETS: publicAssets,
  });
  t.after(f.close);
  await f.doCommand("workspace.rename", { name: "Workshop" });
  await f.doCommand("workspace.branding", { theme: "relaydeck", name: "Press & Type", accent: "#185e82" });
  for (const path of ["/", "/account", "/settings/access"]) {
    const page = await f.request(path + "?workspace=" + f.tenant);
    const html = await page.text();
    assert.equal(page.headers.get("Cache-Control"), "private, no-store");
    assert.match(html, /data-theme="relaydeck"/);
    assert.match(html, /data-brand-name="Press &amp; Type"/);
    assert.match(html, /--accent:#185e82/);
  }
  const anonymous = await f.request("/?workspace=" + f.tenant, undefined, { Cookie: "" });
  assert.match(await anonymous.text(), /data-brand-name="Bitbay"/);
  const invite = await f.api("/api/workspace/invitations", {
    name: "Guest", email: "guest@example.test", role: "viewer",
  });
  assert.equal(invite.status, 201);
  assert.match(mail.text, /Workshop on Press & Type/);
  const token = new URLSearchParams(new URL(invite.value.acceptUrl).hash.slice(1)).get("invite");
  const view = () => f.api("/auth/invite/branding", { invite: token }, { Cookie: "" });
  const { value } = await view();
  assert.equal(value.brand.theme, "relaydeck");
  assert.equal(value.brand.name, "Press & Type");
  assert.equal(value.brand.accent, "#185e82");
  await f.api("/api/workspace/invitations/revoke", { id: invite.value.id });
  assert.equal((await view()).status, 404);
});
test("Bitbay Terminal is the default before sign-in and respects workspace overrides", async (t) => {
  const f = await fixture({ ASSETS: publicAssets });
  t.after(f.close);
  for (const path of ["/app", "/login", "/cli"]) {
    const html = await (await f.request(path, undefined, { Cookie: "" })).text();
    assert.match(html, /data-theme="bitbay"/);
    assert.match(html, /name="theme-color" content="#0a1012"/);
    assert.match(html, /rel="icon" href="\/bitbay-mark.png"/);
    assert.match(html, /<img src="\/bitbay-mark.png"/);
  }
  const page = await (await f.request("/app")).text();
  assert.match(page, /data-theme="bitbay"/);
  assert.match(page, /<title>Issue board · Bitbay<\/title>/);
  assert.match(page, /--accent:#ffb665/);
  const { value } = await f.api("/api/state");
  assert.equal(value.state.branding.theme, "bitbay");

  await f.doCommand("workspace.branding", { name: "Patch Room", accent: "#86ddfa" });
  const customized = await (await f.request("/app")).text();
  assert.match(customized, /data-theme="bitbay" data-custom-accent/);
  assert.match(customized, /data-brand-name="Patch Room"/);
  assert.match(customized, /--accent:#86ddfa/);

  await f.doCommand("workspace.branding", { theme: "atelier", accent: "" });
  const atelier = await (await f.request("/app")).text();
  assert.match(atelier, /data-theme="atelier"/);
  assert.match(atelier, /name="theme-color" content="#f8f6ef"/);
  assert.match(atelier, /rel="icon" href="\/atelier-mark.png"/);
  assert.match(atelier, /--accent:#ac4027/);
});
test("R2 compare-and-swap keeps concurrent mutations and applies retries once", async () => {
  const s = tenantStorage(r2Storage(bucket()), crypto.randomUUID()),
    user = { id: "owner", name: "Owner", role: "owner" };
  const action = {
    type: "issue.create",
    requestId: crypto.randomUUID(),
    title: "Handle duplicate requests",
    priority: "High",
  };
  await Promise.all([
    command(s, user, action),
    command(s, user, action),
    command(s, user, {
      ...action,
      requestId: crypto.randomUUID(),
      title: "Concurrent edit",
    }),
  ]);
  const { state } = await readState(s);
  assert.equal(state.issues.length, 2);
  assert.equal(new Set(state.issues.map((i) => i.id)).size, 2);
});
test("membership gates reads and writes, including explicit workspace selection", async (t) => {
  const f = await fixture();
  t.after(f.close);
  assert.equal(
    (await f.api("/api/state?workspace=" + crypto.randomUUID())).status,
    403,
  );
  const denied = await f.api(
    "/api/command",
    {
      type: "issue.create",
      requestId: crypto.randomUUID(),
      title: "Forbidden",
    },
    { Origin: "https://another.invalid" },
  );
  assert.equal(denied.status, 403);
  await editAuth({ storage: f.root }, (s) => {
    s.memberships[0].role = "viewer";
  });
  assert.equal((await f.api("/api/state")).status, 200);
  assert.equal(
    (
      await f.api("/api/command", {
        type: "repo.create",
        name: "no-write",
        requestId: crypto.randomUUID(),
      })
    ).status,
    403,
  );
});
test("Orbit Studio has stable, connected conversations, runs, artifacts and activity", async () => {
  const storage = tenantStorage(r2Storage(bucket()), "demo-" + "b".repeat(64));
  storage.demoTime = Date.now();
  const people = await directory({}, storage);
  const [me] = people;
  const { state } = await readState(storage);
  const view = publicState(state, me, people);
  assert.deepEqual((await readState(storage)).state, state);
  assert.equal(view.workspace, "Orbit Studio");
  assert.ok(view.channels.filter((c) => c.kind !== "dm").length >= 5);
  assert.ok(view.messages.length >= 60);
  assert.ok(view.chiefSessions.length >= 3);
  const sessions = [...view.runs, ...view.chiefSessions];
  const find = (items, id) => {
    const row = items.find((x) => x.id === id);
    assert.ok(row, "missing target " + id);
    return row;
  };
  const dms = view.channels.filter((c) => c.kind === "dm");
  assert.ok(dms.length >= 2);
  for (const c of dms) {
    const person = c.participants.find((id) => id !== me.id);
    const result = await command(storage, me, { type: "dm.open", person, requestId: crypto.randomUUID() }, people);
    assert.equal(result.result.id, c.id);
    assert.ok(!publicState(state, { id: "unrelated" }).messages.some((m) => m.channel === c.id));
  }
  const mentions = view.messages.filter((m) => m.mentions?.includes(me.id));
  assert.ok(mentions.some((m) => m.parent));
  assert.ok(mentions.filter((m) => m.at > view.prefs.read[m.channel]).length >= 3);
  for (const m of view.messages) {
    const channel = find(view.channels, m.channel);
    if (m.parent) {
      const parent = find(view.messages, m.parent);
      assert.equal(parent.channel, channel.id);
      assert.ok(!parent.parent && parent.at < m.at);
    }
    if (!m.bot) find(people, m.authorId);
    for (const id of m.mentions || []) assert.ok(m.body.includes("@" + find(people, id).name));
    if (m.card?.issue) find(view.issues, m.card.issue);
    if (m.card?.run) assert.equal(find(sessions, m.card.run).issue, m.card.issue);
    for (const a of m.actions || []) find(a.type === "issue.create" ? view.issues : sessions, a.id);
    for (const file of m.files || []) {
      const response = await downloadFile(storage, me, file.id);
      assert.equal((await response.arrayBuffer()).byteLength, file.size);
    }
  }
  for (const i of view.issues) find(view.messages, i.source);
  for (const r of sessions) {
    assert.ok(r.sample);
    assert.ok(r.log.length >= 2);
    assert.equal(find(view.messages, r.thread).channel, r.channel);
    if (r.role !== "chief") {
      find(view.issues, r.issue);
      find(view.repos, r.repo);
      find(view.providers, r.targetProvider);
    }
    if (r.status !== "Queued") assert.ok(r.usage.calls && r.usage.models.length);
    for (const file of r.artifacts || []) {
      const response = await artifactResponse(storage, file.id);
      assert.equal((await response.arrayBuffer()).byteLength, file.size);
    }
  }
  assert.ok(state.work.every((w) => w.status === "done"));
  const targets = { git: view.repos, issue: view.issues, agent: sessions, chat: view.messages };
  for (const e of view.events) {
    const target = find(targets[e.type], e.target);
    assert.ok(e.at <= storage.demoTime);
    if (e.type === "chat") assert.notEqual(find(view.channels, target.channel).kind, "dm");
  }
  assert.equal(new Set(view.events.map((e) => e.id)).size, view.events.length);
});

test("demo runs survive steering and competing tabs without duplicate results or live execution", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const root = r2Storage(bucket());
  const storage = tenantStorage(root, "demo-" + "c".repeat(64));
  storage.demoTime = Date.now();
  const [me] = await directory({}, storage);
  const user = { ...me, demo: true };
  const act = (type, args) => command(storage, user, { type, requestId: crypto.randomUUID(), ...args });
  const queue = {
    issue: "ENG-142", repo: "vector-api", harness: "Codex CLI", requestId: crypto.randomUUID(),
  };
  const { result: { id } } = await act("run.queue", queue);
  assert.equal((await act("run.queue", queue)).result.id, id);
  const tick = () => act("demo.advance");
  const run = (v) => v.state.runs.find((r) => r.id === id);
  assert.equal(run(await tick()).status, "Queued");
  t.mock.timers.tick(2500);
  await Promise.all([tick(), tick()]);
  const claimed = run(await readState(storage));
  assert.equal(claimed.status, "Running");
  assert.equal(claimed.usage.calls, 1);
  await act("session.pause", { id });
  await act("session.steer", { id, text: "Check the concurrent case" });
  t.mock.timers.tick(10000);
  assert.equal(run(await tick()).status, "Paused");
  await act("session.resume", { id });
  for (let n = 0; n < 3; n++) {
    t.mock.timers.tick(5000);
    await Promise.all([tick(), tick()]);
  }
  const done = await readState(storage);
  assert.equal(run(done).status, "Completed");
  assert.equal(run(done).usage.calls, 3);
  assert.ok(run(done).steers[0].applied);
  const replies = done.state.messages.filter((m) => m.card?.run === id && m.mentions?.includes(me.id));
  assert.equal(replies.length, 1);
  assert.equal(replies[0].parent, "m-1");
  assert.ok(done.state.work.every((w) => w.status === "done"));
  assert.ok(done.state.repos.filter((r) => !r.skillLibrary).every((r) => !r.refs.main));
  const second = await act("run.queue", { ...queue, requestId: crypto.randomUUID() });
  await act("run.cancel", { id: second.result.id });
  t.mock.timers.tick(5000);
  assert.equal((await tick()).state.runs[0].status, "Cancelled");
  const other = tenantStorage(root, "demo-" + "d".repeat(64));
  assert.ok(!(await readState(other)).state.runs.some((r) => r.id === id));
  const privateStorage = tenantStorage(root, crypto.randomUUID());
  await assert.rejects(command(privateStorage, user, {
    type: "demo.advance", requestId: crypto.randomUUID(),
  }), /Demo workspace required/);
  assert.equal((await readState(privateStorage)).state.messages.length, 0);
});

test("a specialist mention in the demo starts a linked run and a status question finds it", async () => {
  const env = { GIT: bucket(), AUTH_SECRET: randomToken() };
  const url = "https://demo.invalid";
  const first = await worker.fetch(new Request(url + "/api/state"), env);
  const cookie = first.headers.get("set-cookie").split(";")[0];
  const post = async (body, parent) => {
    const res = await worker.fetch(new Request(url + "/api/command", {
      method: "POST",
      headers: { Cookie: cookie, Origin: url, "X-Bitbay-Request": "1" },
      body: JSON.stringify({ requestId: crypto.randomUUID(), type: "message.post", channel: "design", body, parent }),
    }), env);
    assert.equal(res.status, 200);
    return res.json();
  };
  const created = await post("@qa ENG-139 Check the keyboard shortcuts");
  const run = created.state.runs[0];
  assert.equal(run.thread, created.result.id);
  assert.equal(run.repo, "console-web");
  assert.equal(run.role, "qa");
  assert.equal(run.template.id, "qa");
  assert.equal(run.harness, "Hosted AI");
  assert.equal(created.state.messages[0].author, run.template.name);
  assert.equal(run.status, "Queued");
  const response = await post("@qa status?", run.thread);
  assert.equal(response.state.runs.length, created.state.runs.length);
  assert.equal(response.state.messages[0].card.run, run.id);
  assert.equal(response.state.messages[0].parent, run.thread);
});

test("a sample review has real Git objects and merges the reviewed commit", async () => {
  const storage = tenantStorage(r2Storage(bucket()), "demo-" + "1".repeat(64)),
    user = { id: "demo", name: "Demo", role: "operator" };
  const review = await repoView(
    storage,
    "vector-api",
    "runs/demo-events-review",
    null,
    true,
  );
  assert.equal(review.changes.length, 2);
  const before = review.refs.main;
  await command(storage, user, {
    type: "run.merge",
    id: "run-82",
    requestId: crypto.randomUUID(),
  });
  const result = await repoView(storage, "vector-api", "main", "src/events.js");
  assert.notEqual(result.head, before);
  assert.equal(result.head, review.head);
  assert.match(result.content, /text\/event-stream/);
});
test(
  "downloadable provider claims an issue, clones Git, obtains a local response and publishes a mergeable review",
  { timeout: 90000 },
  async (t) => {
    const f = await fixture();
    t.after(f.close);
    let prompt;
    let localTurns = 0;
    const model = await server(async (req, res) => {
      if (req.url === "/api/tags") {
        res.end(JSON.stringify({ models: [{ name: "qwen2.5-coder:7b" }] }));
        return;
      }
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const request = JSON.parse(raw);
      prompt = request.prompt;
      localTurns++;
      assert.equal(request.format.properties.files.type, "array");
      assert.equal(request.stream, true);
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      const generated = JSON.stringify({
        summary: "Added the requested status file.",
        files:
          localTurns === 1
            ? [{ path: "README.md", content: "An incomplete proposal." }]
            : [
                { path: "status.txt", content: "ready\n" },
                { path: ".gitignore", content: ".bitbay/artifacts/\nignored.txt\n" },
                { path: "ignored.txt", content: "local only" },
                { path: ".bitbay/config.json", content: "{}" },
                { path: ".bitbay/artifacts/test.log", content: "passed\n" },
                {
                  path: ".relaydeck/artifacts/readiness.txt",
                  content: "ready\n",
                },
              ],
      });
      res.write(
        JSON.stringify({ response: generated.slice(0, 19), done: false }) +
          "\n",
      );
      res.end(
        JSON.stringify({ response: generated.slice(19), done: true }) + "\n",
      );
    });
    t.after(model.close);
    await f.doCommand("repo.create", { name: "edge-api" });
    const message = await f.doCommand("message.post", {
      channel: "engineering",
      body: "Add a readiness file.",
    });
    const issue = await f.doCommand("issue.create", {
      source: message.id,
      title: "Add a readiness file",
      description: "Use the contents ready plus a newline.",
      requiredFiles: ["status.txt"],
    });
    const run = await f.doCommand("run.queue", {
      issue: issue.id,
      repo: "edge-api",
      harness: "Ollama",
    });
    const provider = await f.doCommand("provider.create", {
      name: "Test workstation",
      harness: "Ollama",
    });
    const temp = await mkdtemp(path.join(os.tmpdir(), "bitbay-temp-alias-"));
    const alias = temp + "-alias";
    await symlink(temp, alias, "dir");
    t.after(async () => { await rm(alias, { force: true }); await rm(temp, { recursive: true, force: true }); });
    const child = startProvider({
      env: {
        ...process.env,
        BITBAY_URL: f.origin,
        BITBAY_TOKEN: provider.token,
        OLLAMA_HOST: model.origin,
        TMPDIR: alias,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    t.after(() => child.kill());
    let log = "";
    child.stdout.on("data", (s) => (log += s));
    child.stderr.on("data", (s) => (log += s));
    let job;
    for (let i = 0; i < 170; i++) {
      job = (await readState(f.storage)).state.runs.find(
        (r) => r.id === run.id,
      );
      if (["Review", "Failed", "Completed"].includes(job.status)) break;
      await delay(220);
    }
    assert.equal(job.status, "Review", job.summary || log);
    assert.match(prompt, /Add a readiness file/);
    assert.match(prompt, /FILE README.md/);
    assert.equal(localTurns, 2);
    assert.match(prompt, /omitted these new files: status.txt/);
    assert.deepEqual(job.artifacts.map((a) => a.name).sort(), ["readiness.txt", "test.log"]);
    const diff = await repoView(
      f.storage,
      "edge-api",
      job.branch,
      "status.txt",
      true,
    );
    assert.equal(diff.diff.after, "ready\n");
    assert.equal(diff.diff.before, "");
    assert.equal(diff.changes[0].status, "Added");
    assert.deepEqual(diff.changes.map((c) => c.path).sort(), [
      ".bitbay/config.json", ".gitignore", "status.txt",
    ]);
    const state = (await f.api("/api/state")).value.state;
    assert.equal(state.providers[0].hash, undefined);
    assert.equal(state.runs[0].finishedLease, undefined);
    await f.doCommand("run.merge", { id: run.id });
    assert.equal(
      (await repoView(f.storage, "edge-api", "main", "status.txt")).content,
      "ready\n",
    );
    assert.equal((await readState(f.storage)).state.issues[0].stage, "Done");
  },
);
test("downloadable provider runs four checkouts by default and reuses only the cancelled slot", { timeout: 60000 }, async t => {
  const f = await fixture();
  t.after(f.close);
  const harness = "Ollama", repo = "parallel";
  const provider = await f.doCommand("provider.create", { name: "Shared machine", harness });
  await f.doCommand("repo.create", { name: repo });
  const issue = await f.doCommand("issue.create", { title: "Test independent sessions" });
  const ids = new Map();
  for (const name of ["alpha", "beta", "gamma", "delta", "epsilon"]) {
    const run = await f.doCommand("run.queue", { issue: issue.id, harness, repo, prompt: "Session " + name });
    ids.set(name, run.id);
  }
  // Hold inference open until four checkouts have reached the model. A
  // serial worker cannot pass this barrier by quickly finishing its first job.
  const requests = new Map();
  const model = await server(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const name = JSON.parse(body).prompt.match(/Session (\w+)/)[1];
    requests.set(name, res);
  });
  t.after(model.close);
  const child = startProvider({
    env: { ...process.env, BITBAY_URL: f.origin, BITBAY_TOKEN: provider.token,
      BITBAY_CAPABILITIES: "[]", BITBAY_PROVIDER_CONCURRENCY: "", OLLAMA_HOST: model.origin },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => child.kill());
  let log = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { log += chunk; });
  const waitFor = async predicate => {
    for (let n = 0; n < 200 && child.exitCode === null; n++) {
      const state = (await readState(f.storage)).state;
      if (predicate(state)) return state;
      await delay(80);
    }
    assert.fail(log + JSON.stringify((await readState(f.storage)).state.runs.map(r => [r.status, r.summary])));
  };
  await waitFor(() => requests.size >= 4);
  const [cancelled] = requests.keys();
  const visible = (await f.api("/api/state")).value.state;
  assert.equal(visible.providers[0].concurrency, 4);
  assert.deepEqual(new Set(visible.providers[0].sessions.map(s => s.run)), new Set([...requests.keys()].map(name => ids.get(name))));
  assert.equal(visible.runs.filter(r => r.status === "Queued").length, 1);
  await f.doCommand("run.cancel", { id: ids.get(cancelled) });
  await waitFor(() => requests.size === 5);
  requests.delete(cancelled);
  for (const [name, res] of requests) {
    res.end(JSON.stringify({ done: true, response: JSON.stringify({
      summary: name, files: [{ path: "result.txt", content: name }],
    }) }));
  }
  const state = await waitFor(s => s.runs.every(r => !["Queued", "Running"].includes(r.status)));
  assert.equal(state.runs.find(r => r.id === ids.get(cancelled)).status, "Cancelled");
  for (const name of requests.keys()) {
    const run = state.runs.find(r => r.id === ids.get(name));
    assert.equal(run.status, "Review", run.summary);
    assert.equal(run.summary, name);
    assert.equal((await repoView(f.storage, repo, run.branch, "result.txt")).content, name);
  }
});

test("a linked provider shares capacity across planning and Git leases and keeps old clients serial", async t => {
  const f = await fixture();
  t.after(f.close);
  const harness = "Codex CLI", repo = "shared";
  const p = await f.doCommand("provider.create", { name: "Planner", harness });
  const cred = credentials(p.token, "rdp");
  const claim = async concurrency => (await providerWork(f.storage, cred, "claim", { protocol: 5, concurrency })).job;
  for (const invalid of [0, 257, -1, 1.5, "2", null])
    await assert.rejects(() => claim(invalid), e => e.status === 400);
  assert.equal(await claim(256), null);
  assert.equal((await readState(f.storage)).state.providers[0].concurrency, 256);
  await claim();
  await f.doCommand("repo.create", { name: repo });
  const issue = await f.doCommand("issue.create", { title: "Capacity" });
  const queue = () => f.doCommand("run.queue", { issue: issue.id, harness, repo });
  const first = await queue();
  const run = await claim();
  assert.equal(run.id, first.id);
  await f.doCommand("template.save", { ...starterTemplates[0], harness, providerId: p.id });
  const root = await f.doCommand("message.post", { channel: "engineering", body: "@chief What's in progress?" });
  const second = await queue();
  assert.equal(await claim(), null);
  const planner = await claim(2);
  assert.equal(planner.id, "chief-" + root.id);
  assert.equal(await claim(2), null);
  assert.deepEqual((await f.api("/api/state")).value.state.providers[0].sessions,
    [{ run: run.id }, { run: planner.id }]);
  await assert.rejects(() => providerWork(f.storage, cred, "heartbeat", {
    run: run.id, lease: planner.lease,
  }), e => e.status === 409);
  await providerWork(f.storage, cred, "finish", { run: planner.id, lease: planner.lease, answer: "{}" });
  const next = await claim(2);
  assert.equal(next.id, second.id);
  assert.notEqual(next.agentToken, run.agentToken);
  assert.notEqual(next.branch, run.branch);
  await f.doCommand("provider.revoke", { id: p.id });
  assert.ok((await readState(f.storage)).state.runs.every(r => r.status === "Queued" && !r.lease));
});

test("concurrent claims cannot exceed 256 sessions on one linked provider", async t => {
  const f = await fixture();
  t.after(f.close);
  const harness = "Codex CLI", repo = "max-capacity";
  const p = await f.doCommand("provider.create", { name: "Large provider", harness });
  const cred = credentials(p.token, "rdp");
  await f.doCommand("repo.create", { name: repo });
  const issue = await f.doCommand("issue.create", { title: "Capacity boundary" });
  for (let i = 0; i < 2; i++)
    await f.doCommand("run.queue", { issue: issue.id, harness, repo });
  await transact(f.storage, null, s => {
    for (let i = 0; i < 255; i++)
      s.runs.push({ ...s.runs[0], id: "busy-" + i, status: "Running", provider: p.id, expires: Date.now() + 60000 });
    return true;
  });
  const claim = () => providerWork(f.storage, cred, "claim", { protocol: 5, concurrency: 256 });
  const results = await Promise.all([claim(), claim()]);
  assert.equal(results.filter(r => r.job).length, 1);
  const { state } = await readState(f.storage);
  assert.equal(state.runs.filter(r => r.status === "Running").length, 256);
  assert.equal(state.runs.filter(r => r.status === "Queued").length, 1);
});

test("a stale run lease cannot finish a reassigned attempt or mutate main", async () => {
  const s = tenantStorage(r2Storage(bucket()), crypto.randomUUID()),
    user = { id: "owner", name: "Owner", role: "owner" };
  const act = async (type, b) =>
    (await command(s, user, { type, ...b, requestId: crypto.randomUUID() }))
      .result;
  const i = await act("issue.create", { title: "Lease check" });
  await act("repo.create", { name: "repo" });
  const r = await act("run.queue", {
    issue: i.id,
    repo: "repo",
    harness: "Codex CLI",
  });
  const p = await act("provider.create", {
      name: "Provider",
      harness: "Codex CLI",
    }),
    cred = credentials(p.token, "rdp"),
    first = (await providerWork(s, cred, "claim", {})).job;
  await transact(s, null, (state) => {
    state.runs[0].expires = Date.now() - 1;
    return {};
  });
  const second = (await providerWork(s, cred, "claim", {})).job;
  assert.notEqual(first.branch, second.branch);
  await assert.rejects(
    () =>
      providerWork(s, cred, "finish", {
        run: r.id,
        lease: first.lease,
        summary: "Stale",
      }),
    (e) => e.status === 409,
  );
  await act("provider.revoke", { id: p.id });
  await assert.rejects(
    () => providerWork(s, cred, "claim", {}),
    (e) => e.status === 401,
  );
  assert.equal(
    publicState((await readState(s)).state).runs[0].status,
    "Queued",
  );
});
test("signed Slack and Linear deliveries are scoped, idempotent, and gated by the configured secret", async (t) => {
  const { createHmac } = await import("node:crypto");
  const f = await fixture();
  t.after(f.close);
  const secret = randomToken();
  const slack = await f.doCommand("integration.connect", {
    kind: "slack",
    secret,
    team: "TTEST",
    remoteChannel: "CTEST",
    channel: "engineering",
  });
  const linear = await f.doCommand("integration.connect", {
    kind: "linear",
    secret,
  });
  const deliver = async (kind, id, payload, signing = secret) => {
    const raw = JSON.stringify(payload),
      stamp = String(Math.floor(Date.now() / 1000)),
      mac = createHmac("sha256", signing);
    const headers =
      kind === "slack"
        ? {
            "X-Slack-Request-Timestamp": stamp,
            "X-Slack-Signature":
              "v0=" + mac.update("v0:" + stamp + ":" + raw).digest("hex"),
          }
        : { "Linear-Signature": mac.update(raw).digest("hex") };
    return fetch(f.origin + "/hooks/" + kind + "/" + f.tenant + "/" + id, {
      method: "POST",
      body: raw,
      headers,
    });
  };
  const time = Date.now(),
    message = {
      team_id: "TTEST",
      event_id: "EvExample",
      type: "event_callback",
      event: {
        type: "message",
        channel: "CTEST",
        user: "U123",
        ts: Math.floor(time / 1000) + ".000001",
        text: "Please investigate the build.",
      },
    };
  assert.equal(
    (await deliver("slack", slack.id, message, "wrong")).status,
    401,
  );
  assert.equal(
    (
      await deliver("slack", slack.id, {
        type: "url_verification",
        challenge: "example",
      })
    ).status,
    200,
  );
  await deliver("slack", slack.id, message);
  await deliver("slack", slack.id, message);
  const payload = {
    action: "create",
    type: "Issue",
    webhookTimestamp: Date.now(),
    organizationId: "workspace",
    url: "https://linear.app/vector/issue/TST-5",
    data: {
      id: "source-5",
      identifier: "TST-5",
      title: "Sync status changes",
      priority: 2,
      state: { type: "started" },
    },
  };
  assert.equal((await deliver("linear", linear.id, payload)).status, 200);
  await deliver("linear", linear.id, payload);
  const view = (await f.api("/api/state")).value.state;
  assert.equal(view.messages.length, 1);
  assert.equal(view.issues.length, 1);
  assert.equal(view.issues[0].stage, "In progress");
  assert.equal(view.issues[0].priority, "High");
  assert.equal(view.integrations[0].secret, undefined);
  assert.ok(
    !JSON.stringify((await readState(f.storage)).state).includes(secret),
  );
  await f.doCommand("integration.disconnect", { id: linear.id });
  assert.equal((await deliver("linear", linear.id, payload)).status, 404);
});

test("a channel chief executes a dependent issue and run plan once and records the requesting thread", async (t) => {
  const calls = [];
  const f = await fixture({
    AI: {
      async run(model, input) {
        if (input.response_format?.json_schema.properties.mockups) return mockupResponse();
        const request = JSON.parse(input.messages[1].content);
        calls.push(request);
        return {
          response: {
            reply: "",
            actions: [
              {
                type: "issue.create",
                args: {
                  title: "Improve relay tests",
                  priority: "High",
                  lane: "design",
                  label: "Feature",
                },
              },
              {
                type: "run.queue",
                args: { issue: "$issue", repo: "app", harness: "Codex CLI" },
              },
            ],
          },
        };
      },
    },
  });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "app" });
  await f.doCommand("channel.create", { name: "shipping" });
  const message = {
    type: "message.post",
    requestId: crypto.randomUUID(),
    channel: "shipping",
    body: "@chief Create an issue and dispatch the coding agent.",
  };
  const first = await f.api("/api/command", message),
    again = await f.api("/api/command", message);
  assert.equal(first.status, 200);
  assert.equal(first.value.result.id, again.value.result.id);
  const { state } = await readState(f.storage),
    root = first.value.result.id;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].channel, "shipping");
  assert.equal(state.issues.length, 1);
  assert.equal(state.issues[0].source, root);
  assert.equal(state.runs.length, 3);
  assert.equal(state.runs[0].issue, state.issues[0].id);
  const reply = state.messages.find((m) => m.parent === root && m.chief);
  assert.equal(reply.authorId, "chief:shipping");
  assert.deepEqual(
    reply.actions.map((a) => a.type),
    ["issue.create", "run.queue"],
  );
  const data = (await f.api("/api/state")).value.state;
  assert.notEqual(data.channels[0].chief.id, data.channels[1].chief.id);
});
function projectPlan(label) {
  return {
    reply: "",
    actions: [
      { type: "repo.create", args: { name: "arcade" } },
      {
        type: "issue.create",
        args: {
          title: "Build the demo",
          repo: "$repo",
          lane: "build",
          priority: "High",
          builderTemplate: "engineer",
          label,
        },
      },
    ],
  };
}

test("a linked chief can start delivery even if it suggests an unknown label", async (t) => {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  const harness = "Codex CLI";
  const p = await f.doCommand("provider.create", { name: "Planner", harness });
  const provider = async (action, body) => {
    const result = await f.api("/api/provider/" + action, body, {
      Authorization: "Bearer " + p.token,
    });
    assert.equal(result.status, 200);
    return result.value.job;
  };
  const claim = () => provider("claim", { protocol: 5 });
  await claim();
  await f.doCommand("template.save", { ...starterTemplates[0], harness });
  const root = await f.doCommand("message.post", {
    channel: "engineering", body: "@chief Build a demo",
  });
  const chief = await claim();
  const finish = {
    run: chief.id, lease: chief.lease, answer: JSON.stringify(projectPlan("Prototype")),
  };
  await provider("finish", finish);
  await provider("finish", finish);
  const s = (await f.api("/api/state")).value.state;
  assert.equal(s.chiefSessions[0].status, "Completed", s.chiefSessions[0].summary);
  assert.match(s.chiefSessions[0].summary, /unsupported label omitted/i);
  for (const label of boardLabels) assert.ok(chief.systemInstructions.includes(label));
  assert.equal(s.issues.length, 1);
  assert.equal(s.issues[0].label, "");
  assert.equal(s.issues[0].source, root.id);
  assert.equal(s.issues[0].priority, "High");
  assert.equal(s.runs.length, 3);
  const developer = await claim();
  assert.equal(developer.id, s.issues[0].flow.builder);
  assert.equal(developer.template.id, "engineer");
  assert.equal(developer.repo, "arcade");
  assert.equal(await claim(), null);
  const invalid = await f.api("/api/command", {
    type: "issue.create", title: "Direct input", label: "Prototype", requestId: crypto.randomUUID(),
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.value.error, "Choose a valid label.");
});

test("a hosted chief preserves a recognized label despite capitalization and whitespace", async (t) => {
  const f = await fixture({
    AI: { async run(name, input) { return input.response_format.json_schema.properties.mockups ? mockupResponse() : { response: projectPlan("  feATure ") }; } },
  });
  t.after(f.close);
  await f.doCommand("message.post", { channel: "engineering", body: "@chief Build a demo" });
  const { state } = await readState(f.storage);
  assert.equal(state.issues[0]?.label, "Feature");
  assert.doesNotMatch(state.messages[0].body, /omitted/i);
});

test("only an explicit, matching queue retry resumes a failed repository and issue plan once", async (t) => {
  const batches = [];
  const WORK = { async sendBatch(batch) { batches.push(...batch); } };
  const f = await fixture({ WORK });
  t.after(f.close);
  const msg = await f.doCommand("message.post", {
    channel: "engineering", body: "@chief Build a demo",
  });
  const { body } = batches.shift();
  await f.doCommand("repo.create", { name: "arcade" });
  const { postChiefResult } = await import("../server/chief.js");
  const { result: failed } = await transact(f.storage, null, (s) => {
    const job = s.work.find((w) => w.key === body.key);
    return Object.assign(job, {
      status: "failed", error: "Choose a valid label.", completed: Date.now(),
      plans: [projectPlan("Prototype")], attempt: 1,
      results: [{ type: "repo.create", value: { id: "arcade" } }],
    });
  });
  await postChiefResult(f.storage, failed, failed.error, [], () => {});
  const deliver = async (retryIssue) => {
    let ack = false;
    await worker.queue({
      messages: [{ body: { ...body, retryIssue }, ack() { ack = true; }, retry() {} }],
    }, { GIT: f.git, WORK });
    assert.ok(ack);
  };
  const retry = { repo: "arcade", failedAt: failed.completed };
  await deliver();
  await deliver({ ...retry, failedAt: retry.failedAt - 1 });
  await deliver({ ...retry, repo: "other" });
  assert.equal((await readState(f.storage)).state.issues.length, 0);
  await deliver(retry);
  await deliver(retry);
  const s = (await f.api("/api/state")).value.state;
  assert.equal(s.chiefSessions[0].status, "Completed");
  assert.match(s.chiefSessions[0].summary, /Created issue ENG-001/);
  assert.equal(s.messages.filter((m) => m.parent === msg.id).length, 2);
  assert.equal(s.repos.filter((r) => r.id === "arcade").length, 1);
  assert.equal(s.issues.length, 1);
  assert.equal(s.issues[0].source, msg.id);
  assert.deepEqual(s.runs.map(r => r.role), ["mockup", "mockup"]);
  assert.equal(s.runs[0].repo, "arcade");
});

test("queued chiefs recheck membership before mutating and hide private conversations from tools", async (t) => {
  let work = [];
  const f = await fixture({
    WORK: {
      async sendBatch(msg) {
        work.push(...msg.map((x) => x.body));
      },
    },
  });
  t.after(f.close);
  const operator = { id: "qa", name: "QA engineer", role: "owner" },
    other = { id: "other", name: "Other", role: "operator" };
  const dm = (
    await command(
      f.storage,
      operator,
      { type: "dm.open", person: "qa", requestId: crypto.randomUUID() },
      [operator],
    )
  ).result.id;
  const secret = (
    await command(f.storage, operator, {
      type: "message.post",
      channel: dm,
      body: "private content",
      requestId: crypto.randomUUID(),
    })
  ).result.id;
  const { state } = await readState(f.storage);
  assert.ok(!publicState(state, other).channels.find((c) => c.id === dm));
  assert.ok(!publicState(state, other).messages.find((m) => m.id === secret));
  assert.equal(state.work?.length || 0, 0);
  await assert.rejects(
    () =>
      command(f.storage, other, {
        type: "message.post",
        channel: dm,
        body: "blocked",
        requestId: crypto.randomUUID(),
      }),
    /not found/,
  );
  const msg = await f.doCommand("message.post", {
    channel: "engineering",
    body: "/issue Only authorized work",
  });
  assert.equal(work.length, 1);
  await editAuth({ storage: f.root }, (auth) => {
    auth.memberships[0].role = "viewer";
  });
  const { performWork } = await import("../server/background.js");
  await performWork({}, f.storage, work[0].key, {
    storage: f.root,
    origin: f.origin,
  });
  const after = (await readState(f.storage)).state;
  assert.equal(after.issues.length, 0);
  assert.equal(after.work[0].status, "failed");
  assert.ok(after.messages.find((m) => m.parent === msg.id && m.chief));
});
test("two-way Slack preserves thread timestamps, attribution, edits, pins, reactions, and webhook idempotence", async (t) => {
  const calls = [];
  const f = await fixture({
    slackFetch: async (url, options) => {
      if (new URL(url).hostname === "files.slack.com") {
        calls.push({
          method: "uploadBytes",
          bytes: Buffer.from(options.body).toString(),
        });
        assert.equal(options.headers.Authorization, undefined);
        return new Response("OK");
      }
      const method = new URL(url).pathname.split("/").at(-1),
        params = options.body
          ? JSON.parse(options.body)
          : Object.fromEntries(new URL(url).searchParams);
      assert.equal(options.headers.Authorization, "Bearer xoxb-fixture");
      calls.push({ method, params });
      const result =
        method === "auth.test"
          ? { user_id: "UAPP", team_id: "TEAM1", bot_id: "BAPP" }
          : method === "users.info"
            ? {
                user: {
                  id: params.user,
                  team_id: "TEAM1",
                  real_name: "QA engineer",
                  profile: {
                    email: "qa@example.test",
                    display_name: "QA engineer",
                  },
                },
              }
            : method === "files.getUploadURLExternal"
              ? {
                  upload_url: "https://files.slack.com/upload/v1/fixture",
                  file_id: "FUPLOAD01",
                }
              : method === "files.info"
                ? {
                    file: {
                      shares: {
                        public: { C001: [{ ts: "1800000099.000001" }] },
                      },
                    },
                  }
                : method === "users.conversations"
                  ? {
                      channels: [
                        { id: "C001", name: "engineering" },
                        {
                          id: "C002",
                          name: "releases",
                          topic: { value: "Release train" },
                        },
                      ],
                    }
                  : method === "chat.postMessage"
                    ? {
                        ts:
                          "1800000000." + String(calls.length).padStart(6, "0"),
                      }
                    : {};
      return Response.json({ ok: true, ...result });
    },
  });
  t.after(f.close);
  const secret = "a signing secret for the fixture",
    id = crypto.randomUUID(),
    path = "/hooks/slack/" + f.tenant + "/" + id;
  await f.doCommand("integration.connect", {
    kind: "slack",
    integrationId: id,
    team: "TEAM1",
    remoteChannel: "C001",
    channel: "engineering",
    secret,
    botToken: "xoxb-fixture",
    autoJoin: true,
  });
  async function deliver(event, event_id = crypto.randomUUID()) {
    const payload = {
        type: "event_callback",
        team_id: "TEAM1",
        event_id,
        event,
      },
      stamp = Math.floor(Date.now() / 1000),
      raw = JSON.stringify(payload),
      signature =
        "v0=" +
        createHmac("sha256", secret)
          .update("v0:" + stamp + ":" + raw)
          .digest("hex");
    const r = await f.api(path, payload, {
      "X-Slack-Request-Timestamp": stamp,
      "X-Slack-Signature": signature,
    });
    assert.equal(r.status, 200, r.value.error);
  }
  const root = await f.doCommand("message.post", {
    channel: "engineering",
    body: "Handoff from Relaydeck",
  });
  let post = calls.find((c) => c.method === "chat.postMessage");
  assert.equal(post.params.channel, "C001");
  assert.match(post.params.text, /QA engineer/);
  let state = (await readState(f.storage)).state;
  const parentTs = state.messages.find((m) => m.id === root.id).slack.ts;
  await deliver({
    type: "message",
    channel: "C001",
    ts: parentTs,
    user: "UAPP",
    bot_id: "BAPP",
    text: post.params.text,
    metadata: post.params.metadata,
  });
  const inbound = {
    type: "message",
    channel: "C001",
    ts: "1800000001.002000",
    thread_ts: parentTs,
    user: "UUSER",
    text: "<@UAPP> /issue Trace channel handoff",
  };
  await deliver(inbound, "event-dupe");
  await deliver(inbound, "event-dupe");
  state = (await readState(f.storage)).state;
  assert.equal(
    state.issues.length,
    1,
    JSON.stringify(
      state.work.map((j) => ({
        op: j.op,
        kind: j.kind,
        status: j.status,
        error: j.error,
      })),
    ),
  );
  assert.equal(state.issues[0].title, "Trace channel handoff");
  assert.equal(state.messages.length, 3);
  const reply = state.messages.find((m) => m.source);
  assert.equal(reply.author, "QA engineer");
  assert.equal(reply.parent, root.id);
  post = calls.filter((c) => c.method === "chat.postMessage").at(-1);
  assert.equal(post.params.thread_ts, parentTs);
  assert.equal(post.params.channel, "C001");
  await f.doCommand("message.edit", { id: root.id, body: "Edited handoff" });
  await f.doCommand("message.pin", { id: root.id, on: true });
  await f.doCommand("message.react", {
    id: root.id,
    on: true,
    emoji: "rocket",
  });
  assert.equal(
    calls.find((x) => x.method === "chat.update").params.ts,
    parentTs,
  );
  assert.equal(
    calls.find((x) => x.method === "pins.add").params.timestamp,
    parentTs,
  );
  assert.equal(
    calls.find((x) => x.method === "reactions.add").params.name,
    "rocket",
  );
  await deliver({
    type: "reaction_added",
    item: { type: "message", channel: "C001", ts: parentTs },
    user: "UUSER",
    reaction: "eyes",
  });
  await deliver({
    type: "message",
    subtype: "message_changed",
    channel: "C001",
    event_ts: "1800000003.001100",
    message: {
      text: "Edited from Slack",
      ts: inbound.ts,
      user: "UUSER",
      thread_ts: parentTs,
    },
  });
  await deliver({
    type: "message",
    subtype: "message_deleted",
    channel: "C001",
    deleted_ts: inbound.ts,
    event_ts: "1800000004.001100",
  });
  await f.doCommand("message.delete", { id: root.id });
  assert.equal(
    calls.find((x) => x.method === "chat.delete").params.ts,
    parentTs,
  );
  state = (await readState(f.storage)).state;
  assert.equal(state.messages.find((m) => m.id === reply.id).deleted, true);
  const file = await f.api(
    "/api/files?channel=engineering",
    { content: "file body" },
    { "X-Filename": "notes.txt" },
  );
  assert.equal(file.status, 201);
  const shared = await f.doCommand("message.post", {
    channel: "engineering",
    files: [file.value.id],
    body: "Release notes",
  });
  assert.match(
    calls.find((c) => c.method === "uploadBytes").bytes,
    /file body/,
  );
  const complete = calls.find(
    (c) => c.method === "files.completeUploadExternal",
  );
  assert.equal(complete.params.channel_id, "C001");
  assert.deepEqual(complete.params.files, [
    { id: "FUPLOAD01", title: "notes.txt" },
  ]);
  assert.equal(
    (await readState(f.storage)).state.messages.find((m) => m.id === shared.id)
      .slack.ts,
    "1800000099.000001",
  );
  const visible = (await f.api("/api/state")).value.state;
  assert.equal(
    visible.channels.find((c) => c.name === "releases").chief.id,
    "chief:slack-c002",
  );
  assert.equal(visible.integrations[0].twoWay, true);
  assert.equal(visible.integrations[0].bot, undefined);
  assert.equal(visible.integrations[0].historyAuth, undefined);
});

test("workflow changes preserve legacy cards, explicit steps and completed issues", async () => {
  const { defaultLanes, laneFor } = await import("../public/workflow.js");
  const storage = tenantStorage(r2Storage(bucket()), crypto.randomUUID()),
    admin = { id: "test", role: "owner", name: "Owner" };
  const rows = [
    { id: "ENG-001", title: "Legacy card", stage: "In progress" },
    {
      id: "ENG-002",
      title: "Design card",
      stage: "In progress",
      lane: "design",
    },
    { id: "ENG-003", title: "Completed card", stage: "Done", lane: "design" },
  ];
  await transact(storage, null, (s) => {
    s.issues.push(...rows);
    return {};
  });
  const lanes = defaultLanes.map((l) =>
    l.id === "design" ? { ...l, name: "Design check", stage: "In review" } : l,
  );
  await command(storage, admin, {
    type: "board.workflow",
    requestId: crypto.randomUUID(),
    lanes,
  });
  const { state } = await readState(storage);
  assert.deepEqual(
    state.issues.map((i) => [laneFor(i, state.lanes).id, i.stage]),
    [
      ["build", "In progress"],
      ["design", "In review"],
      ["design", "Done"],
    ],
  );
});

test("chief-issued credentials can only be opened by their human requester", async (t) => {
  const f = await fixture({
    AI: {
      async run() {
        return {
          response: {
            actions: [{ type: "repo.key", args: { repo: "app" } }],
            reply: "",
          },
        };
      },
    },
  });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "app" });
  const trigger = await f.doCommand("message.post", {
    channel: "engineering",
    body: "@chief Generate a Git credential for app.",
  });
  const view = (await f.api("/api/state")).value.state,
    reply = view.messages.find((m) => m.parent === trigger.id);
  assert.equal(reply.privateFor, "qa");
  assert.equal(reply.actions[0].private, true);
  assert.ok(!JSON.stringify(view).includes("rdg."));
  const receipt = await f.api("/api/chief/private/" + reply.jobKey);
  assert.equal(receipt.status, 200);
  assert.match(receipt.value.results[0].value, /^rdg\./);
  const { privateReceipt } = await import("../server/chief.js");
  await assert.rejects(
    () =>
      privateReceipt(
        { storage: f.root, emailSecret: "x".repeat(64) },
        f.storage,
        { id: "another-member" },
        reply.jobKey,
      ),
    /private to the requester/,
  );
});

test("a direct-message attachment cannot be posted to a public channel or fetched by a third party", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const dm = await f.doCommand("dm.open", { person: "qa" }),
    file = await f.api(
      "/api/files?channel=" + dm.id,
      { content: "private" },
      { "X-Filename": "notes.txt" },
    );
  assert.equal(file.status, 201);
  const wrong = await f.api("/api/command", {
    type: "message.post",
    requestId: crypto.randomUUID(),
    channel: "engineering",
    body: "",
    files: [file.value.id],
  });
  assert.equal(wrong.status, 403);
  await f.doCommand("message.post", {
    channel: dm.id,
    files: [file.value.id],
    body: "",
  });
  const { downloadFile } = await import("../server/files.js");
  await assert.rejects(
    () =>
      downloadFile(f.storage, { id: "outsider", role: "owner" }, file.value.id),
    /Channel not found/,
  );
  const data = await downloadFile(
    f.storage,
    { id: "qa", role: "owner" },
    file.value.id,
  );
  assert.match(await data.text(), /private/);
});

function mockupResponse(title = "Ready state") {
  return { response: {
    summary: "Show the result of the readiness check.",
    mockups: [{ title, layout: "flow", elements: [
      { kind: "card", label: "Check", detail: "Read the readiness marker" },
      { kind: "code", label: "Response", detail: "ready" },
    ] }],
  } };
}

function deliveryModel() {
  let generation = 0;
  return {
    async run(model, input) {
      const schema = input.response_format?.json_schema.properties;
      if (schema?.mockups) return mockupResponse();
      if (schema?.files)
        return {
          response: {
            summary: "Wrote the requested readiness marker.",
            files: [
              { path: "ready.txt", content: "ready " + ++generation + "\n" },
            ],
          },
        };
      if (schema?.verdict)
        return {
          response: {
            summary: "Inspected the proposed marker and its requirement.",
            verdict: "pass",
            findings: [],
          },
        };
      throw Error("Unexpected model call");
    },
  };
}

test("the board drives every handoff, retains mockups across revisions and gates on every reviewer", async t => {
  const jobs = [], inputs = [], model = deliveryModel();
  const env = {
    WORK: { async sendBatch(batch) { jobs.push(...batch.map(j => j.body.key)); } },
    AI: { async run(name, input) {
      const data = JSON.parse(input.messages[1].content);
      inputs.push(data);
      if (input.response_format.json_schema.properties.mockups)
        return mockupResponse(data.step + " <script>alert(1)</script>");
      return model.run(name, input);
    } },
  };
  const { performWork } = await import("../server/background.js");
  const f = await fixture(env);
  t.after(f.close);
  const read = async () => (await readState(f.storage)).state;
  const run = key => performWork(env, f.storage, key, { storage: f.root, origin: f.origin });
  async function advance(role) {
    const state = await read();
    const session = state.runs.find(r => r.role === role && r.status === "Queued");
    const job = state.work.find(j => j.run === session?.id && j.status === "queued");
    assert.ok(job, "Missing job for " + role);
    await run(job.key);
    return job.key;
  }
  await f.doCommand("repo.create", { name: "console" });
  const step = (id, name, task, ...templates) => ({
    id, name, task, templates, color: "blue",
    stage: task === "review" ? "In review" : task === "intake" ? "Backlog" : "In progress",
  });
  const lanes = [
    step("triage", "Inbox", "intake"),
    step("ideas", "Concepts", "design", "design", "prototyper"),
    step("prototype", "Prototype", "design", "design"),
    step("code", "Implementation", "build", "developer"),
    step("risk", "Risk assessment", "review", "security"),
    step("verify", "Checks", "review", "qa", "design-review", "design"),
  ];
  await f.doCommand("board.workflow", { lanes: lanes.map(l =>
    l.id === "code" ? { ...l, templates: ["engineer"] } : l) });
  const { id } = await f.doCommand("issue.create", {
    lane: "code", title: "Check the status", repo: "console", automate: true,
    description: "Keep this requirement", prompt: "Custom assignment",
  });
  const initial = await read();
  assert.equal(initial.issues[0].lane, "ideas");
  assert.equal(initial.issues[0].flow.builder, undefined);
  assert.equal(jobs.length, 2);
  assert.deepEqual(initial.runs.map(r => r.template.id).sort(), ["design", "prototyper"]);
  assert.equal((await f.api("/api/command", {
    type: "issue.update", id, lane: "code", requestId: crypto.randomUUID(),
  })).status, 409);
  await f.doCommand("delivery.start", { id });
  const done = await advance("mockup");
  const partial = await read();
  assert.equal(partial.issues[0].lane, "ideas");
  // Editing a future assignment preserves the active step and takes effect at handoff.
  await f.doCommand("board.workflow", { lanes });
  assert.ok(partial.runs.every(r => r.role === "mockup"));
  const file = partial.runs.find(r => r.status === "Completed").artifacts[0];
  const preview = await f.request("/api/artifacts/" + file.id + "?preview=1");
  assert.equal(preview.headers.get("content-type"), "text/html");
  assert.match(preview.headers.get("content-security-policy"), /sandbox/);
  const html = await preview.text();
  assert.match(html, /Concepts &lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  await Promise.all([run(done), advance("mockup")]);
  assert.equal((await read()).issues[0].lane, "prototype");
  await advance("mockup");
  const built = await read();
  assert.equal(built.issues[0].lane, "code");
  assert.equal(built.runs[0].template.id, "developer");
  assert.equal(inputs.at(-1).earlierDesigns.length, 2);
  await advance("developer");
  assert.equal(inputs.at(-1).requirements, "Keep this requirement");
  assert.match(inputs.at(-1).assignment, /Custom assignment/);
  assert.ok(inputs.at(-1).issueDetails.artifacts.some(a => a.id === file.id));
  assert.equal(inputs.at(-1).designs.length, 3);
  assert.ok(inputs.at(-1).designs.some(d => d.files[0].id === file.id));
  let state = await read();
  assert.equal(state.issues[0].lane, "risk");
  assert.deepEqual(Object.keys(state.issues[0].flow.reviews), ["security"]);
  await advance("security");
  assert.equal((await read()).issues[0].lane, "verify");
  await advance("qa");
  await advance("design");
  assert.equal((await read()).issues[0].flow.phase, "reviewing");
  await advance("review-design");
  state = await read();
  const flow = state.issues[0].flow;
  assert.equal(flow.phase, "approval");
  assert.equal(Object.keys(flow.reviews).length, 4);
  assert.ok(inputs.slice(-4).every(x => x.head === flow.candidate.head && x.designs.length === 3));
  await f.doCommand("issue.update", { id, lane: "code" });
  state = await read();
  assert.equal(state.issues[0].flow.cycle, 2);
  assert.deepEqual(state.issues[0].flow.designs, flow.designs);
  assert.equal(state.runs[0].start, flow.candidate.head);
  await f.doCommand("issue.update", { id, lane: "ideas" });
  state = await read();
  assert.equal(state.issues[0].flow.cycle, 3);
  assert.equal(state.runs.find(r => r.cycle === 2).status, "Cancelled");
  assert.equal(state.issues[0].flow.designs.length, 2);
  assert.equal(await (await artifactResponse(f.storage, file.id)).text(), html);
});

test("asking QA to review again keeps the existing report and retires its approval", async t => {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "reviews" });
  const { id } = await f.doCommand("issue.create", { title: "Add a readiness marker", automate: true });
  const before = (await readState(f.storage)).state;
  const flow = before.issues[0].flow;
  assert.equal(flow.phase, "approval");
  const report = before.runs.find(r => r.id === flow.reviews.qa);
  await f.doCommand("message.post", {
    channel: flow.channel, parent: flow.thread, body: "@qa Check the readiness marker again.",
  });
  const after = (await readState(f.storage)).state;
  const current = after.issues[0].flow;
  assert.equal(current.phase, "approval");
  assert.notEqual(current.reviews.qa, report.id);
  assert.equal(current.reviews.security, flow.reviews.security);
  assert.notEqual(current.reviewToken, flow.reviewToken);
  assert.deepEqual(after.runs.find(r => r.id === report.id), report);
  const next = after.runs.find(r => r.id === current.reviews.qa);
  assert.equal(next.head, report.head);
  assert.match(next.steers.at(-1).text, /readiness marker again/);
  assert.equal((await f.api("/api/command", {
    type: "delivery.approve", id, cycle: flow.cycle, head: report.head,
    reviewToken: flow.reviewToken, requestId: crypto.randomUUID(),
  })).status, 409);
});

test("a missing mockup blocks the issue and a revision retries design without losing the failure", async t => {
  const model = deliveryModel();
  let fail = true;
  const f = await fixture({ AI: { async run(name, input) {
    if (fail && input.response_format.json_schema.properties.mockups) {
      fail = false;
      return { response: { summary: "No designs", mockups: [] } };
    }
    return model.run(name, input);
  } } });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "demo" });
  const { id } = await f.doCommand("issue.create", { title: "Show status", automate: true });
  const first = (await readState(f.storage)).state;
  assert.equal(first.issues[0].lane, "design");
  assert.equal(first.issues[0].flow.phase, "blocked");
  assert.ok(first.runs.every(r => r.role === "mockup"));
  await f.doCommand("delivery.revise", { id, cycle: 1, text: "Show the success state" });
  const after = (await readState(f.storage)).state;
  assert.equal(after.issues[0].flow.phase, "approval");
  assert.equal(after.runs.filter(r => r.role === "developer").length, 1);
  assert.equal(after.runs.filter(r => r.status === "Failed").length, 1);
  assert.ok(after.runs.filter(r => r.cycle === 2 && r.role === "mockup").every(r => r.artifacts.length));
});

test("a pinned design agent uses a credential-free local turn and hands the exact mockup to the linked builder", async t => {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "app" });
  const provider = await f.doCommand("provider.create", { name: "Studio", harness: "Claude Code" });
  const cred = credentials(provider.token, "rdp");
  const claim = async () => (await providerWork(f.storage, cred, "claim", { protocol: 5 })).job;
  await claim();
  const { agentTemplates, lanes } = (await f.api("/api/state")).value.state;
  await f.doCommand("template.save", {
    ...agentTemplates.find(t => t.id === "design"), providerId: provider.id,
  });
  await f.doCommand("board.workflow", {
    lanes: lanes.map(l => l.id === "design" ? { ...l, templates: ["design"] } : l),
  });
  await f.doCommand("issue.create", { title: "Provide system status", automate: true });
  const session = await claim();
  assert.equal(session.template.id, "design");
  assert.equal(session.gitToken, undefined);
  assert.equal(session.agentToken, undefined);
  assert.match(session.systemInstructions, /mockups/);
  const finish = await f.api("/api/provider/finish", {
    run: session.id, lease: session.lease, answer: JSON.stringify(mockupResponse("Workspace health").response),
  }, { Authorization: "Bearer " + provider.token });
  assert.equal(finish.status, 200);
  const build = await claim();
  assert.equal(build.template.id, "engineer");
  assert.match(build.prompt, /Workspace health/);
  assert.match(build.prompt, /bitbay artifacts download [a-f0-9-]+ --output .*?html --json --no-input/);
  assert.match(build.prompt, /mockups\/design-1.html/);
  assert.equal((await readState(f.storage)).state.issues[0].lane, "build");
});

test("a channel ticket builds, receives independent reviews, invalidates stale approval and publishes the reviewed release", async (t) => {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  const state = async () => (await readState(f.storage)).state;
  await f.doCommand("repo.create", { name: "delivery" });
  const source = await f.doCommand("message.post", {
    channel: "engineering",
    body: "/issue Add a readiness marker",
  });
  const first = await state(),
    issue = first.issues[0],
    flow = issue.flow;
  assert.equal(
    flow.phase,
    "approval",
    JSON.stringify(first.work.map((j) => [j.kind, j.status, j.error])),
  );
  assert.equal(flow.thread, source.id);
  assert.deepEqual(Object.keys(flow.reviews).sort(), [
    "design",
    "qa",
    "security",
  ]);
  for (const id of Object.values(flow.reviews)) {
    const r = first.runs.find((x) => x.id === id);
    assert.equal(r.verdict, "pass");
    assert.equal(r.head, flow.candidate.head);
    assert.equal(r.artifacts.length, 1);
  }
  assert.notEqual(first.repos[0].refs.main, flow.candidate.head);
  await f.doCommand("message.post", {
    channel: "engineering",
    parent: source.id,
    body: "Request revisions: change the readiness marker.",
  });
  let s = await state(),
    current = s.issues[0].flow;
  assert.equal(current.cycle, 2);
  assert.equal(current.phase, "approval");
  assert.notEqual(current.reviewToken, flow.reviewToken);
  await f.doCommand("message.react", {
    id: flow.approvalMessage,
    emoji: "lgtm",
    on: true,
  });
  s = await state();
  assert.equal(s.issues[0].flow.phase, "approval");
  assert.equal(s.releases?.length || 0, 0);
  await f.doCommand("message.react", {
    id: current.approvalMessage,
    emoji: "lgtm",
    on: true,
  });
  s = await state();
  assert.equal(
    s.issues[0].flow.phase,
    "monitoring",
    JSON.stringify(s.work.map((j) => [j.kind, j.status, j.error])),
  );
  assert.equal(s.releases.length, 1);
  assert.equal(s.repos[0].refs.main, current.candidate.head);
  const history = await f.api(
    "/api/repository?id=delivery&branch=main&compare=1&session=" +
      flow.reviews.qa,
  );
  assert.equal(history.status, 200);
  assert.equal(history.value.diff.after, "ready 1\n");
  const { releaseDownload, artifactResponse } =
    await import("../server/evidence.js");
  const zip = Buffer.from(
    await (await releaseDownload(f.storage, s.releases[0].id)).arrayBuffer(),
  );
  assert.equal(zip.readUInt32LE(), 0x04034b50);
  assert.ok(zip.includes(Buffer.from("source/ready.txt")));
  assert.ok(zip.includes(Buffer.from("artifacts/build-notes.md")));
  assert.ok(zip.includes(Buffer.from("ready 2\n")));
  const evidence = s.runs.find((x) => x.id === current.reviews.qa).artifacts[0];
  assert.match(
    await (await artifactResponse(f.storage, evidence.id)).text(),
    /Inspected/,
  );
  assert.equal((await state()).releases[0].downloads, 1);
  const { performWork } = await import("../server/background.js");
  for (let n = 0; n < 2; n++) {
    const { result: key } = await transact(f.storage, null, (s) => {
      const j = s.work.find(
        (w) => w.kind === "session" && w.status === "queued" && w.notBefore,
      );
      j.notBefore = 0;
      return j.key;
    });
    await performWork({}, f.storage, key, {
      storage: f.root,
      origin: f.origin,
    });
  }
  s = await state();
  assert.equal(s.issues[0].flow.phase, "shipped");
  const monitor = s.runs.find((x) => x.id === s.issues[0].flow.monitor);
  assert.equal(monitor.samples.length, 3);
  assert.equal(monitor.samples.at(-1).downloads, 1);
  assert.ok(monitor.samples.every((m) => m.available && m.integrity));
});

test("retrying an interrupted revision keeps its previous candidate tree", async (t) => {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "app" });
  const message = await f.doCommand("message.post", {
    channel: "engineering",
    body: "/issue Add a readiness marker",
  });
  const prior = (await readState(f.storage)).state.issues[0].flow.candidate;
  const p = await f.doCommand("provider.create", {
      name: "Local developer",
      harness: "Ollama",
    }),
    cred = credentials(p.token, "rdp");
  await providerWork(f.storage, cred, "claim", { protocol: 2 });
  const revise = () =>
    f.doCommand("message.post", {
      channel: "engineering",
      parent: message.id,
      body: "Request revision: polish the existing marker.",
    });
  await revise();
  const { job } = await providerWork(f.storage, cred, "claim", { protocol: 2 });
  assert.equal(job.start, prior.head);
  await f.api(
    "/api/provider/finish",
    {
      run: job.id,
      lease: job.lease,
      failed: true,
      summary: "Generation interrupted.",
    },
    { Authorization: "Bearer " + p.token },
  );
  await revise();
  const retry = (await providerWork(f.storage, cred, "claim", { protocol: 2 }))
    .job;
  assert.equal(retry.start, prior.head);
  assert.notEqual(retry.start, retry.base);
});

async function providerBuild(t) {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "app" });
  const p = await f.doCommand("provider.create", { name: "Builder", harness: "Codex CLI" });
  await f.doCommand("issue.create", {
    title: "Add an asset", automate: true, repo: "app", builderTemplate: "engineer",
  });
  const cred = credentials(p.token, "rdp");
  const claim = async () => (await providerWork(f.storage, cred, "claim", { protocol: 5 })).job;
  return { f, p, cred, claim, job: await claim() };
}

test("only an authorized, flush-only receive-pack probe is a no-op", async (t) => {
  const { f, p, job } = await providerBuild(t);
  const push = (token, body) => fetch(f.origin + "/git/" + f.tenant + "/app.git/git-receive-pack", {
    method: "POST",
    headers: {
      Authorization: "Basic " + Buffer.from("bitbay:" + token).toString("base64"),
      "Content-Type": "application/x-git-receive-pack-request",
    },
    body,
  });
  const before = await readState(f.storage);
  assert.equal((await push(p.token, "0000")).status, 403);
  for (const bad of ["", "000", "00000000", "0000PACK"])
    assert.equal((await push(job.gitToken, bad)).status, 400);
  const probe = await push(job.gitToken, "0000");
  assert.equal(probe.status, 200);
  assert.equal(probe.headers.get("Content-Type"), "application/x-git-receive-pack-result");
  assert.equal(await probe.text(), "");
  assert.equal((await readState(f.storage)).etag, before.etag);
  await f.doCommand("run.cancel", { id: job.id });
  assert.equal((await push(job.gitToken, "0000")).status, 401);
});

test("a provider can stream a Git push larger than its HTTP buffer to its review branch", async (t) => {
  const { f, job } = await providerBuild(t);
  const dir = await mkdtemp(path.join(os.tmpdir(), "bitbay-push-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const url = f.origin + "/git/" + f.tenant + "/app.git";
  const auth = "Basic " + Buffer.from("bitbay:" + job.gitToken).toString("base64");
  const git = async (...args) => (await promisify(execFile)("git", args, {
    cwd: dir,
    env: {
      ...process.env,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.extraHeader",
      GIT_CONFIG_VALUE_0: "Authorization: " + auth,
      GIT_TERMINAL_PROMPT: "0",
    },
  })).stdout.trim();
  await git("clone", url, ".");
  const bytes = randomBytes(160 * 1024);
  await writeFile(path.join(dir, "asset.bin"), bytes);
  await git("add", "asset.bin");
  await git("-c", "user.name=Builder", "-c", "user.email=builder@example.test", "commit", "-m", "Add asset");
  const head = await git("rev-parse", "HEAD");
  await git("-c", "http.postBuffer=65520", "push", url, "HEAD:refs/heads/" + job.branch);
  const { state } = await readState(f.storage);
  const repo = state.repos.find((r) => r.id === "app");
  assert.deepEqual(repo.refs, { main: job.base, [job.branch]: head });
  const db = new GitStore(f.storage, "app");
  const file = await db.entryAt(head, "asset.bin");
  assert.deepEqual((await db.object(file.oid)).body, bytes);
});

test("a private push retry keeps the failed build's evidence and starts exactly one revision", async (t) => {
  const { f, job, p, cred, claim } = await providerBuild(t);
  const upload = await fetch(f.origin + "/api/provider/artifact?run=" + job.id + "&name=demo.html", {
    method: "POST", body: "saved output",
    headers: { Authorization: "Bearer " + p.token, "X-Run-Lease": job.lease },
  });
  assert.equal(upload.status, 201);
  const { id } = await upload.json();
  await providerWork(f.storage, cred, "finish", {
    run: job.id, lease: job.lease, failed: true,
    summary: "git exited with 1. error: RPC failed; HTTP 400 curl 56 The requested URL returned error: 400",
  });
  const before = await readState(f.storage);
  const failed = before.state.runs[0];
  const retry = { failedAt: failed.completed, base: job.base };
  const deliver = async (retryPush) => {
    let ack = false;
    const body = { tenant: f.tenant, key: job.id, retryPush };
    await worker.queue({
      messages: [{ body, ack() { ack = true; }, retry() {} }],
    }, { GIT: f.git });
    assert.ok(ack);
  };
  await deliver();
  await deliver({ ...retry, failedAt: retry.failedAt - 1 });
  await deliver({ ...retry, base: "0".repeat(40) });
  assert.equal((await readState(f.storage)).etag, before.etag);
  await Promise.all([deliver(retry), deliver(retry)]);
  const next = await claim();
  assert.equal(next.issue, job.issue);
  assert.equal(next.cycle, job.cycle + 1);
  assert.equal(next.start, job.base);
  assert.deepEqual(next.template, job.template);
  assert.ok(next.prompt.includes(job.id));
  await deliver(retry);
  const { state } = await readState(f.storage);
  assert.equal(state.runs.length, 4);
  assert.deepEqual(state.runs[1], failed);
  assert.equal(state.runs[0].targetProvider, failed.provider);
  assert.equal(state.issues[0].flow.builder, next.id);
  assert.equal(state.issues[0].flow.phase, "building");
  assert.equal(state.issues[0].flow.candidate, null);
  const restored = await fetch(f.origin + "/api/cli/artifact?id=" + id, {
    headers: { Authorization: "Bearer " + next.agentToken },
  });
  assert.equal(await restored.text(), "saved output");
});

test("a linked build accepts live steering, denies expired uploads and retains binary evidence", async (t) => {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "work" });
  const p = await f.doCommand("provider.create", {
    name: "Local builder",
    harness: "Ollama",
  });
  const cred = credentials(p.token, "rdp");
  await providerWork(f.storage, cred, "claim", { protocol: 2 });
  const i = await f.doCommand("issue.create", {
    title: "Produce a binary",
    automate: true,
    repo: "work",
  });
  const flow = (await readState(f.storage)).state.issues[0].flow;
  assert.ok(flow);
  let job = (await providerWork(f.storage, cred, "claim", { protocol: 2 })).job;
  assert.equal(job.role, "developer");
  await f.doCommand("session.pause", { id: job.id });
  await f.doCommand("session.steer", {
    id: job.id,
    text: "Include original bytes.",
  });
  await f.doCommand("session.resume", { id: job.id });
  const old = job;
  job = (await providerWork(f.storage, cred, "claim", { protocol: 2 })).job;
  assert.notEqual(job.lease, old.lease);
  const endpoint =
      f.origin + "/api/provider/artifact?run=" + job.id + "&name=build.bin",
    bytes = Buffer.from([0, 1, 253, 254, 255]);
  const push = (lease) =>
    fetch(endpoint, {
      method: "POST",
      headers: { Authorization: "Bearer " + p.token, "X-Run-Lease": lease },
      body: bytes,
    });
  assert.equal((await push(old.lease)).status, 409);
  const sent = await push(job.lease);
  assert.equal(sent.status, 201, await sent.clone().text());
  const before = await providerWork(f.storage, cred, "finish", {
    run: job.id,
    lease: job.lease,
  });
  assert.equal(before.status, "Running");
  assert.equal(before.instructions[0].text, "Include original bytes.");
  const ids = before.instructions.map((s) => s.id);
  await providerWork(f.storage, cred, "heartbeat", {
    run: job.id,
    lease: job.lease,
    applied: ids,
  });
  await f.api(
    "/api/provider/finish",
    {
      run: job.id,
      lease: job.lease,
      applied: ids,
      summary: "Generated original binary.",
      check: {
        head: job.start,
        passed: true,
        summary: "Read back the generated binary.",
      },
    },
    { Authorization: "Bearer " + p.token },
  );
  const s = (await readState(f.storage)).state,
    r = s.runs.find((r) => r.id === job.id);
  assert.ok(r.steers[0].applied);
  assert.equal(r.check.passed, true);
  assert.equal(s.issues[0].flow.phase, "approval");
  const { artifactResponse } = await import("../server/evidence.js");
  assert.deepEqual(
    Buffer.from(
      await (
        await artifactResponse(f.storage, r.artifacts[0].id)
      ).arrayBuffer(),
    ),
    bytes,
  );
  await assert.rejects(
    () =>
      artifactResponse(
        tenantStorage(f.root, crypto.randomUUID()),
        r.artifacts[0].id,
      ),
    /not found/,
  );
});

// Run Bitbay's Code Mode program against a fake Cloudflare API, including
// the asset upload and the separate workers.dev routing request.
function cloudflareFixture() {
  const accountId = "a".repeat(32);
  const secret = "test-cloudflare-token-123456789";
  const root = "/accounts/" + accountId + "/workers";
  const calls = [], uploads = new Map(), probes = [], databases = [], buckets = [];
  const remote = {
    credentials: { kind: "cloudflare", accountId, secret },
    calls, uploads, probes, databases, buckets,
    async cloudflareFetch(url, options) {
      if (options.method === "HEAD") {
        probes.push({ url, options });
        return new Response(null, { status: 200 });
      }
      assert.equal(url, "https://mcp.cloudflare.com/mcp");
      assert.equal(options.headers.Authorization, "Bearer " + secret);
      assert.equal(options.redirect, "manual");
      const rpc = JSON.parse(options.body);
      assert.equal(rpc.method, "tools/call");
      assert.equal(rpc.params.name, "execute");
      assert.equal(rpc.params.arguments.account_id, accountId);
      assert.ok(!rpc.params.arguments.code.includes(secret));
      if (remote.redirect) return Response.redirect("https://other.example/", 307);
      if (remote.denied) return new Response(secret, { status: 401 });
      const cloudflare = {
        async request({ method, path, body, headers, query }) {
          calls.push(method + " " + path);
          if (path === root + "/subdomain") return { result: { subdomain: "example" } };
          if (path.endsWith("/settings")) {
            if (remote.settings) return { result: remote.settings };
            throw Error("HTTP 404 error code 10007");
          }
          if (path === "/accounts/" + accountId + "/d1/database") {
            if (method === "GET") return { result: databases.filter(d => d.name.includes(query.name)) };
            assert.equal(method, "POST");
            const db = { name: body.name, uuid: crypto.randomUUID() };
            databases.push(db);
            if (remote.lostCreate) {
              remote.lostCreate = false;
              throw Error("lost creation response");
            }
            return { result: db };
          }
          if (path === "/accounts/" + accountId + "/r2/buckets") {
            if (method === "GET")
              return { result: { buckets: buckets.filter(b => b.name.includes(query.name_contains)) } };
            assert.equal(method, "POST");
            buckets.push({ name: body.name });
            return { result: body };
          }
          if (path.endsWith("/assets-upload-session")) {
            remote.manifest = body.manifest;
            const hashes = new Set(Object.values(body.manifest).map((entry) => entry.hash));
            return { result: { jwt: "upload-only", buckets: [...hashes].map((k) => [k]) } };
          }
          if (path === root + "/assets/upload") {
            assert.equal(headers.Authorization, "Bearer upload-only");
            assert.equal(query.base64, true);
            for (const [key, part] of body)
              uploads.set(key, { type: part.type, bytes: Buffer.from(await part.text(), "base64") });
            return { result: { jwt: "complete" } };
          }
          if (method === "PUT") {
            assert.match(path, /\/workers\/scripts\/bitbay-site-[a-f0-9]{12}$/);
            remote.settings = JSON.parse(await body.get("metadata").text());
            if (!remote.settings.main_module) assert.deepEqual([...body.keys()], ["metadata"]);
            if (remote.settings.assets) assert.equal(remote.settings.assets.jwt, "complete");
            remote.modules = {};
            for (const [name, part] of body) {
              if (name === "metadata") continue;
              assert.equal(part.name, name);
              remote.modules[name] = { type: part.type, bytes: Buffer.from(await part.arrayBuffer()) };
            }
            return { result: { id: "site" } };
          }
          if (path.endsWith("/subdomain")) {
            if (remote.interrupt) {
              remote.interrupt = false;
              throw Error("lost response");
            }
            return { result: { enabled: body.enabled } };
          }
          assert.ok(path.endsWith("/deployments"));
          return { result: { deployments: [{ id: "eb6c52de-3c99-4ddf-ab60-22e6dba56459" }] } };
        },
      };
      const value = await runInNewContext("(" + rpc.params.arguments.code + ")()", {
        accountId, cloudflare, Blob, FormData, atob,
      });
      const reply = { jsonrpc: "2.0", id: rpc.id, result: {
        resultType: "complete", content: [{ type: "text", text: JSON.stringify(value) }],
      } };
      return remote.sse
        ? new Response("event: message\ndata: " + JSON.stringify(reply) + "\n\n", {
            headers: { "Content-Type": "text/event-stream" },
          })
        : Response.json(reply);
    },
  };
  return remote;
}

async function cloudflareWorkspace(t, extraFiles = []) {
  const remote = cloudflareFixture();
  const model = deliveryModel();
  const f = await fixture({
    cloudflareFetch: remote.cloudflareFetch,
    AI: { async run(name, input) {
      if (!input.response_format.json_schema.properties.files) return model.run(name, input);
      return { response: { summary: "Added a game.", files: [
        { path: "public/index.html", content: "<title>Play</title>" },
        { path: 'public/assets/game".js', content: "throw new Error('site code must stay data')" },
        { path: "public/.env.js", content: "private" },
        { path: "public/credentials.json", content: "private" },
        { path: "private.js", content: "private" },
        { path: "public/data.js.map", content: "private" },
        ...extraFiles,
      ] } };
    } },
  });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "site" });
  const state = async () => (await readState(f.storage)).state;
  const build = async () => {
    const { id } = await f.doCommand("issue.create", { title: "Build a game", repo: "site", automate: true });
    const { flow } = (await state()).issues[0];
    return { id, cycle: flow.cycle, head: flow.candidate.head, reviewToken: flow.reviewToken };
  };
  const connect = async () => {
    const { id } = await f.doCommand("integration.connect", remote.credentials);
    await f.doCommand("repo.delivery", { repo: "site", cloudflare: id, directory: "public" });
    return id;
  };
  return { ...f, state, build, connect, remote };
}

test("Cloudflare MCP launches only approved web files, then probes the public site without credentials", async (t) => {
  const { state, connect, build, doCommand, api, remote, storage } = await cloudflareWorkspace(t);
  const connection = await connect();
  const approval = await build();
  assert.equal(remote.calls.length, 1);
  const first = await state();
  assert.equal(first.issues[0].flow.phase, "approval");
  assert.ok(first.messages.some((m) => m.body.includes(first.repos[0].cloudflare.url)));
  assert.ok(!JSON.stringify(first).includes(remote.credentials.secret));
  const visible = (await api("/api/state")).value.state;
  assert.equal(visible.integrations[0].secret, undefined);
  assert.ok(!JSON.stringify(visible).includes(remote.credentials.accountId));
  const preview = await api("/api/cloudflare/preview?issue=" + approval.id);
  assert.deepEqual(preview.value.paths, ['public/assets/game".js', "public/index.html"]);
  assert.equal(preview.value.head, approval.head);
  remote.sse = true;
  await doCommand("delivery.approve", approval);
  const s = await state(), release = s.releases[0];
  assert.equal(release.head, approval.head);
  assert.equal(release.deployStatus, "Shipped", s.issues[0].flow.error);
  assert.match(release.url, /^https:\/\/bitbay-site-[a-f0-9]{12}\.example\.workers\.dev\/$/);
  assert.deepEqual(Object.keys(remote.manifest).sort(), ['/assets/game".js', "/index.html"]);
  const entry = remote.uploads.get(remote.manifest["/index.html"].hash);
  assert.equal(entry.type, "text/html");
  assert.equal(entry.bytes.toString(), "<title>Play</title>");
  assert.ok(remote.settings.annotations["workers/tag"].startsWith(release.id + "-"));
  assert.ok(!JSON.stringify(s).includes("upload-only"));
  await doCommand("delivery.approve", approval);
  assert.equal(remote.calls.filter((x) => x.startsWith("PUT ")).length, 1);
  const { performWork } = await import("../server/background.js");
  for (let n = 0; n < 3; n++) {
    const { result } = await transact(storage, null, (s) => {
      const work = s.work.find((w) => w.run === s.issues[0].flow.monitor && w.status === "queued");
      work.notBefore = 0;
      return work.key;
    });
    await performWork({ cloudflareFetch: remote.cloudflareFetch }, storage, result);
  }
  assert.equal((await state()).issues[0].flow.phase, "shipped");
  assert.equal(remote.probes.length, 3);
  assert.ok(remote.probes.every((p) => p.url === release.url && !p.options.headers && p.options.redirect === "manual"));
  await doCommand("integration.disconnect", { id: connection });
  assert.equal((await state()).repos[0].cloudflare, undefined);
  assert.equal((await state()).releases[0].url, release.url);
});

test("Bitbay apps require explicit runtime approval and separate Worker code from published files", async t => {
  const source = "export default { fetch() { return new Response('hello') } }";
  const { state, connect, build, doCommand, api, remote } = await cloudflareWorkspace(t, [
    { path: ".bitbay/worker.js", content: source },
    { path: ".bitbay/secret.js", content: "private" },
  ]);
  const target = { repo: "site", cloudflare: await connect(), directory: "public" };
  const configure = app => doCommand("repo.delivery", { ...target, app });
  const app = { sqlite: true, objects: true };
  const post = (type, args) => api("/api/command", { type, requestId: crypto.randomUUID(), ...args });
  for (const bad of [true, [], { sqlite: "yes" }, { bucket: "bitbay-production" }, { id: "foreign" }])
    assert.equal((await post("repo.delivery", { ...target, app: bad })).status, 400);
  await configure({ sqlite: true });
  const approval = await build();
  const before = await state();
  assert.match(before.runs.find(r => r.role === "developer").prompt, /\.bitbay\/worker\.js/);
  assert.ok(before.messages.some(m => /SQLite/.test(m.body) && /worker\.js/.test(m.body)));
  await configure(app);
  assert.equal((await post("delivery.approve", approval)).status, 409);
  const preview = (await api("/api/cloudflare/preview?issue=" + approval.id)).value;
  assert.deepEqual(preview.paths, ['public/assets/game".js', "public/index.html"]);
  assert.deepEqual(preview.modules, [".bitbay/worker.js"]);
  assert.equal(remote.calls.length, 1);
  await configure(app);
  await doCommand("delivery.approve", { ...approval, targetId: preview.targetId });
  const s = await state();
  assert.equal(s.releases[0].deployStatus, "Shipped", s.issues[0].flow.error);
  assert.deepEqual(Object.keys(remote.manifest).sort(), ['/assets/game".js', "/index.html"]);
  assert.equal(remote.settings.main_module, "worker.js");
  assert.equal(remote.modules["worker.js"].bytes.toString(), source);
  assert.deepEqual(Object.keys(remote.modules).sort(), ["bitbay.js", "worker.js"]);
  assert.deepEqual(remote.settings.bindings.find(b => b.name === "ASSETS"), { name: "ASSETS", type: "assets" });
  assert.equal(remote.buckets.length, 1);
  assert.equal(remote.databases.length, 1);
});

test("approved modules run in workerd with persistent D1, R2 and compiled WebAssembly", async t => {
  const { cloudflareTarget, launchCloudflare } = await import("../server/cloudflare.js");
  const { Miniflare } = await import("miniflare");
  const remote = cloudflareFixture();
  const auth = { accountId: remote.credentials.accountId, token: remote.credentials.secret };
  const repo = { id: "site" };
  const target = (repo, app) => cloudflareTarget({ workspaceId: "workspace" },
    { integrations: [{ id: "cf", kind: "cloudflare", subdomain: "example" }] },
    repo, { cloudflare: "cf", directory: "", app });
  const app = { sqlite: true, objects: true };
  const release = { id: "release-1", head: "approved", cloudflare: target(repo, app) };
  // (module (func (export "answer") (result i32) i32.const 42))
  const wasm = Buffer.from("0061736d010000000105016000017f03020100070a0106616e7377657200000a06010400412a0b", "hex");
  const source = `
    import { sqlite, objects, wasm } from "./bitbay.js";
    import module from "./answer.wasm";
    export default { async fetch(request, env) {
      const { exports } = await wasm.instantiate(module);
      await sqlite.prepare("CREATE TABLE IF NOT EXISTS visits (n INTEGER)").run();
      await sqlite.prepare("INSERT INTO visits VALUES (?)").bind(exports.answer()).run();
      const prior = await objects.get("binary");
      await objects.put("binary", new Uint8Array([0, 255]));
      return Response.json({
        total: await sqlite.prepare("SELECT SUM(n) AS total FROM visits").first("total"),
        bytes: prior ? [...new Uint8Array(await prior.arrayBuffer())] : [],
        keys: Object.keys(env).sort()
      });
    } };
  `;
  const contents = { ".bitbay/worker.js": Buffer.from(source), ".bitbay/answer.wasm": wasm };
  const db = {
    files: async head => {
      assert.equal(head, release.head);
      return Object.fromEntries(Object.keys(contents).map(oid => [oid, { oid, mode: "100644" }]));
    },
    object: async oid => ({ body: contents[oid] }),
  };
  const launch = () => launchCloudflare(remote, auth, db, release);
  remote.lostCreate = true;
  await assert.rejects(launch, /Cloudflare/);
  assert.equal(remote.databases.length, 1);
  assert.equal(remote.settings, undefined);
  await launch();
  assert.equal(remote.databases.length, 1);
  assert.equal(remote.buckets.length, 1);
  assert.notEqual(remote.buckets[0].name, "bitbay-production");
  const { bindings, main_module } = remote.settings;
  assert.equal(remote.settings.assets, undefined);
  assert.deepEqual(bindings.find(b => b.type === "d1"),
    { type: "d1", name: "DB", id: remote.databases[0].uuid });
  assert.deepEqual(bindings.find(b => b.type === "r2_bucket"),
    { type: "r2_bucket", name: "BUCKET", bucket_name: remote.buckets[0].name });
  assert.equal(bindings.length, 2);
  assert.deepEqual(remote.modules["answer.wasm"].bytes, wasm);
  const modules = {};
  for (const [name, { type, bytes }] of Object.entries(remote.modules)) {
    assert.equal(type, name.endsWith(".wasm") ? "application/wasm" : "application/javascript+module");
    assert.ok(!bytes.includes(auth.token));
    modules[name] = { type: name.endsWith(".wasm") ? "wasm" : "esm", contents: bytes };
  }
  const mf = new Miniflare({ cf: false, enableDevRegistry: false, workers: [{ config: {
    name: "bitbay-app", compatibilityDate: remote.settings.compatibility_date,
    manifest: { mainModule: main_module, modules },
    env: { DB: { type: "d1", id: remote.databases[0].uuid }, BUCKET: { type: "r2", name: remote.buckets[0].name } },
  } }] });
  t.after(() => mf.dispose());
  const fetchApp = async () => (await mf.dispatchFetch("https://app.example/api/count")).json();
  assert.deepEqual(await fetchApp(), { total: 42, bytes: [], keys: ["BUCKET", "DB"] });
  assert.deepEqual(await fetchApp(), { total: 84, bytes: [0, 255], keys: ["BUCKET", "DB"] });
  release.id = "release-2";
  release.cloudflare = target(repo, app);
  await launch();
  assert.deepEqual(remote.settings.bindings, bindings);
  release.id = "release-3";
  remote.settings.bindings.find(b => b.name === "DB").id = "unrelated";
  await assert.rejects(launch, /storage changed/);
  assert.equal(remote.calls.filter(c => c.startsWith("PUT ")).length, 2);
  release.cloudflare = target({ id: "site" }, app);
  remote.settings = undefined;
  await launch();
  assert.notEqual(remote.buckets[0].name, remote.buckets[1].name);
  assert.notEqual(remote.databases[0].name, remote.databases[1].name);
});

test("app modules are opt-in, validated locally and get only requested bindings", async () => {
  const { launchCloudflare } = await import("../server/cloudflare.js");
  const remote = cloudflareFixture();
  const auth = { accountId: remote.credentials.accountId, token: remote.credentials.secret };
  const site = { directory: ".", worker: "bitbay-site-112233445566",
    url: "https://bitbay-site-112233445566.example.workers.dev/" };
  const release = { id: "rel-app", head: "approved", cloudflare: site };
  const files = { "index.html": Buffer.from("site") };
  const db = {
    files: async () => Object.fromEntries(Object.keys(files).map(oid => [oid, {
      mode: oid.endsWith("link.wasm") ? "120000" : "100644", oid,
    }])),
    object: async oid => ({ body: files[oid] }),
  };
  const launch = () => launchCloudflare(remote, auth, db, release);
  site.app = {};
  await assert.rejects(launch, /worker\.js/);
  files[".bitbay/worker.js"] = Buffer.alloc(2 * 1024 * 1024);
  await assert.rejects(launch, /2 MiB/);
  files[".bitbay/worker.js"] = Buffer.from("throw Error('must never run inside MCP')");
  files[".bitbay/bad.wasm"] = Buffer.from("invalid");
  await assert.rejects(launch, /Invalid WebAssembly/);
  delete files[".bitbay/bad.wasm"];
  files[".bitbay/link.wasm"] = Buffer.from("elsewhere");
  await assert.rejects(launch, /regular files/);
  assert.equal(remote.calls.length, 0);
  delete site.app;
  await launch();
  assert.deepEqual(Object.keys(remote.manifest), ["/index.html"]);
  assert.deepEqual(remote.modules, {});
  delete files[".bitbay/link.wasm"];
  site.app = {};
  await launch();
  assert.deepEqual(remote.settings.bindings.map(b => b.name), ["ASSETS"]);
  assert.equal(remote.calls.some(c => /\/d1\/|\/r2\//.test(c)), false);
  assert.deepEqual(remote.modules["worker.js"].bytes, files[".bitbay/worker.js"]);
  site.app = { objects: true, storage: "bitbay-app-" + crypto.randomUUID() };
  await launch();
  assert.deepEqual(remote.settings.bindings.map(b => b.name), ["ASSETS", "BUCKET"]);
  assert.equal(remote.calls.some(c => c.includes("/d1/")), false);
  assert.equal(remote.buckets.length, 1);
});

test("a prior archive can launch, rejects stale targets and recovers a lost MCP response without publishing twice", async (t) => {
  const { state, connect, build, doCommand, api, remote } = await cloudflareWorkspace(t);
  const approval = await build();
  await doCommand("delivery.approve", approval);
  await connect();
  const s = await state();
  const launch = { id: approval.id, release: s.releases[0].id, targetId: s.repos[0].cloudflare.id };
  const postLaunch = (targetId) => api("/api/command", { type: "delivery.launch",
    requestId: crypto.randomUUID(), ...launch, targetId });
  assert.equal((await postLaunch("old")).status, 409);
  remote.interrupt = true;
  await doCommand("delivery.launch", launch);
  assert.equal((await state()).issues[0].flow.phase, "shipping");
  // A subsequent request wakes the interrupted job with a fresh queue lease.
  await doCommand("channel.read", { channel: "engineering" });
  assert.equal((await state()).releases[0].deployStatus, "Shipped");
  assert.equal(remote.calls.filter((x) => x.startsWith("PUT ")).length, 1);
  assert.equal((await postLaunch(launch.targetId)).status, 409);
});

test("disconnecting Cloudflare before dispatch prevents a queued publication", async (t) => {
  const { state, connect, build, doCommand, remote, storage } = await cloudflareWorkspace(t);
  const connection = await connect();
  const approval = await build();
  const operator = { role: "operator", id: "human", name: "Operator" };
  await command(storage, operator, { ...approval, type: "delivery.approve", requestId: crypto.randomUUID() });
  await doCommand("integration.disconnect", { id: connection });
  const s = await state();
  assert.equal(s.releases[0].deployStatus, "Failed");
  assert.equal(s.issues[0].flow.phase, "blocked");
  assert.equal(s.repos[0].cloudflare, undefined);
  assert.equal(remote.calls.length, 1);
});

test("root sites exclude backend files and symlinks, and oversized sites fail locally", async () => {
  const { launchCloudflare } = await import("../server/cloudflare.js");
  const remote = cloudflareFixture();
  const release = {
    id: "rel-example", head: "approved",
    cloudflare: { directory: ".", worker: "bitbay-site-112233445566",
      url: "https://bitbay-site-112233445566.example.workers.dev/" },
  };
  const files = ["index.html", "config.js", "server.js", "server/keys.js", "secrets.json",
    ".private/index.html", "node_modules/mod/index.js", "assets/logo.png", "shortcut.js"];
  const db = {
    files: async (head) => {
      assert.equal(head, "approved");
      return Object.fromEntries(files.map((path) => [path, { oid: path, mode: path === "shortcut.js" ? "120000" : "100644" }]));
    },
    object: async () => ({ body: Buffer.from([0, 255, 1, 2]) }),
  };
  const auth = { accountId: remote.credentials.accountId, token: remote.credentials.secret };
  await launchCloudflare(remote, auth, db, release);
  assert.deepEqual(Object.keys(remote.manifest), ["/index.html", "/assets/logo.png"]);
  assert.deepEqual(remote.uploads.get(remote.manifest["/assets/logo.png"].hash).bytes, Buffer.from([0, 255, 1, 2]));
  db.object = async () => ({ body: Buffer.alloc(2100000) });
  await assert.rejects(() => launchCloudflare(remote, auth, db, release), /2 MiB/);
});

test("Cloudflare refuses foreign Workers, invalid folders, unconfirmed target changes and unauthorized connections", async (t) => {
  const { state, connect, build, doCommand, api, remote, storage } = await cloudflareWorkspace(t);
  const post = (type, args) => api("/api/command", { type, requestId: crypto.randomUUID(), ...args });
  const { configureIntegration } = await import("../server/integrations.js");
  const b = { type: "integration.connect", requestId: crypto.randomUUID(), ...remote.credentials };
  for (const role of ["viewer", "operator"])
    await assert.rejects(() => configureIntegration({}, storage, { role }, b), /admin/);
  await assert.rejects(() => configureIntegration({}, { demo: true }, { role: "owner" }, b), /admin/);
  assert.equal((await post(b.type, { ...b, accountId: "a/b" })).status, 400);
  remote.denied = true;
  const denied = await post(b.type, b);
  assert.equal(denied.status, 422);
  assert.ok(!JSON.stringify(denied).includes(remote.credentials.secret));
  remote.denied = false;
  remote.redirect = true;
  assert.equal((await post(b.type, b)).status, 502);
  remote.redirect = false;
  const approval = await build();
  const cloudflare = await connect();
  const target = { repo: "site", cloudflare, directory: "public" };
  for (const directory of ["../", "/public", ".git", "src/../public", ".private"])
    assert.equal((await post("repo.delivery", { ...target, directory })).status, 400);
  await assert.rejects(() => command(storage, { role: "operator" },
    { type: "repo.delivery", requestId: crypto.randomUUID(), ...target }), /admin/);
  assert.equal((await post("delivery.approve", approval)).status, 409);
  await doCommand("repo.delivery", { ...target, directory: "dist" });
  await doCommand("delivery.approve", { ...approval, targetId: (await state()).repos[0].cloudflare.id });
  const failed = await state();
  assert.equal(failed.releases[0].deployStatus, "Failed");
  assert.match(failed.issues[0].flow.error, /dist\/index.html/);
  await doCommand("repo.delivery", target);
  remote.settings = { tags: ["unrelated"] };
  await doCommand("delivery.launch", { id: approval.id, release: failed.releases[0].id,
    targetId: (await state()).repos[0].cloudflare.id });
  assert.match((await state()).issues[0].flow.error, /unrelated Worker/);
  assert.ok(!remote.calls.some((x) => x.startsWith("PUT ")));
});

test("an approved release can deploy through a bound provider and poll its measured target health", async (t) => {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "target" });
  await f.doCommand("message.post", {
    channel: "engineering",
    body: "/issue Add a readiness marker",
  });
  const flow = (await readState(f.storage)).state.issues[0].flow;
  const p = await f.doCommand("provider.create", {
    name: "Deploy runner",
    harness: "Ollama",
  });
  const cred = credentials(p.token, "rdp"),
    claim = async () =>
      (
        await providerWork(f.storage, cred, "claim", {
          protocol: 2,
          deployCapable: true,
        })
      ).job;
  await claim();
  await f.doCommand("repo.delivery", { repo: "target", provider: p.id });
  await f.doCommand("message.react", {
    id: flow.approvalMessage,
    emoji: "lgtm",
    on: true,
  });
  const deploy = await claim();
  assert.equal(deploy.role, "deploy");
  assert.equal(deploy.start, flow.candidate.head);
  const fin = (r, data) =>
    providerWork(f.storage, cred, "finish", {
      run: r.id,
      lease: r.lease,
      ...data,
    });
  await fin(deploy, {
    deploymentId: "fixture-release-1",
    url: "https://service.example.test",
    summary: "Deployed accepted SHA.",
  });
  for (let n = 0; n < 3; n++) {
    await transact(f.storage, null, (s) => {
      const m = s.runs.find((r) => r.role === "monitor");
      m.notBefore = 0;
      return {};
    });
    const m = await claim();
    assert.equal(m.role, "monitor");
    await fin(m, {
      healthy: true,
      metrics: { p95Ms: 20 + n },
      summary: "Health probe returned OK.",
    });
  }
  const s = (await readState(f.storage)).state;
  assert.equal(s.issues[0].flow.phase, "shipped");
  assert.equal(s.releases[0].deploymentId, "fixture-release-1");
  assert.equal(s.releases[0].lastSample.metrics.p95Ms, 22);
});

test("Slack delivers native people and agent mentions, and only a matched workspace operator can approve", async (t) => {
  const calls = [],
    model = deliveryModel();
  let sequence = 0;
  const f = await fixture({
    AI: {
      run: (modelName, input) =>
        input.response_format
          ? model.run(modelName, input)
          : { response: "I inspected the candidate." },
    },
    slackFetch: async (url, options) => {
      const method = new URL(url).pathname.split("/").at(-1),
        params = options.body
          ? JSON.parse(options.body)
          : Object.fromEntries(new URL(url).searchParams);
      calls.push({ method, params });
      const result =
        method === "auth.test"
          ? { team_id: "TLOCAL", user_id: "UBOT01", bot_id: "BLOCAL" }
          : method === "users.info"
            ? {
                user: {
                  id: params.user,
                  team_id: "TLOCAL",
                  real_name: params.user,
                  profile: {
                    email:
                      params.user === "UOWNER"
                        ? "qa@example.test"
                        : "other@example.test",
                  },
                },
              }
            : method === "users.lookupByEmail"
              ? { user: { id: "UOWNER", team_id: "TLOCAL" } }
              : method === "chat.postMessage"
                ? { ts: "1800000000." + String(++sequence).padStart(6, "0") }
                : {};
      return Response.json({ ok: true, ...result });
    },
  });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "app" });
  const c = await f.doCommand("integration.connect", {
    kind: "slack",
    secret: "fixture integration secret",
    team: "TLOCAL",
    remoteChannel: "CLOCAL",
    channel: "engineering",
    botToken: "xoxb-test",
  });
  await f.doCommand("integration.slackAgents", {
    id: c.id,
    agentIds: { qa: "SQA01", developer: "UDEV01" },
  });
  const post = async (event) => {
    const envelope = {
        type: "event_callback",
        team_id: "TLOCAL",
        event_id: crypto.randomUUID(),
        event,
      },
      raw = JSON.stringify(envelope),
      stamp = Math.floor(Date.now() / 1000),
      sig = createHmac("sha256", "fixture integration secret")
        .update("v0:" + stamp + ":" + raw)
        .digest("hex");
    const res = await f.api("/hooks/slack/" + f.tenant + "/" + c.id, envelope, {
      "X-Slack-Request-Timestamp": stamp,
      "X-Slack-Signature": "v0=" + sig,
    });
    assert.equal(res.status, 200, res.value.error);
  };
  const msg = await f.doCommand("message.post", {
    channel: "engineering",
    body: "@QA engineer can you check in?",
    mentions: ["qa"],
  });
  let state = (await readState(f.storage)).state;
  assert.ok(
    calls.some(
      (x) =>
        x.method === "chat.postMessage" && x.params.text.includes("<@UOWNER>"),
    ),
  );
  assert.ok(
    !state.work.some((w) => w.kind === "address" && w.message === msg.id),
  );
  await post({
    type: "message",
    user: "UOWNER",
    channel: "CLOCAL",
    ts: "1800000001.700001",
    text: "Hello <@UOWNER> from Slack",
  });
  state = (await readState(f.storage)).state;
  const mentioned = state.messages.find(
    (m) => m.body === "Hello <@UOWNER> from Slack",
  );
  assert.deepEqual(mentioned.mentions, ["qa"]);
  assert.equal(mentioned.slackMentionNames.UOWNER, "QA engineer");
  await post({
    type: "message",
    user: "UOWNER",
    channel: "CLOCAL",
    ts: "1800000001.700002",
    text: "<!subteam^SQA01|qa> what would you review?",
  });
  state = (await readState(f.storage)).state;
  assert.ok(
    state.messages.some(
      (m) => m.agent === "qa" && m.body === "I inspected the candidate.",
    ),
  );
  await f.doCommand("message.post", {
    channel: "engineering",
    body: "@qa what was reviewed?",
  });
  assert.ok(
    calls.some(
      (x) =>
        x.method === "chat.postMessage" &&
        x.params.text.includes("<!subteam^SQA01>"),
    ),
  );
  await post({
    type: "app_mention",
    user: "UOWNER",
    channel: "CLOCAL",
    ts: "1800000001.700003",
    text: "<@UBOT01> /issue Add a readiness marker",
  });
  state = (await readState(f.storage)).state;
  const flow = state.issues[0].flow;
  assert.equal(flow.phase, "approval");
  const reviewed = state.messages.find((m) => m.id === flow.approvalMessage);
  assert.ok(reviewed.slack?.ts);
  const react = (user) =>
    post({
      type: "reaction_added",
      user,
      item: { type: "message", channel: "CLOCAL", ts: reviewed.slack.ts },
      reaction: "lgtm",
    });
  await react("UGUEST");
  assert.equal(
    (await readState(f.storage)).state.issues[0].flow.phase,
    "approval",
  );
  await react("UOWNER");
  state = (await readState(f.storage)).state;
  assert.equal(state.issues[0].flow.approval.by, "qa");
  assert.equal(state.issues[0].flow.phase, "monitoring");
  assert.equal(state.releases.length, 1);
});

test("a blocking reviewer and a viewer cannot release a candidate", async (t) => {
  const base = deliveryModel();
  const f = await fixture({
    AI: {
      async run(model, input) {
        if (input.messages[0].content.startsWith("Review correctness"))
          return {
            response: {
              verdict: "changes_requested",
              summary: "The marker fails the QA acceptance criteria.",
              findings: ["Include the required second line."],
            },
          };
        return base.run(model, input);
      },
    },
  });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "app" });
  await f.doCommand("message.post", {
    channel: "engineering",
    body: "/issue Add a readiness marker",
  });
  const s = (await readState(f.storage)).state,
    i = s.issues[0],
    f1 = i.flow;
  assert.equal(f1.phase, "changes");
  const approval = {
    type: "delivery.approve",
    id: i.id,
    cycle: f1.cycle,
    head: f1.candidate.head,
    reviewToken: f1.reviewToken,
  };
  assert.equal(
    (
      await f.api("/api/command", {
        ...approval,
        requestId: crypto.randomUUID(),
      })
    ).status,
    409,
  );
  await editAuth({ storage: f.root }, (auth) => {
    auth.memberships[0].role = "viewer";
  });
  assert.equal(
    (
      await f.api("/api/command", {
        ...approval,
        requestId: crypto.randomUUID(),
      })
    ).status,
    403,
  );
  assert.equal((await readState(f.storage)).state.releases?.length || 0, 0);
});

test("steering arriving during a hosted build discards its superseded output", async (t) => {
  const base = deliveryModel();
  let release,
    enter,
    turns = [];
  const gate = new Promise((r) => (release = r)),
    started = new Promise((r) => (enter = r));
  const f = await fixture({
    AI: {
      async run(model, input) {
        if (input.response_format.json_schema.properties.files) {
          turns.push(JSON.parse(input.messages[1].content).steering);
          if (turns.length === 1) {
            enter();
            await gate;
          }
        }
        return base.run(model, input);
      },
    },
  });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "app" });
  const work = f.doCommand("message.post", {
    channel: "engineering",
    body: "/issue Add a readiness marker",
  });
  await started;
  const builder = (await readState(f.storage)).state.runs[0].id;
  try {
    await command(
      f.storage,
      { id: "qa", name: "QA engineer", role: "owner" },
      {
        type: "session.steer",
        id: builder,
        text: "Use the updated candidate.",
        requestId: crypto.randomUUID(),
      },
    );
  } finally {
    release();
  }
  await work;
  const s = (await readState(f.storage)).state;
  assert.deepEqual(turns, [[], ["Use the updated candidate."]]);
  assert.equal(s.issues[0].flow.phase, "approval");
  assert.equal(s.runs.filter((r) => r.role === "qa").length, 1);
  assert.equal(
    (
      await repoView(
        f.storage,
        "app",
        s.issues[0].flow.candidate.branch,
        "ready.txt",
      )
    ).content,
    "ready 2\n",
  );
});

test("a static web candidate attaches a scoped PNG, exposes its visual evidence to design, and archives review reports", async (t) => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/PFsAAAAASUVORK5CYII=",
    "base64",
  );
  let reviewInput;
  const f = await fixture({
    BROWSER: {
      async quickAction(action, options) {
        assert.equal(action, "screenshot");
        assert.equal(options.setJavaScriptEnabled, false);
        assert.ok(options.rejectRequestPattern.length);
        assert.match(options.html, /<style>body\{background:navy\}/);
        return new Response(png, { headers: { "Content-Type": "image/png" } });
      },
    },
    AI: {
      async run(name, input) {
        if (name.includes("gemma")) {
          assert.equal(input.chat_template_kwargs?.enable_thinking, false);
          assert.ok(
            input.messages[0].content[1].image_url.url.startsWith(
              "data:image/png;base64,",
            ),
          );
          return {
            choices: [
              {
                message: {
                  content: "The supplied screenshot has a clear heading.",
                },
              },
            ],
          };
        }
        const type = input.response_format.json_schema.properties;
        if (type.mockups) return mockupResponse();
        if (type.files)
          return {
            response: {
              summary: "Added the status page.",
              files: [
                {
                  path: "index.html",
                  content:
                    '<link rel="stylesheet" href="style.css"><h1>Release ready</h1>',
                },
                { path: "style.css", content: "body{background:navy}" },
              ],
            },
          };
        if (input.messages[0].content.startsWith("Review product design"))
          reviewInput = JSON.parse(input.messages[1].content);
        return {
          response: {
            verdict: "pass",
            summary: "Reviewed the change.",
            findings: [],
          },
        };
      },
    },
  });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "web" });
  await f.doCommand("message.post", {
    channel: "engineering",
    body: "/issue Add a release page",
  });
  let s = (await readState(f.storage)).state;
  const flow = s.issues[0].flow,
    shot = s.runs
      .find((r) => r.id === flow.builder)
      .artifacts.find((a) => a.kind === "screenshot");
  assert.ok(shot);
  assert.ok(
    reviewInput.artifacts.some((a) =>
      a.visualObservation?.includes("clear heading"),
    ),
  );
  assert.ok(
    reviewInput.artifacts.some((a) => a.excerpt?.includes("status page")),
  );
  const { artifactResponse, releaseDownload } =
    await import("../server/evidence.js");
  const inline = await artifactResponse(f.storage, shot.id, true);
  assert.equal(inline.headers.get("Content-Type"), "image/png");
  assert.deepEqual(Buffer.from(await inline.arrayBuffer()), png);
  await f.doCommand("message.react", {
    id: flow.approvalMessage,
    on: true,
    emoji: "lgtm",
  });
  s = (await readState(f.storage)).state;
  const archive = Buffer.from(
    await (await releaseDownload(f.storage, s.releases[0].id)).arrayBuffer(),
  );
  assert.ok(archive.includes(png));
  assert.ok(archive.includes(Buffer.from("reviews/design.md")));
  assert.ok(archive.includes(Buffer.from("clear heading")));
});

test("operators can extend impact sampling and add a measured alert threshold", async (t) => {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "app" });
  await f.doCommand("message.post", {
    channel: "engineering",
    body: "/issue Add a readiness marker",
  });
  let s = (await readState(f.storage)).state;
  await f.doCommand("message.react", {
    id: s.issues[0].flow.approvalMessage,
    on: true,
    emoji: "lgtm",
  });
  s = (await readState(f.storage)).state;
  const f1 = s.issues[0].flow;
  await f.doCommand("session.steer", {
    id: f1.monitor,
    text: "Take 5 samples. Alert if downloads > 1.",
  });
  const { performWork } = await import("../server/background.js"),
    { releaseDownload } = await import("../server/evidence.js");
  const advance = async () => {
    const { result } = await transact(f.storage, null, (s) => {
      const job = s.work.find(
        (w) => w.kind === "session" && w.status === "queued" && w.notBefore,
      );
      job.notBefore = 0;
      return job.key;
    });
    await performWork({}, f.storage, result, {
      storage: f.root,
      origin: f.origin,
    });
  };
  await advance();
  await advance();
  assert.equal(
    (await readState(f.storage)).state.issues[0].flow.phase,
    "monitoring",
  );
  await releaseDownload(f.storage, f1.published);
  await releaseDownload(f.storage, f1.published);
  await advance();
  s = (await readState(f.storage)).state;
  assert.equal(s.issues[0].flow.phase, "blocked");
  assert.match(s.issues[0].flow.error, /downloads 2/);
  assert.equal(s.releases[0].lastSample.alerts.length, 1);
});

test(
  "the downloadable release runner deploys reviewed content to a service and reads the service health",
  { timeout: 35000 },
  async (t) => {
    const { mkdtemp, writeFile, rm } = await import("node:fs/promises"),
      { tmpdir } = await import("node:os"),
      { join } = await import("node:path");
    const f = await fixture({ AI: deliveryModel() });
    t.after(f.close);
    let active = "",
      publishedKey = "",
      reads = 0;
    const service = await server(async (req, res) => {
      if (req.method === "POST") {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const v = JSON.parse(Buffer.concat(chunks));
        active = v.content;
        publishedKey = v.id;
        res.end("published");
      } else {
        reads++;
        res.writeHead(active ? 200 : 503);
        res.end(active);
      }
    });
    t.after(service.close);
    const dir = await mkdtemp(join(tmpdir(), "relay-release-test-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const deploy = join(dir, "ship.mjs"),
      impact = join(dir, "impact.mjs");
    const input =
      '#!/usr/bin/env node\nimport fs from "node:fs";import crypto from "node:crypto";let stdin="";for await (const c of process.stdin)stdin+=c;const b=JSON.parse(stdin);\n';
    await writeFile(
      deploy,
      input +
        'const zip=fs.readFileSync(b.archive);if(crypto.createHash("sha256").update(zip).digest("hex")!==b.release.sha)process.exit(2);const content=fs.readFileSync(b.checkout+"/ready.txt","utf8");const res=await fetch(' +
        JSON.stringify(service.origin) +
        ',{method:"POST",body:JSON.stringify({content,id:b.idempotencyKey})});if(!res.ok)process.exit(3);console.log(JSON.stringify({deploymentId:b.idempotencyKey,summary:"Updated the live marker."}));',
      { mode: 0o700 },
    );
    await writeFile(
      impact,
      input +
        "const res=await fetch(" +
        JSON.stringify(service.origin) +
        ');const body=await res.text();console.log(JSON.stringify({healthy:res.ok,metrics:{statusCode:res.status,bodyBytes:Buffer.byteLength(body)},summary:"Polled the service."}));',
      { mode: 0o700 },
    );
    await f.doCommand("repo.create", { name: "service" });
    await f.doCommand("message.post", {
      channel: "engineering",
      body: "/issue Add a readiness marker",
    });
    const s = (await readState(f.storage)).state;
    const p = await f.doCommand("provider.create", {
      name: "Local release provider",
      harness: "Ollama",
    });
    await providerWork(f.storage, credentials(p.token, "rdp"), "claim", {
      protocol: 2,
      deployCapable: true,
    });
    await f.doCommand("repo.delivery", { repo: "service", provider: p.id });
    await f.doCommand("message.react", {
      id: s.issues[0].flow.approvalMessage,
      emoji: "lgtm",
      on: true,
    });
    const child = startProvider({
      env: {
        ...process.env,
        BITBAY_URL: f.origin,
        BITBAY_TOKEN: p.token,
        RELAYDECK_SHIP_COMMAND: deploy,
        RELAYDECK_IMPACT_COMMAND: impact,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    t.after(() => child.kill());
    let output = "";
    child.stderr.on("data", (b) => (output += b));
    child.stdout.on("data", (b) => (output += b));
    let after;
    for (let n = 0; n < 100; n++) {
      after = (await readState(f.storage)).state;
      if (
        after.releases[0].lastSample ||
        after.issues[0].flow.phase === "blocked"
      )
        break;
      await delay(180);
    }
    const r = after.releases[0];
    assert.equal(
      active,
      "ready 1\n",
      output + " " + (after.issues[0].flow.error || ""),
    );
    assert.equal(publishedKey, r.id);
    assert.equal(r.deployStatus, "Shipped");
    assert.equal(r.lastSample?.metrics.statusCode, 200, output);
    assert.equal(r.lastSample.metrics.bodyBytes, 8);
    assert.ok(reads >= 1);
  },
);

test("QA blocks a claimed deliverable missing from the candidate Git tree", async (t) => {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "app" });
  await f.doCommand("message.post", {
    channel: "engineering",
    body: "/issue Create a static index.html for the status page",
  });
  const s = (await readState(f.storage)).state,
    i = s.issues[0],
    flow = i.flow,
    qa = s.runs.find((r) => r.id === flow.reviews.qa);
  assert.equal(flow.phase, "changes");
  assert.equal(qa.verdict, "changes_requested");
  assert.match(qa.summary, /index\.html/);
  assert.notEqual(s.repos[0].refs.main, flow.candidate.head);
  await f.doCommand("message.react", {
    id: flow.approvalMessage,
    on: true,
    emoji: "lgtm",
  });
  const after = (await readState(f.storage)).state;
  assert.equal(after.releases?.length || 0, 0);
  const { packageRelease } = await import("../server/evidence.js");
  await assert.rejects(
    () =>
      packageRelease(
        f.storage,
        { ...i, flow: { ...flow, approval: { name: "Operator" } } },
        {
          id: "run-old",
          repo: "app",
          issue: i.id,
          head: flow.candidate.head,
          cycle: 1,
        },
        s.runs.find((r) => r.id === flow.builder),
      ),
    /index\.html/,
  );
});

test("a failed executable check on the candidate requests changes even when the reviewer would pass", async (t) => {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "calculator" });
  const p = await f.doCommand("provider.create", {
      name: "Workstation",
      harness: "Ollama",
    }),
    cred = credentials(p.token, "rdp");
  await providerWork(f.storage, cred, "claim", { protocol: 2 });
  await f.doCommand("issue.create", {
    title: "Recalculate on input",
    automate: true,
    repo: "calculator",
  });
  const { job } = await providerWork(f.storage, cred, "claim", { protocol: 2 });
  const upload = await fetch(
    f.origin + "/api/provider/artifact?run=" + job.id + "&name=browser.json",
    {
      method: "POST",
      headers: { Authorization: "Bearer " + p.token, "X-Run-Lease": job.lease },
      body: '{"passed":false}',
    },
  );
  assert.equal(upload.status, 201);
  const finish = (head) =>
    f.api(
      "/api/provider/finish",
      {
        run: job.id,
        lease: job.lease,
        summary: "The calculator is ready.",
        check: {
          head,
          passed: false,
          summary: "Changing the target did not update the budget.",
        },
      },
      { Authorization: "Bearer " + p.token },
    );
  assert.equal((await finish("0".repeat(40))).status, 409);
  assert.equal((await finish(job.start)).status, 200);
  const s = (await readState(f.storage)).state,
    i = s.issues[0],
    builder = s.runs.find((r) => r.id === job.id),
    qa = s.runs.find((r) => r.id === i.flow.reviews.qa);
  assert.equal(i.flow.phase, "changes");
  assert.equal(qa.verdict, "changes_requested");
  assert.match(qa.summary, /did not update/);
  await f.doCommand("message.react", {
    id: i.flow.approvalMessage,
    on: true,
    emoji: "lgtm",
  });
  assert.equal((await readState(f.storage)).state.releases?.length || 0, 0);
  const { packageRelease } = await import("../server/evidence.js");
  await assert.rejects(
    () =>
      packageRelease(
        f.storage,
        i,
        { id: "run-legacy", repo: job.repo, head: job.start, cycle: 1 },
        builder,
      ),
    /acceptance check did not pass/,
  );
});

test("leased providers append idempotent private run logs without rewriting workspace state", async t => {
  const token = "test-only-trace-token";
  const entries = new Map();
  const calls = [];
  const f = await memoryFixture(t, {
    TRACE_URL: "https://append.example.test",
    TRACE_TOKEN: token,
    async traceFetch(url, { method, headers, body }) {
      const h = new Headers(headers);
      calls.push({ method, path: url.pathname });
      assert.equal(h.get("Authorization"), "Bearer " + token);
      if (method === "POST") {
        const id = h.get("Idempotency-Key");
        const prior = entries.get(id);
        if (prior && prior !== body) return new Response(null, {status:409});
        entries.set(id, body);
        return new Response(null, {status:prior ? 200 : 201});
      }
      const [,first,last] = /^bytes=(\d+)-(\d+)$/.exec(h.get("Range"));
      const bytes = Buffer.from([...entries.values()].join(""));
      if (+first >= bytes.length) return new Response(null,{status:416});
      const end = Math.min(+last + 1, bytes.length);
      return new Response(bytes.subarray(+first,end),{status:206,headers:{"Content-Range":`bytes ${first}-${end-1}/${bytes.length}`}});
    }
  });
  await f.doCommand("repo.create", { name:"trace-code" });
  const issue = await f.doCommand("issue.create", {title:"Trace the build"});
  const run = await f.doCommand("run.queue", {issue:issue.id,repo:"trace-code",harness:"Codex CLI"});
  const provider = await f.doCommand("provider.create",{ name:"Runner",harness:"Codex CLI" });
  const headers = {Authorization:"Bearer "+provider.token};
  const {value:{job}} = await f.api("/api/provider/claim",{protocol:3},headers);
  assert.equal(job.id,run.id);
  assert.equal(job.streamed,true);
  const path = "/api/runs/" + run.id + "/trace";
  const post = b => f.api("/api/provider/trace",b,headers);
  const event = {run:run.id,lease:job.lease,id:crypto.randomUUID(),at:Date.now(),text:"Built café 💡"};
  const snapshot = (await readState(f.storage)).etag;
  assert.equal((await post({...event,lease:"stale"})).status,409);
  assert.equal((await post({...event,id:"-".repeat(36)})).status,400);
  assert.equal(calls.length,0);
  assert.deepEqual((await f.api(path)).value,{entries:[],next:0,more:false});
  assert.equal((await post(event)).status,200);
  assert.equal((await post(event)).status,200);
  assert.equal((await post({...event,text:"different intent"})).status,409);
  assert.equal((await readState(f.storage)).etag,snapshot);
  const first = (await f.api(path)).value;
  assert.deepEqual(first.entries,[{id:event.id,at:event.at,text:event.text}]);
  assert.equal(first.next,Buffer.byteLength(entries.get(event.id)));
  assert.deepEqual((await f.api(path+"?offset="+first.next)).value,{entries:[],next:first.next,more:false});
  assert.equal((await f.api(path+"?offset=-1")).status,400);
  assert.equal((await f.request(path+"?workspace="+f.tenant,undefined,{Cookie:""})).status,401);
  // A historical append was never mirrored to SQLite. Catch it up by byte
  // offset, deduping the live write even when the upstream accepted a retry.
  const history = { id: crypto.randomUUID(), at: event.at - 1, text: "Earlier café observation" };
  entries.set(history.id, JSON.stringify(history) + "\n");
  const search = () => f.api("/api/cli", { command: "memory.query",
    args: { query: "cafe", run: run.id, kind: "trace" } }, headers);
  assert.equal((await search()).value.entries.length, 2);
  assert.equal((await search()).value.entries.length, 2);
  assert.equal((await readState(f.storage)).etag, snapshot);
  await f.doCommand("provider.revoke",{id:provider.id});
  assert.ok([401,409].includes((await post({...event,id:crypto.randomUUID()})).status));
  const second = await f.api("/api/workspaces",{operationId:crypto.randomUUID()});
  assert.equal((await f.api(path+"?workspace="+second.value.workspaceId)).status,404);
  assert.ok(calls.every(c=>c.path==="/v1/objects/runs/"+f.tenant+"/"+run.id));
});

test("Bitbay serves its original landing page and opens the branded workspace through its own routes", async t => {
  const f = await fixture({ASSETS:{fetch: async req => {
    const asset = new URL(req.url).pathname;
    return new Response(await readFile(new URL(asset === "/bitbay-provider.mjs" ? "../cli/internal/provider/runner.mjs" : "../public" + asset, import.meta.url)));
  }}});
  t.after(f.close);
  const home = await f.request("/", undefined, { Cookie: "" });
  const landing = await home.text();
  assert.equal(home.status,200);
  assert.match(landing,/Your team’s<br \/><em>software factory\./);
  assert.match(landing,/href="\/login"/);
  assert.match(landing,/href="\/signup"/);
  assert.match(landing,/href="\/app">\s*Try the demo/);
  assert.match(landing,/<video [^>]*preload="none"[^>]*src="\/walkthrough\.mp4"/);
  assert.match(landing,/<track kind="captions" src="\/walkthrough\.vtt"/);
  assert.match(landing,/href="#features"/);
  const features = landing.match(/<section id="features"[\s\S]*?<\/section>/)?.[0];
  assert.ok(features);
  for (const capability of [/shared skills/i, /shared agent memory/i, /AI provider/i, /compute/i, /agent topologies/i])
    assert.match(features, capability);
  assert.match(landing,/id="workflow"/);
  assert.doesNotMatch(landing,/<!--bitbay-(?:engineer|designer|harnesses)-->/);
  for (const route of ["/app","/app/","/?workspace="+f.tenant]) {
    const app = await f.request(route);
    assert.match(await app.text(),/<title>Issue board · Bitbay<\/title>/);
  }
  const signIn = await f.request("/login", undefined, {Cookie:""});
  assert.match(await signIn.text(),/Sign in to Bitbay/);
  const signedIn = await f.request("/login");
  assert.equal(new URL(signedIn.url).pathname,"/app");
  assert.equal((await f.request("/bitbay-provider.mjs")).status,200);
  assert.equal(await (await f.request("/relaydeck-provider.mjs")).text(), await (await f.request("/bitbay-provider.mjs")).text());
});

test("landing walkthrough supports playback, seeking and suffix probes", async (t) => {
  const f = await fixture({
    ASSETS: { fetch: async () => new Response("0123456789", {
      headers: { "Content-Type": "video/mp4", "Content-Length": "10" },
    }) },
  });
  t.after(f.close);
  for (const [range, status, contentRange, body] of [
    ["bytes=0-1", 206, "bytes 0-1/10", "01"],
    ["bytes=0-", 206, "bytes 0-9/10", "0123456789"],
    ["bytes=6-99", 206, "bytes 6-9/10", "6789"],
    ["bytes=-3", 206, "bytes 7-9/10", "789"],
    ["bytes=10-", 416, "bytes */10", ""],
    ["bytes=4-3", 416, "bytes */10", ""],
    ["bytes=0-2,5-6", 200, null, "0123456789"],
  ]) {
    const response = await f.request("/walkthrough.mp4", undefined, { Range: range });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Content-Range"), contentRange);
    assert.equal(response.headers.get("Accept-Ranges"), "bytes");
    assert.equal(await response.text(), body);
  }
});

test("automatic setup adds a provider only on first redemption", async t => {
  const f = await fixture();
  t.after(f.close);
  const setup = () => f.doCommand("provider.pair", { automatic: true, harness: "Ollama" });
  const exchange = code => f.api("/api/provider/pair", {}, { Authorization: "Bearer " + code });
  const first = await setup();
  const second = await setup();
  const state = (await f.api("/api/state")).value.state;
  assert.deepEqual(state.providers, []);
  assert.ok(!state.setupCodes);
  assert.equal((await exchange(first.code.slice(0, -43) + second.code.slice(-43))).status, 401);
  const results = await Promise.all([exchange(first.code), exchange(first.code)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 401]);
  const providers = (await f.api("/api/state")).value.state.providers;
  assert.equal(providers.length, 1);
  assert.equal(providers[0].harness, "Ollama");
  assert.equal(providers[0].id, first.id);
});

test("provider setup codes are private, revocable, time-limited and redeemable only once", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const input = { name: "Workstation", harness: "Codex CLI" };
  const auth = (value) => ({ Authorization: "Bearer " + value });
  const exchange = (code) => f.api("/api/provider/pair", {}, auth(code));
  const status = (token) => f.api("/api/cli", { command: "status" }, auth(token));
  await assert.rejects(command(f.storage, { id: "qa", role: "operator" },
    { ...input, type: "provider.pair", requestId: crypto.randomUUID() }), /permission|role|admin/i);
  const first = await f.doCommand("provider.pair", input);
  assert.equal(publicText("BITBAY_PAIR_CODE=" + first.code), "BITBAY_PAIR_CODE=[redacted]");
  assert.ok(first.expires > Date.now() && first.expires <= Date.now() + 600_000);
  const pending = (await f.api("/api/state")).value.state.providers[0];
  assert.equal(pending.awaitingPairing, true);
  assert.ok(!pending.hash && !pending.pairing);
  assert.ok(!JSON.stringify((await readState(f.storage)).state).includes(first.code.split(".").at(-1)));
  assert.equal((await status(first.code)).status, 401);
  assert.equal((await status(first.code.replace(/^rdc/, "rdp"))).status, 401);
  const { code, id } = await f.doCommand("provider.pair", { id: first.id });
  assert.equal(id, first.id);
  assert.equal((await exchange(first.code)).status, 401);
  const results = await Promise.all([exchange(code), exchange(code)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 401]);
  const { token } = results.find((r) => r.status === 200).value;
  assert.match(token, /^rdp\./);
  assert.notEqual(token.split(".").at(-1), code.split(".").at(-1));
  assert.equal((await status(token)).value.identity, input.name);
  assert.equal((await f.api("/api/provider/claim", { protocol: 5 }, auth(token))).status, 200);
  const linked = (await f.api("/api/state")).value.state.providers[0];
  assert.ok(linked.seen && !linked.awaitingPairing && !linked.hash);
  assert.equal((await f.api("/api/command", {
    type: "provider.pair", id, requestId: crypto.randomUUID(),
  })).status, 409);
  const other = await f.doCommand("provider.pair", { ...input, name: "Laptop" });
  await transact(f.storage, null, (s) => {
    s.providers.find((p) => p.id === other.id).pairing.expires = Date.now() - 1;
    return {};
  });
  assert.equal((await exchange(other.code)).status, 401);
  const replacement = await f.doCommand("provider.pair", { id: other.id });
  await f.doCommand("provider.revoke", { id: other.id });
  assert.equal((await exchange(replacement.code)).status, 401);
});

test("one-command installers start the selected provider and reject damaged updates", {
  skip: !["linux", "darwin"].includes(process.platform) || !["arm64", "x64"].includes(process.arch),
}, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bitbay-install-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const exec = promisify(execFile);
  const expected = `bitbay_${version}_${process.platform}_${process.arch === "arm64" ? "arm64" : "amd64"}.tar.gz`;
  const binary = `#!/bin/sh
set -eu
[ -z "\${BITBAY_PAIR_CODE:-}" ]
printf 'started %s\\n' "$*"
if [ "$#" = 6 ]; then
  read -r code
  [ "$code" = test-code ]
  echo paired
fi
`;
  await writeFile(path.join(dir, "bitbay"), binary);
  await exec("tar", ["-czf", "test.tar.gz", "bitbay"], { cwd: dir });
  const archive = await readFile(path.join(dir, "test.tar.gz"));
  const checksum = createHash("sha256").update(archive).digest("hex");
  let damaged = false;
  const f = await fixture({ ASSETS: { async fetch(req) {
    const p = new URL(req.url).pathname;
    if (["/install.ps1", "/install.sh"].includes(p))
      return new Response(await installer(p.slice(1), true));
    if (p === `/cli/v${version}/${expected}`) return new Response(damaged ? "invalid" : archive);
    if (p === `/cli/v${version}/checksums.txt`) return new Response(checksum + "  " + expected + "\n");
    return new Response(null, { status: 404 });
  } } });
  t.after(f.close);
  for (const p of ["/install.sh", "/install.ps1"]) {
    const res = await fetch(f.origin + p + "?workspace=private-id");
    assert.equal(res.status, 200);
    const script = await res.text();
    assert.ok(script.includes(`provider start --login --url "${f.origin}"`));
    assert.doesNotMatch(script, /__BITBAY_|private-id|github\.com/i);
  }
  const dest = path.join(dir, "destination with spaces");
  const run = (code = "", only = "") => exec("sh", ["-c", 'curl -fsSL "$1/install.sh" | BITBAY_PAIR_CODE="$2" sh', "sh", f.origin, code], {
    env: { ...process.env, BITBAY_INSTALL_DIR: dest, BITBAY_INSTALL_ONLY: only },
  });
  const start = "started provider start --login --url " + f.origin;
  assert.ok((await run()).stdout.endsWith(start + "\n"));
  assert.ok((await run("test-code")).stdout.endsWith(start + " --token-stdin\npaired\n"));
  assert.ok(!(await run("", "1")).stdout.includes("started"));
  const installed = path.join(dest, "bitbay");
  assert.equal(await readFile(installed, "utf8"), binary);
  damaged = true;
  await assert.rejects(run(), /Checksum verification failed/);
  assert.equal(await readFile(installed, "utf8"), binary);
});

test("template choices require a single provider with the selected model, effort and tools", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const harness = "Codex CLI";
  const link = async (name, effort) => {
    const provider = await f.doCommand("provider.create", { name, harness });
    await providerWork(f.storage, credentials(provider.token, "rdp"), "claim", {
      protocol: 5,
      models: [
        { harness, model: "shared", efforts: [effort] },
        { harness, model: name, efforts: ["minimal"] },
      ],
      mcpServers: [name],
    });
    return provider.id;
  };
  const first = await link("first", "high");
  await link("second", "low");
  const data = (await f.api("/api/state")).value.state;
  const draft = { ...starterTemplates[1], model: "shared", effort: "high" };
  const choices = templateOptions(data, draft);
  assert.deepEqual(choices.models, ["shared", "first", "second"]);
  assert.deepEqual(choices.efforts, ["default", "low", "high"]);
  assert.deepEqual(choices.mcpServers, ["first"]);
  const pinned = templateOptions(data, { ...draft, providerId: first });
  assert.deepEqual(pinned.models, ["shared", "first"]);
  assert.deepEqual(pinned.efforts, ["default", "high"]);
  assert.deepEqual(templateOptions(data, { ...draft, model: "" }).efforts, [
    "default",
  ]);
  for (const change of [
    { model: "invented" },
    { model: "", effort: "low" },
    { providerId: first, model: "second", effort: "minimal" },
    { providerId: first, effort: "low" },
    { mcpServers: ["second"] },
    { harness: "Hosted", model: "@cf/fake/model", effort: "default" },
    { harness: "Hosted", model: "@cf/zai-org/glm-5.3", effort: "medium" },
  ]) {
    const result = await f.api("/api/command", {
      ...draft,
      ...change,
      type: "template.save",
      requestId: crypto.randomUUID(),
    });
    assert.equal(result.status, 400, JSON.stringify(change));
  }
  await f.doCommand("template.save", {
    ...draft,
    providerId: first,
    mcpServers: ["first"],
  });
});

test("upgrading a saved roster gives each chat agent one editable template without changing existing entries", async (t) => {
  const f = await fixture();
  t.after(f.close);
  await f.doCommand("workspace.rename", { name: "Existing workspace" });
  const prior = (await readState(f.storage)).state;
  const saved = prior.agentTemplates.slice(0, 4);
  saved[0].name = "Coordinator";
  saved[0].revision = 7;
  saved.push({
    ...saved[2],
    id: "agent-12345678",
    name: "Release engineer",
    skills: [],
  });
  prior.agentTemplates = saved;
  await f.storage.put("workspace.json", JSON.stringify(prior));
  const state = async () => (await f.api("/api/state")).value.state;
  const before = await state();
  assert.deepEqual(before.agentTemplates.slice(0, saved.length), saved);
  assert.equal(before.channels[0].chief.name, "Coordinator");
  const roster = before.agentTemplates;
  assert.equal(new Set(roster.map((t) => t.name)).size, 10);
  const directory = agentDirectory([], roster);
  assert.equal(directory.length, roster.length);
  assert.equal(new Set(directory.map((a) => a.handle)).size, roster.length);
  for (const template of roster) {
    const handle = templateHandle(template);
    const agent = directory.find((a) => a.handle === handle);
    assert.equal(agent.templateId, template.id);
    assert.deepEqual(explicitAgents("@" + handle, [], null, roster), [
      agent.id,
    ]);
    await f.doCommand("template.save", {
      ...template,
      name: "Edited " + template.id,
      description: "Custom " + handle,
      systemPrompt: "Prompt for " + handle,
    });
  }
  const after = await state();
  assert.equal(after.agentTemplates.length, roster.length);
  const updated = agentDirectory([], after.agentTemplates);
  for (const a of directory) {
    const agent = updated.find((b) => b.id === a.id);
    assert.equal(agent.handle, a.handle);
    assert.equal(agent.name, "Edited " + a.templateId);
    assert.equal(agent.purpose, "Custom " + a.handle);
    assert.deepEqual(
      explicitAgents(
        "<@U123>",
        [],
        { agentIds: { [a.id]: "U123" } },
        after.agentTemplates,
      ),
      [a.id],
    );
  }
  await f.doCommand("message.post", { channel: "engineering", body: "/brief" });
  assert.equal(
    (await state()).messages.find((m) => m.chief).author,
    "Edited chief",
  );
});

test("workflow chat pins names, models, efforts and Git skills before a later edit", async (t) => {
  const calls = [],
    queue = [];
  const env = {
    WORK: {
      async sendBatch(batch) {
        queue.push(...batch);
      },
    },
    AI: {
      async run(model, input) {
        calls.push({ model, input });
        return input.input
          ? {
              output: [
                {
                  type: "message",
                  content: [{ type: "output_text", text: "Ready." }],
                },
              ],
            }
          : { choices: [{ message: { content: "Reviewed." } }] };
      },
    },
  };
  const f = await fixture(env);
  t.after(f.close);
  const { performWork } = await import("../server/background.js");
  const state = async () => (await readState(f.storage)).state;
  const roster = (await state()).agentTemplates;
  for (const [role, model, effort] of [
    ["release", "@cf/openai/gpt-oss-120b", "high"],
    ["security", "@cf/zai-org/glm-5.3", "max"],
  ]) {
    const template = {
      ...roster.find((t) => t.id === role),
      model,
      effort,
      name: "Pinned " + role,
      systemPrompt: "Use the " + role + " checklist.",
      skills: [roster[1].skills[0]],
    };
    await f.doCommand("template.save", template);
    const root = await f.doCommand("message.post", {
      channel: "engineering",
      body: "@" + role + " What should we check?",
    });
    await f.doCommand("template.save", {
      ...template,
      revision: 2,
      name: "Later " + role,
      systemPrompt: "Later instructions",
    });
    await performWork(env, f.storage, queue.shift().body.key, {
      storage: f.root,
      origin: f.origin,
    });
    const call = calls.shift();
    assert.equal(call.model, model);
    assert.equal(
      call.input.reasoning?.effort || call.input.reasoning_effort,
      effort,
    );
    const prompt = (call.input.messages || call.input.input)[0].content;
    assert.ok(prompt.includes(template.systemPrompt));
    assert.match(prompt, /# Verify Local/);
    assert.doesNotMatch(prompt, /Later instructions/);
    const reply = (await state()).messages.find((m) => m.parent === root.id);
    assert.equal(reply.author, template.name);
    assert.equal(reply.agent, role);
    assert.equal(reply.body, role === "security" ? "Reviewed." : "Ready.");
  }
});

test("delivery uses saved builder, reviewer and release templates, retaining the approved monitoring rules", async (t) => {
  const calls = [],
    base = deliveryModel();
  const f = await fixture({
    AI: {
      async run(model, input) {
        calls.push({ model, system: input.messages[0].content });
        return base.run(model, input);
      },
    },
  });
  t.after(f.close);
  const state = async () => (await readState(f.storage)).state;
  const roster = (await state()).agentTemplates;
  const model = "@cf/qwen/qwen2.5-coder-32b-instruct";
  for (const id of [
    "design",
    "prototyper",
    "engineer",
    "security",
    "design-review",
    "qa",
    "release",
  ]) {
    await f.doCommand("template.save", {
      ...roster.find((t) => t.id === id),
      model,
      harness: "Hosted",
      name: "Custom " + id,
      systemPrompt:
        id === "release"
          ? "Take 5 samples. Alert if downloads > 0."
          : "Pinned instructions for " + id + ".",
    });
  }
  await f.doCommand("repo.create", { name: "product" });
  await f.doCommand("message.post", {
    channel: "engineering",
    body: "/issue Add a readiness marker",
  });
  const before = await state(),
    flow = before.issues[0].flow;
  assert.equal(flow.phase, "approval");
  assert.equal(calls.length, 6);
  for (const run of before.runs) {
    assert.equal(run.template.revision, 2);
    if (run.build) assert.equal(templateHandle(run.template), run.role);
    assert.ok(
      calls.some(
        (c) =>
          c.model === model &&
          c.system.includes("Pinned instructions for " + run.template.id + "."),
      ),
    );
  }
  assert.ok(before.messages.some((m) => m.author === "Custom engineer"));
  await f.doCommand("message.react", {
    id: flow.approvalMessage,
    emoji: "lgtm",
    on: true,
  });
  const published = await state();
  assert.equal(published.issues[0].flow.phase, "monitoring");
  assert.equal(calls.length, 6);
  assert.ok(published.messages.some((m) => m.author === "Custom release"));
  for (const role of ["release", "monitor"])
    assert.equal(
      published.runs.find((r) => r.role === role).template.name,
      "Custom release",
    );
  await f.doCommand("template.save", {
    ...published.agentTemplates.find((t) => t.id === "release"),
    systemPrompt: "Take 3 samples.",
  });
  const { releaseDownload } = await import("../server/evidence.js");
  await releaseDownload(f.storage, published.releases[0].id);
  const { result } = await transact(f.storage, null, (s) => {
    const job = s.work.find(
      (w) => w.status === "queued" && w.run === s.issues[0].flow.monitor,
    );
    job.notBefore = 0;
    return job.key;
  });
  const { performWork } = await import("../server/background.js");
  await performWork({}, f.storage, result, {
    storage: f.root,
    origin: f.origin,
  });
  assert.match((await state()).issues[0].flow.error, /downloads 1/);
});

test("a local specialist answers chat and reviews the exact candidate without task credentials or chief actions", async (t) => {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  const state = async () => (await readState(f.storage)).state;
  await f.doCommand("board.workflow", { lanes: (await f.api("/api/state")).value.state.lanes.map(l =>
    l.id === "design" ? { ...l, templates: ["prototyper"] } :
    l.id === "build" ? { ...l, templates: ["developer"] } : l) });
  const p = await f.doCommand("provider.create", {
    name: "Review station",
    harness: "Claude Code",
  });
  const cred = credentials(p.token, "rdp");
  const claim = () =>
    providerWork(f.storage, cred, "claim", {
      protocol: 5,
      models: [{ harness: "Claude Code", model: "sonnet", efforts: ["high"] }],
      mcpServers: ["audit"],
    });
  const finish = async (job, result) => {
    assert.equal(job.gitToken, undefined);
    assert.equal(job.agentToken, undefined);
    assert.equal(job.template.id, "security");
    assert.equal(job.runtime.model, "sonnet");
    assert.match(job.systemInstructions, /Custom checklist/);
    const response = await f.api(
      "/api/provider/finish",
      {
        run: job.id,
        lease: job.lease,
        answer: JSON.stringify(result),
      },
      { Authorization: "Bearer " + p.token },
    );
    assert.equal(response.status, 200, response.value.error);
  };
  await claim();
  const roster = (await state()).agentTemplates;
  await f.doCommand("template.save", {
    ...roster.find((t) => t.id === "security"),
    systemPrompt: "Custom checklist",
    providerId: p.id,
    harness: "Claude Code",
    model: "sonnet",
    effort: "high",
    mcpServers: ["audit"],
  });
  await f.doCommand("message.post", {
    channel: "engineering",
    body: "@security Are we ready?",
  });
  await finish((await claim()).job, {
    reply: "Check access.",
    actions: [{ type: "repo.create", args: { name: "oops" } }],
  });
  assert.equal((await state()).messages[0].body, "Check access.");
  assert.ok(!(await state()).repos.some((r) => r.id === "oops"));
  await f.doCommand("repo.create", { name: "product" });
  await f.doCommand("template.save", {
    ...roster.find((t) => t.id === "developer"),
    autoRoute: false,
  });
  await f.doCommand("message.post", {
    channel: "engineering",
    body: "/issue Add a readiness marker",
  });
  const flow = (await state()).issues[0].flow;
  assert.equal(flow.phase, "reviewing");
  const review = (await claim()).job;
  assert.equal(JSON.parse(review.prompt).head, flow.candidate.head);
  assert.ok(JSON.parse(review.prompt).issueDetails.artifacts.length);
  await f.doCommand("session.steer", {
    id: flow.reviews.security,
    text: "Check access again",
  });
  await finish(review, { summary: "Stale", verdict: "pass", findings: [] });
  assert.equal((await state()).issues[0].flow.phase, "reviewing");
  const retry = (await claim()).job;
  assert.deepEqual(JSON.parse(retry.prompt).steering, ["Check access again"]);
  await finish(retry, {
    summary: "Access missing",
    verdict: "changes_requested",
    findings: ["Add access checks"],
  });
  const after = await state();
  assert.equal(after.issues[0].flow.phase, "changes");
  assert.equal(
    after.runs.find((r) => r.role === "security").summary,
    "Access missing",
  );
});

test("hosted chief uses the selected Workers AI model, effort and output format", async (t) => {
  const calls = [];
  const f = await fixture({
    AI: {
      async run(model, input) {
        calls.push({ model, input });
        const text = JSON.stringify({ reply: "From " + model, actions: [] });
        return model.includes("gpt-oss")
          ? {
              output: [
                { type: "reasoning" },
                { type: "message", content: [{ type: "output_text", text }] },
              ],
            }
          : { choices: [{ message: { content: text } }] };
      },
    },
  });
  t.after(f.close);
  for (const [model, effort] of [
    ["@cf/openai/gpt-oss-120b", "high"],
    ["@cf/zai-org/glm-5.3", "max"],
  ]) {
    const chief = (await f.api("/api/state")).value.state.agentTemplates[0];
    await f.doCommand("template.save", { ...chief, model, effort });
    const root = await f.doCommand("message.post", {
      channel: "engineering",
      body: "@chief What is next?",
    });
    const reply = (await readState(f.storage)).state.messages.find(
      (m) => m.parent === root.id,
    );
    assert.equal(reply.body, "From " + model);
    const call = calls.shift();
    assert.equal(call.model, model);
    if (model.includes("gpt-oss")) {
      assert.equal(call.input.reasoning.effort, effort);
      assert.ok(call.input.input[0].content.includes(chief.systemPrompt));
      assert.equal(
        JSON.parse(call.input.input[1].content).channel,
        "engineering",
      );
    } else {
      assert.equal(call.input.reasoning_effort, effort);
      assert.ok(
        call.input.response_format.json_schema.schema.properties.actions,
      );
    }
  }
  const vertex = await fixture({ HOSTED_MODEL: "gemini-example" });
  t.after(vertex.close);
  const data = (await vertex.api("/api/state")).value.state;
  assert.deepEqual(templateOptions(data, starterTemplates[0]).models, [
    "gemini-example",
  ]);
  const invalid = await vertex.api("/api/command", {
    ...starterTemplates[0],
    type: "template.save",
    requestId: crypto.randomUUID(),
    model: "gemini-invented",
  });
  assert.equal(invalid.status, 400);
  await vertex.doCommand("template.save", {
    ...starterTemplates[0],
    model: "gemini-example",
  });
});

test("a linked chief plans multiple turns without Git access, preserves its revision and rechecks permissions", async (t) => {
  let hosted = 0;
  const f = await fixture({
    AI: {
      async run() {
        hosted++;
        throw Error("Unexpected hosted inference");
      },
    },
  });
  t.after(f.close);
  const harness = "Codex CLI";
  const p = await f.doCommand("provider.create", { name: "Planner", harness });
  const other = await f.doCommand("provider.create", {
    name: "Other",
    harness,
  });
  const caps = {
    protocol: 5,
    models: [{ harness, model: "test-model", efforts: ["xhigh"] }],
  };
  const api = (action, body, provider = p) =>
    f.api("/api/provider/" + action, body, {
      Authorization: "Bearer " + provider.token,
    });
  await api("claim", caps);
  const draft = {
    ...starterTemplates[0],
    harness,
    providerId: p.id,
    model: "test-model",
    effort: "xhigh",
  };
  await f.doCommand("template.save", draft);
  const ask = () =>
    f.doCommand("message.post", {
      channel: "engineering",
      body: "@chief Check workspace activity",
    });
  const root = await ask();
  const claim = async () => (await api("claim", caps)).value.job;
  assert.equal((await api("claim", caps, other)).value.job, null);
  assert.equal((await api("claim", { ...caps, protocol: 4 })).value.job, null);
  assert.equal((await api("claim", { ...caps, models: [] })).value.job, null);
  const job = await claim();
  assert.equal(job.id, "chief-" + root.id);
  assert.equal(job.role, "chief");
  assert.ok(!job.gitToken && !job.repo);
  assert.ok(job.systemInstructions.includes(draft.systemPrompt));
  assert.equal(
    JSON.parse(job.prompt).request,
    "@chief Check workspace activity",
  );
  assert.equal(await claim(), null);
  const lease = { run: job.id, lease: job.lease };
  assert.equal((await api("heartbeat", lease)).status, 200);
  const state = async () => (await f.api("/api/state")).value.state;
  const session = (await state()).chiefSessions[0];
  assert.equal(session.status, "Running");
  assert.equal(session.harness, harness);
  assert.deepEqual(session.runtime, {
    provider: "Planner",
    model: draft.model,
    effort: "xhigh",
  });
  assert.ok(!JSON.stringify(session).includes(job.lease));
  await f.doCommand("template.save", {
    ...draft,
    revision: 2,
    systemPrompt: "New prompt",
  });
  const request = {
    ...lease,
    answer: JSON.stringify({
      actions: [{ type: "workspace.activity", args: {} }],
      reply: "",
    }),
  };
  assert.equal((await api("finish", request, other)).status, 409);
  assert.equal((await api("finish", request)).status, 200);
  const next = await claim();
  assert.equal(next.template.revision, 2);
  assert.equal(
    JSON.parse(next.prompt).previousResults[0].type,
    "workspace.activity",
  );
  assert.notEqual(next.lease, job.lease);
  assert.equal((await api("finish", request)).status, 200);
  const finish = {
    run: next.id,
    lease: next.lease,
    answer: JSON.stringify({ actions: [], reply: "Local answer" }),
  };
  assert.equal((await api("finish", finish)).status, 200);
  assert.equal((await api("finish", finish)).status, 200);
  const done = await state();
  assert.equal(done.chiefSessions[0].status, "Completed");
  assert.deepEqual(
    done.messages.filter((m) => m.parent === root.id).map((m) => m.body),
    ["Local answer"],
  );
  await ask();
  const last = await claim();
  assert.equal(last.template.revision, 3);
  await editAuth({ storage: f.root }, (s) => {
    s.memberships.find((m) => m.workspaceId === f.tenant).role = "viewer";
    return {};
  });
  await api("finish", {
    run: last.id,
    lease: last.lease,
    answer: JSON.stringify({
      actions: [{ type: "channel.create", args: { name: "unauthorized" } }],
      reply: "",
    }),
  });
  const final = await state();
  assert.equal(final.chiefSessions[0].status, "Failed");
  assert.ok(!final.channels.some((c) => c.name === "unauthorized"));
  assert.equal(hosted, 0);
});

test("a local chief rejects expired leases, times out and releases the next channel request", async (t) => {
  const jobs = [];
  const env = {
    WORK: {
      async sendBatch(batch) {
        jobs.push(...batch);
      },
    },
  };
  const f = await fixture(env);
  t.after(f.close);
  const { performWork, wake } = await import("../server/background.js");
  const perform = (key) =>
    performWork(env, f.storage, key, { storage: f.root, origin: f.origin });
  const harness = "Claude Code";
  const p = await f.doCommand("provider.create", { name: "Remote", harness });
  const cred = credentials(p.token, "rdp");
  const claim = () => providerWork(f.storage, cred, "claim", { protocol: 5 });
  await claim();
  await f.doCommand("template.save", { ...starterTemplates[0], harness });
  const ask = (body) =>
    f.doCommand("message.post", { channel: "engineering", body });
  const first = await ask("@chief Summarize changes");
  const key = "chief-" + first.id;
  assert.equal(jobs.shift().body.key, key);
  await perform(key);
  await wake(env, f.storage);
  const timeout = jobs.shift();
  assert.equal(timeout.body.key, key);
  assert.ok(timeout.delaySeconds > 0);
  const second = await ask("/brief");
  assert.equal(jobs.length, 0);
  const { job } = await claim();
  await transact(f.storage, null, (s) => {
    s.work.find((w) => w.key === key).planner.expires = 0;
    return {};
  });
  const fresh = (await claim()).job;
  assert.notEqual(fresh.lease, job.lease);
  await assert.rejects(
    providerWork(f.storage, cred, "finish", {
      run: key,
      lease: job.lease,
      answer: '{"actions":[]}',
    }),
    /expired/,
  );
  await transact(f.storage, null, (s) => {
    s.work.find((w) => w.key === key).notBefore = Date.now() - 1;
    return {};
  });
  await perform(key);
  await wake(env, f.storage);
  assert.equal(jobs.shift().body.key, "chief-" + second.id);
  await perform("chief-" + second.id);
  const { state } = await readState(f.storage);
  assert.match(
    state.messages.find((m) => m.parent === first.id).body,
    /timed out/,
  );
  assert.ok(state.messages.some((m) => m.parent === second.id && m.chief));
  assert.ok(!state.work.some((w) => w.planner));
});

test("the downloadable provider runs an Ollama chief without a repository", async (t) => {
  const calls = [];
  const ollama = await server(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    calls.push(JSON.parse(raw));
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        response: JSON.stringify({ reply: "Plan ready", actions: [] }),
      }),
    );
  });
  t.after(ollama.close);
  const f = await fixture();
  t.after(f.close);
  const harness = "Ollama",
    model = "planner:8b";
  const p = await f.doCommand("provider.create", {
    name: "Local Ollama",
    harness,
  });
  const models = [{ harness, model, efforts: ["high"] }];
  await providerWork(f.storage, credentials(p.token, "rdp"), "claim", {
    protocol: 5,
    models,
  });
  await f.doCommand("template.save", {
    ...starterTemplates[0],
    harness,
    providerId: p.id,
    model,
    effort: "high",
  });
  const root = await f.doCommand("message.post", {
    channel: "engineering",
    body: "@chief Summarize the channel",
  });
  const child = startProvider({
    env: {
      ...process.env,
      BITBAY_URL: f.origin,
      BITBAY_TOKEN: p.token,
      BITBAY_CAPABILITIES: JSON.stringify(models),
      OLLAMA_HOST: ollama.origin,
    },
    stdio: "ignore",
  });
  t.after(() => child.kill());
  let reply;
  for (let i = 0; i < 100 && !reply; i++) {
    await delay(40);
    reply = (await readState(f.storage)).state.messages.find(
      (m) => m.parent === root.id,
    );
  }
  assert.equal(reply?.body, "Plan ready");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, model);
  assert.equal(calls[0].think, "high");
  assert.equal(calls[0].format, "json");
  assert.ok(calls[0].system.includes(starterTemplates[0].systemPrompt));
});

test("fresh and demo workspaces get isolated, pinned starter skills on first use", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const demo = tenantStorage(f.root, "demo-" + "a".repeat(64));
  demo.demoTime = Date.now();
  for (const storage of [f.storage, demo]) {
    const { state } = await readState(storage);
    const library = state.repos.find((r) => r.skillLibrary);
    assert.equal(library.id, "skills");
    assert.equal(await storage.get("workspace.json"), undefined);
    const [a, b] = await Promise.all(
      [1, 2].map(() => repoView(storage, library.id, "main")),
    );
    assert.equal(a.head, library.refs.main);
    assert.equal(a.head, b.head);
    assert.ok(a.files.includes("README.md"));
    assert.ok(!a.files.includes("src/index.js"));
    const current = (await readState(storage)).state;
    assert.equal(current.repos.filter((r) => r.skillLibrary).length, 1);
    assert.deepEqual(current.agentTemplates, state.agentTemplates);
    assert.equal(starterSkills.length, 20);
    assert.deepEqual(
      a.files.filter((path) => path.endsWith("/SKILL.md")),
      starterSkills.map((skill) => skill.path).sort(),
    );
    const db = new GitStore(storage, library.id);
    const files = await db.files(a.head);
    for (const skill of starterSkills) {
      assert.ok(skill.author && skill.tools && skill.description);
      assert.match(skill.source, /\/tree\/[a-f0-9]{40}\//);
      assert.equal(!!files[skill.id + "/UPSTREAM.md"], !!skill.license);
      assert.equal(!!files[skill.id + "/LICENSE"], !!skill.license);
      const { body } = await db.object(files[skill.path].oid);
      assert.ok(body.includes("name: " + skill.id));
      assert.ok(body.includes(skill.ref));
      assert.ok(body.length <= 16384);
      assert.equal(library.skillIndex.blobs[skill.path], files[skill.path].oid);
    }
    const defaults = {
      chief: ["to-spec", "to-tickets"],
      engineer: [
        "verify-local",
        "systematic-debugging",
        "verification-before-completion",
      ],
      design: ["impeccable", "accessibility"],
      prototyper: ["pixelcore", "webapp-testing"],
      developer: [],
      security: [],
      "design-review": [],
      qa: [],
      release: [],
    };
    for (const template of current.agentTemplates) {
      assert.deepEqual(
        template.skills.map((pin) => pin.path),
        defaults[template.id].map((name) => name + "/SKILL.md"),
      );
      const instructions = await templateInstructions(storage, template);
      for (const pin of template.skills) {
        const { body } = await db.object(files[pin.path].oid);
        assert.equal(pin.commit, a.head);
        assert.equal(pin.bytes, body.length);
        assert.ok(instructions.includes(body.toString()));
      }
    }
    if (!storage.demo)
      await f.doCommand("git.edit", {
        repo: library.id,
        path: "impeccable/SKILL.md",
        base: a.head,
        content: "Workspace-specific guidance",
        message: "Edit our copy",
      });
  }
  const { content } = await repoView(
    f.storage,
    "skills",
    "main",
    "impeccable/SKILL.md",
  );
  assert.equal(content, "Workspace-specific guidance");
});

test("upgrading a skills repo preserves custom folders, edits, deletions and pins", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const db = new GitStore(f.storage, "skills");
  const prior = blankState();
  const files = {};
  for (const [path, text] of Object.entries({
    "README.md": "Workspace index",
    "impeccable/SKILL.md": "Design guide with local edits",
    "code-review/SKILL.md": "Our own review",
    handoff: "This is a file",
    "dogfood/README.md": "Reserved for our QA team",
  }))
    files[path] = {
      mode: "100644",
      oid: await db.save("blob", Buffer.from(text)),
    };
  const old = await db.commit(files, null, "Team", "Customize library");
  prior.repos.push({
    id: "skills",
    name: "skills",
    skillLibrary: true,
    refs: { main: old, custom: old },
    keys: [],
    created: 1,
  });
  prior.agentTemplates = structuredClone(starterTemplates);
  prior.agentTemplates[2].skills = [
    {
      repo: "skills",
      path: "impeccable/SKILL.md",
      commit: old,
      blob: files["impeccable/SKILL.md"].oid,
      bytes: 29,
      enabled: false,
    },
  ];
  await f.storage.put("workspace.json", JSON.stringify(prior));
  const view = (await readState(f.storage)).state;
  const { main } = view.repos[0].refs;
  assert.notEqual(main, old);
  assert.deepEqual(
    await new Response((await f.storage.get("workspace.json")).body).json(),
    prior,
  );
  const [a, b] = await Promise.all(
    [1, 2].map(() => repoView(f.storage, "skills", "main")),
  );
  assert.equal(a.head, main);
  assert.equal(b.head, main);
  assert.deepEqual(
    a.commits.map((c) => c.oid),
    [main, old],
  );
  const updated = await db.files(main);
  for (const [path, file] of Object.entries(files))
    assert.deepEqual(updated[path], file);
  assert.ok(updated["systematic-debugging/SKILL.md"]);
  assert.ok(!updated["pixelcore/SKILL.md"]);
  assert.ok(!updated["code-review/LICENSE"]);
  assert.ok(!updated["handoff/SKILL.md"]);
  assert.ok(!updated["dogfood/SKILL.md"]);
  const { state, publishSkills } = await readState(f.storage);
  assert.equal(publishSkills, undefined);
  assert.deepEqual(state.agentTemplates, prior.agentTemplates);
  assert.equal(state.repos[0].refs.custom, old);
  const catalog = librarySkills(state.repos[0]);
  assert.ok(!catalog.some((s) => s.id === "code-review"));
  assert.ok(catalog.some((s) => s.id === "game-playtest"));
});

test("the whole catalog can stay pinned with only six guides enabled", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const current = async () =>
    (await readState(f.storage)).state.agentTemplates[1];
  const skills = starterSkills.map(({ path }, i) => ({
    repo: "skills",
    path,
    enabled: i >= 14,
  }));
  await f.doCommand("template.save", { ...(await current()), skills });
  const saved = await current();
  const instructions = await templateInstructions(f.storage, saved);
  assert.equal(saved.skills.length, 20);
  for (const [i, ref] of saved.skills.entries()) {
    assert.ok(ref.blob && ref.commit);
    assert.equal(instructions.includes("skills/" + ref.path + " @ "), i >= 14);
  }
  const tampered = saved.skills.map((s) => ({
    ...s,
    blob: "a".repeat(40),
    bytes: 1,
    enabled: false,
  }));
  await f.doCommand("template.save", { ...saved, skills: tampered });
  const disabled = await current();
  assert.deepEqual(
    disabled.skills,
    saved.skills.map((s) => ({ ...s, enabled: false })),
  );
  const invalid = await f.api("/api/command", {
    ...disabled,
    type: "template.save",
    skills: saved.skills.map((s, i) => (i === 0 ? { ...s, enabled: true } : s)),
    requestId: crypto.randomUUID(),
  });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await current(), disabled);
});

test("adding a library preserves an existing skills project and saved template selections", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const prior = blankState();
  prior.agentTemplates = structuredClone(starterTemplates);
  prior.agentTemplates[1].revision = 3;
  prior.agentTemplates[1].systemPrompt = "Keep our prompt.";
  prior.repos.push({
    id: "skills",
    name: "skills",
    refs: {},
    keys: [],
    created: 1,
  });
  await f.storage.put("workspace.json", JSON.stringify(prior));
  const { state } = (await f.api("/api/state")).value;
  assert.deepEqual(state.agentTemplates, prior.agentTemplates);
  assert.equal(state.repos.find((r) => r.skillLibrary).id, "bitbay-skills");
  assert.ok(
    (await repoView(f.storage, "skills", "main")).files.includes(
      "src/index.js",
    ),
  );
  assert.ok(
    (await repoView(f.storage, "bitbay-skills", "main")).files.includes(
      "pixelcore/SKILL.md",
    ),
  );
  assert.deepEqual(
    (await readState(f.storage)).state.agentTemplates,
    prior.agentTemplates,
  );
});

test("automatic delivery waits for a project when only the skills library exists", async (t) => {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  await f.doCommand("issue.create", {
    title: "Check service",
    automate: true,
    builderTemplate: "engineer",
  });
  const waiting = (await readState(f.storage)).state;
  assert.equal(waiting.issues[0].flow.phase, "waiting");
  assert.equal(waiting.runs.length, 0);
  assert.equal(waiting.issues[0].lane, "design");
  await f.doCommand("repo.create", { name: "service" });
  const { state } = await readState(f.storage);
  assert.equal(state.runs[0].repo, "service");
  assert.match(
    await templateInstructions(f.storage, state.runs[0].template),
    /# Verify Local/,
  );
});

test("disabling skills keeps pins, skips their instructions and leaves queued sessions intact", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const snapshot = async () => (await f.api("/api/state")).value.state;
  const engineer = async () =>
    (await snapshot()).agentTemplates.find((t) => t.id === "engineer");
  const original = await engineer();
  const pin = original.skills[0];
  await f.doCommand("repo.create", { name: "service" });
  const issue = await f.doCommand("issue.create", { title: "Check retries" });
  const queued = await f.doCommand("agent.delegate", {
    repo: "service",
    issue: issue.id,
    templateIds: [original.id],
  });
  const edit = await f.doCommand("git.edit", {
    repo: pin.repo,
    path: pin.path,
    base: pin.commit,
    message: "Change the playbook",
    content: "Updated guidance",
  });
  const disabled = { ...pin, enabled: false };
  const second = { repo: pin.repo, path: "pixelcore/SKILL.md", commit: "main" };
  await f.doCommand("template.save", {
    ...original,
    skills: [disabled, second],
  });
  const switched = await engineer();
  assert.deepEqual(switched.skills[0], disabled);
  const instructions = await templateInstructions(f.storage, switched);
  assert.match(instructions, /# Pixelcore/);
  assert.doesNotMatch(instructions, /Verify Local|Updated guidance/);
  const provider = await f.doCommand("provider.create", {
    name: "Dev",
    harness: original.harness,
  });
  const { job } = await providerWork(
    f.storage,
    credentials(provider.token, "rdp"),
    "claim",
    { protocol: 5, models: [], mcpServers: [] },
  );
  assert.equal(job.id, queued.id);
  assert.match(job.systemInstructions, /# Verify Local/);
  assert.doesNotMatch(job.systemInstructions, /Pixelcore|Updated guidance/);
  await f.doCommand("template.save", {
    ...switched,
    skills: [{ ...switched.skills[0], enabled: true }],
  });
  const restored = await engineer();
  assert.deepEqual(restored.skills, [pin]);
  await f.doCommand("template.save", {
    ...restored,
    skills: [{ ...pin, commit: "main" }],
  });
  assert.equal((await engineer()).skills[0].commit, edit.head);
  assert.match(
    await templateInstructions(f.storage, await engineer()),
    /Updated guidance/,
  );
  for (const skills of [
    [{ ...pin, enabled: "false" }],
    [pin, disabled],
    Array(7).fill(pin),
  ]) {
    const invalid = await f.api("/api/command", {
      ...(await engineer()),
      type: "template.save",
      skills,
      requestId: crypto.randomUUID(),
    });
    assert.equal(invalid.status, 400);
  }
});

test("a partial library write retries safely and a disabled custom guide stays out of the chief's prompt", async (t) => {
  const calls = [];
  const f = await fixture({
    AI: {
      async run(model, input) {
        calls.push(input.messages[0].content);
        return { response: { reply: "Ready", actions: [] } };
      },
    },
  });
  t.after(f.close);
  let interrupted = false;
  const storage = {
    ...f.storage,
    async put(key, ...args) {
      if (!interrupted && key.startsWith("git/skills/")) {
        interrupted = true;
        throw Error("Interrupted");
      }
      return f.storage.put(key, ...args);
    },
  };
  await assert.rejects(
    transact(storage, "first", () => true),
    /Interrupted/,
  );
  assert.equal(await f.storage.get("workspace.json"), undefined);
  const { state } = await transact(storage, "first", () => true);
  const library = state.repos.find((r) => r.skillLibrary);
  const path = "review/SKILL.md";
  await f.doCommand("git.edit", {
    repo: library.id,
    path,
    base: library.refs.main,
    message: "Add review skill",
    content: "Private review checklist",
  });
  const [chief, engineer] = state.agentTemplates;
  const custom = { repo: library.id, path, commit: "main", enabled: false };
  await f.doCommand("template.save", {
    ...chief,
    skills: [...engineer.skills, custom],
  });
  await f.doCommand("message.post", {
    channel: "engineering",
    body: "@chief What is next?",
  });
  assert.match(calls[0], /# Verify Local/);
  assert.doesNotMatch(calls[0], /Private review checklist/);
  const saved = (await readState(storage)).state.agentTemplates[0];
  assert.equal(saved.skills.at(-1).enabled, false);
  await f.doCommand("template.save", {
    ...saved,
    skills: [{ ...saved.skills.at(-1), enabled: true }],
  });
  await f.doCommand("message.post", {
    channel: "engineering",
    body: "@chief How should we review?",
  });
  assert.match(calls[1], /Private review checklist/);
  assert.doesNotMatch(calls[1], /# Verify Local/);
});

test("Git skills pin to an immutable commit and template claims enforce provider, model, effort and MCP", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const snapshot = async () => (await f.api("/api/state")).value.state;
  const roster = (await snapshot()).agentTemplates;
  assert.deepEqual(
    roster.map((x) => x.id),
    ["chief", "engineer", "design", "prototyper", "developer", "security", "design-review", "qa", "release"],
  );
  await f.doCommand("repo.create", { name: "playbook" });
  const repo = await repoView(f.storage, "playbook", "main");
  const skill = await f.doCommand("git.edit", {
    repo: "playbook",
    base: repo.head,
    path: "skills/design/SKILL.md",
    message: "Pin design guidance",
    content: "# Design\nReview keyboard navigation.",
  });
  const p = await f.doCommand("provider.create", {
    name: "Design laptop",
    harness: "Claude Code",
  });
  const other = await f.doCommand("provider.create", {
    name: "Other laptop",
    harness: "Claude Code",
  });
  const caps = {
    protocol: 4,
    mcpServers: ["design-kit"],
    models: [{ harness: "Claude Code", model: "sonnet", efforts: ["high"] }],
  };
  const claim = (provider, args) =>
    providerWork(f.storage, credentials(provider.token, "rdp"), "claim", args);
  await claim(p, caps);
  const draft = {
    ...roster.find((t) => t.id === "design"),
    providerId: p.id,
    model: "sonnet",
    effort: "high",
    mcpServers: ["design-kit"],
    skills: [
      { repo: "playbook", path: "skills/design/SKILL.md", commit: "main" },
    ],
  };
  await f.doCommand("template.save", draft);
  let design = (await snapshot()).agentTemplates.find((t) => t.id === "design");
  assert.equal(design.skills[0].commit, skill.head);
  assert.equal(design.revision, 2);
  await assert.rejects(
    command(
      f.storage,
      { id: "operator", role: "operator" },
      { ...design, type: "template.save", requestId: crypto.randomUUID() },
    ),
    /Admin access/,
  );
  assert.equal(
    (
      await f.api("/api/command", {
        ...draft,
        type: "template.save",
        requestId: crypto.randomUUID(),
      })
    ).status,
    409,
  );
  const issue = await f.doCommand("issue.create", {
    title: "Review keyboard use",
    lane: "design",
  });
  const request = {
    type: "agent.delegate",
    requestId: crypto.randomUUID(),
    issue: issue.id,
    repo: "playbook",
  };
  const first = await f.api("/api/command", request);
  assert.equal(first.status, 200, first.value.error);
  const ids = first.value.result.runs;
  assert.equal(ids.length, 2);
  assert.deepEqual(
    (await f.api("/api/command", request)).value.result.runs,
    ids,
  );
  await f.doCommand("git.edit", {
    repo: "playbook",
    base: skill.head,
    path: "skills/design/SKILL.md",
    message: "Revise",
    content: "Later guidelines",
  });
  await f.doCommand("template.save", {
    ...design,
    systemPrompt: "Later system prompt",
    skills: [{ ...design.skills[0], commit: "main" }],
  });
  for (const [provider, args] of [
    [other, caps],
    [p, { ...caps, protocol: 3 }],
    [p, { ...caps, models: [] }],
    [
      p,
      {
        ...caps,
        models: [{ harness: "Claude Code", model: "sonnet", efforts: ["low"] }],
      },
    ],
    [p, { ...caps, mcpServers: [] }],
  ])
    assert.equal((await claim(provider, args)).job, null);
  const { job } = await claim(p, caps);
  assert.equal(job.id, ids[0]);
  assert.equal(job.template.revision, 2);
  assert.match(job.systemInstructions, /Review keyboard navigation/);
  assert.doesNotMatch(job.systemInstructions, /Later/);
  await f.doCommand("session.steer", { id: job.id, text: "Check focus order" });
  const finish = {
    run: job.id,
    lease: job.lease,
    summary: "Keyboard review complete",
  };
  const pending = await providerWork(
    f.storage,
    credentials(p.token, "rdp"),
    "finish",
    finish,
  );
  assert.equal(pending.instructions[0].text, "Check focus order");
  assert.equal(
    (
      await providerWork(f.storage, credentials(p.token, "rdp"), "finish", {
        ...finish,
        applied: [pending.instructions[0].id],
      })
    ).status,
    "Completed",
  );
  const state = await snapshot();
  assert.equal(state.runs.length, 2);
  assert.equal(state.issues[0].flow, undefined);
  const peer = await fixture();
  t.after(peer.close);
  const forbidden = await peer.api("/api/command", {
    ...draft,
    id: undefined,
    name: "Cross tenant",
    revision: undefined,
    type: "template.save",
    requestId: crypto.randomUUID(),
  });
  assert.equal(forbidden.status, 404);
});

test("a chief delegates multiple templates and reports each result to the originating thread", async (t) => {
  const calls = [];
  const reviewModel = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
  let issueId;
  const f = await fixture({
    AI: {
      async run(model, input) {
        calls.push({ model, system: input.messages[0].content });
        const schema = input.response_format.json_schema.properties;
        if (schema.actions) {
          const context = JSON.parse(input.messages[1].content);
          assert.equal(
            context.workspace.agentTemplates.find((t) => t.id === "design")
              .harness,
            "Hosted",
          );
          return {
            response: {
              reply: "",
              actions: [
                {
                  type: "agent.delegate",
                  args: {
                    issue: issueId,
                    repo: "product",
                    templateIds: ["design", "prototyper"],
                    prompt: "Assess the onboarding change",
                  },
                },
              ],
            },
          };
        }
        if (schema.files)
          return {
            response: {
              summary: "Added a prototype",
              files: [
                { path: "prototype.txt", content: "Navigation prototype" },
              ],
            },
          };
        return {
          response: {
            summary: "Keyboard review complete",
            findings: ["The first tab stop is reachable."],
          },
        };
      },
    },
  });
  t.after(f.close);
  const roster = (await f.api("/api/state")).value.state.agentTemplates;
  await f.doCommand("repo.create", { name: "product" });
  for (const id of ["chief", "design", "prototyper"]) {
    await f.doCommand("template.save", {
      ...roster.find((t) => t.id === id),
      harness: "Hosted",
      model: reviewModel,
      systemPrompt: "Distinct " + id + " instructions",
    });
  }
  issueId = (
    await f.doCommand("issue.create", { title: "Review the onboarding flow" })
  ).id;
  const initial = (await repoView(f.storage, "product", "main")).head;
  const root = await f.doCommand("message.post", {
    channel: "engineering",
    body: "@chief Ask design and prototyping to assess onboarding.",
  });
  const s = (await readState(f.storage)).state;
  const advice = s.runs.find((r) => r.template.id === "design"),
    build = s.runs.find((r) => r.template.id === "prototyper");
  assert.equal(advice.status, "Completed");
  assert.ok(advice.artifacts.some((x) => x.name === "consultation.md"));
  assert.equal(build.status, "Review");
  assert.equal(s.repos[0].refs[build.branch], build.head);
  assert.equal(s.repos[0].refs.main, initial);
  assert.deepEqual(
    new Set(
      s.messages
        .find((m) => m.parent === root.id && m.chief)
        .actions.map((a) => a.id),
    ),
    new Set([advice.id, build.id]),
  );
  assert.equal(
    s.messages.filter((m) => m.parent === root.id && m.card?.run).length,
    2,
  );
  for (const id of ["chief", "design", "prototyper"])
    assert.ok(
      calls.some(
        (call) =>
          call.model === reviewModel &&
          call.system.includes("Distinct " + id + " instructions"),
      ),
    );
  assert.equal(
    (await f.api("/api/state")).value.state.chiefSessions[0].template.revision,
    2,
  );
});

test("delivery can use a template builder and workflow hints can be overridden without changing the approval gates", async (t) => {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  const state = async () => (await f.api("/api/state")).value.state;
  const initial = await state();
  await f.doCommand("repo.create", { name: "delivery" });
  await f.doCommand("template.save", {
    ...initial.agentTemplates.find((t) => t.id === "engineer"),
    harness: "Hosted",
  });
  await f.doCommand("board.workflow", {
    lanes: initial.lanes.map((l) =>
      l.id === "build" ? { ...l, templates: ["design"] } : l,
    ),
  });
  const i = await f.doCommand("issue.create", {
    title: "Create readiness marker",
    lane: "build",
  });
  const delegate = await f.doCommand("agent.delegate", {
    issue: i.id,
    repo: "delivery",
    templateIds: ["prototyper"],
  });
  await f.doCommand("delivery.start", {
    id: i.id,
    repo: "delivery",
    builderTemplate: "engineer",
  });
  const s = await state(),
    issue = s.issues.find((x) => x.id === i.id),
    builder = s.runs.find((r) => r.id === issue.flow.builder);
  assert.equal(issue.flow.phase, "approval");
  assert.equal(builder.template.id, "engineer");
  assert.equal(builder.template.revision, 2);
  assert.equal(Object.keys(issue.flow.reviews).length, 3);
  assert.equal(
    s.runs.find((x) => x.id === delegate.id).template.id,
    "prototyper",
  );
  assert.equal(
    (
      await f.api("/api/command", {
        type: "run.merge",
        id: delegate.id,
        requestId: crypto.randomUUID(),
      })
    ).status,
    409,
  );
  await f.doCommand("run.cancel", { id: delegate.id });
  assert.equal((await state()).issues[0].flow.phase, "approval");
});

test(
  "downloadable native adapters apply the selected model, effort, system prompt and local MCP aliases",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture();
    t.after(f.close);
    const dir = await mkdtemp(path.join(os.tmpdir(), "bitbay-template-test-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeFile(
      path.join(dir, "design-tool"),
      "#!" + process.execPath + "\nprocess.stdout.write(process.env.TEST_DESIGN_VALUE === 'machine-only-value' ? 'ready' : 'missing');",
      { mode: 0o700 },
    );
    const config = path.join(dir, "tools.json");
    await writeFile(
      config,
      JSON.stringify({
        mcpServers: {
          design: {
            type: "stdio",
            command: "design-tool",
            args: ["--stdio"],
            env: { TEST_DESIGN_VALUE: "machine-only-value" },
          },
          unused: { type: "stdio", command: "unused-tool" },
        },
      }),
    );
    await f.doCommand("repo.create", { name: "app" });
    const issue = await f.doCommand("issue.create", {
      title: "Review focus affordances",
    });
    for (const [harness, bin] of [
      ["Claude Code", "claude"],
      ["Codex CLI", "codex"],
      ["Antigravity", "agy"],
    ]) {
      // Exercise each native command contract with a process that has no model account.
      const assertions =
        bin === "agy"
          ? `assert.equal(value("--model"),"fixture-model-high");assert.equal(value("--mode"),"plan");
       const event=JSON.parse(task);assert.equal(event.event,"user");assert.ok(event.message.content.includes("Read the focus rules"));
       console.log(JSON.stringify({event:"result",result:{status:"SUCCESS",response:"Configuration verified."}}));`
          : bin === "claude"
            ? `assert.equal(value("--effort"),"high");assert.equal(value("--permission-mode"),"plan");
       assert.ok(value("--append-system-prompt").includes("Read the focus rules"));
       assert.ok(args.includes("--strict-mcp-config"));const file=value("--mcp-config");
       assert.equal((statSync(file).mode & 0o777),0o600);
       const {mcpServers}=JSON.parse(readFileSync(file));assert.deepEqual(Object.keys(mcpServers),["design"]);
       assert.equal(mcpServers.design.env.TEST_DESIGN_VALUE,"machine-only-value");
       assert.equal(value("--output-format"),"stream-json");
       console.log(JSON.stringify({type:"assistant",message:{content:[{type:"thinking",thinking:"PRIVATE_REASONING_SENTINEL"}]}}));
       console.log(JSON.stringify({type:"result",result:"Configuration verified.",usage:{input_tokens:100,output_tokens:20,cache_read_input_tokens:10},total_cost_usd:0.025}));`
            : `assert.ok(args.includes("--ignore-user-config"));assert.equal(value("--sandbox"),"read-only");
       assert.ok(args.includes('model_reasoning_effort="high"'));assert.ok(args.some(s=>s.includes("developer_instructions=")&&s.includes("Read the focus rules")));
       assert.equal(process.env.TEST_DESIGN_VALUE,undefined);
       const setting=key=>JSON.parse(args.find(a=>a.startsWith(key+"=")).slice(key.length+1));
       const run=require("node:child_process").execFileSync(setting("mcp_servers.design.command"),setting("mcp_servers.design.args"),{encoding:"utf8"});
       assert.equal(run,"ready");
       assert.ok(!args.some(s=>s.includes("unused-tool") || s.includes("machine-only-value")));
       assert.ok(args.includes("--json"));
       console.log(JSON.stringify({type:"turn.started"}));
       console.log(JSON.stringify({type:"item.started",item:{type:"mcp_tool_call",tool:"ReadFile",arguments:"PRIVATE_REASONING_SENTINEL"}}));
       console.log(JSON.stringify({type:"item.completed",item:{type:"reasoning",text:"PRIVATE_REASONING_SENTINEL",summary:[{type:"summary_text",text:"Checked the focus rules."}]}}));
       console.log(JSON.stringify({type:"item.completed",item:{type:"mcp_tool_call",tool:"ReadFile",output:"PRIVATE_REASONING_SENTINEL"}}));
       console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:100,output_tokens:20,cached_input_tokens:10}}));
       writeFileSync(value("--output-last-message"),"Configuration verified.");`;
      await writeFile(
        path.join(dir, bin),
        "#!" +
          process.execPath +
          "\n" +
          `const assert=require("node:assert/strict"),{readFileSync,statSync,writeFileSync}=require("node:fs");
       const args=process.argv.slice(2),value=flag=>args[args.indexOf(flag)+1];assert.equal(value("--model"),${JSON.stringify(bin === "agy" ? "fixture-model-high" : "fixture-model")});
       assert.ok(!process.env.BITBAY_TOKEN);const task=readFileSync(0,"utf8");assert.ok(task.includes("focus affordances"));` +
          assertions,
        { mode: 0o700 },
      );
      const provider = await f.doCommand("provider.create", {
        name: bin + " workstation",
        harness,
      });
      await providerWork(f.storage, credentials(provider.token, "rdp"), "claim", {
        protocol: 5,
        models: [{ harness, model: "fixture-model", efforts: ["high"] }],
        mcpServers: bin === "agy" ? [] : ["design"],
      });
      const template = await f.doCommand("template.save", {
        name: bin + " design",
        kind: "advice",
        harness,
        providerId: provider.id,
        model: "fixture-model",
        effort: "high",
        systemPrompt: "Read the focus rules",
        mcpServers: bin === "agy" ? [] : ["design"],
      });
      const run = await f.doCommand("agent.delegate", {
        issue: issue.id,
        repo: "app",
        templateIds: [template.id],
      });
      const child = startProvider({
        env: {
          ...process.env,
          PATH: dir + path.delimiter + process.env.PATH,
          BITBAY_URL: f.origin,
          BITBAY_TOKEN: provider.token,
          BITBAY_MCP_CONFIG: config,
          BITBAY_CAPABILITIES: JSON.stringify([
            { harness, model: "fixture-model", efforts: ["high"] },
          ]),
        },
        stdio: "ignore",
      });
      try {
        let r;
        for (let i = 0; i < 150; i++) {
          r = (await readState(f.storage)).state.runs.find(
            (r) => r.id === run.id,
          );
          if (["Completed", "Failed"].includes(r.status)) break;
          await delay(70);
        }
        assert.equal(r.status, "Completed", r.summary);
        assert.equal(r.summary, "Configuration verified.");
        assert.equal(r.runtime.model, "fixture-model");
        assert.equal(r.runtime.effort, "high");
        if (bin === "codex") {
          assert.deepEqual(r.log.filter(e => e.kind?.includes(".") || e.kind === "summary").map(e => e.kind),
            ["turn.started", "tool.started", "summary", "tool.completed", "turn.completed"]);
          assert.ok(r.log.some(l => l.text.includes("Checked the focus rules.")));
        }
        if (bin !== "agy") {
          assert.equal(r.usage.inputTokens, bin === "claude" ? 110 : 100);
          assert.equal(r.usage.outputTokens, 20);
          assert.equal(r.usage.costUsd, bin === "claude" ? 0.025 : null);
          assert.equal(r.usage.calls, 1);
        }
        const exposed = JSON.stringify((await f.api("/api/state")).value);
        assert.ok(!exposed.includes("PRIVATE_REASONING_SENTINEL"));
        assert.ok(!exposed.includes("usageCheckpoint"));
        assert.ok(
          !exposed.includes("machine-only-value") &&
            !exposed.includes("unused-tool"),
        );
      } finally {
        child.kill();
      }
    }
  },
);

test("direct template mentions queue, steer and inspect a single session in its channel thread", async (t) => {
  const f = await fixture();
  t.after(f.close);
  await f.doCommand("repo.create", { name: "console" });
  const issue = await f.doCommand("issue.create", {
    title: "Inspect keyboard access",
  });
  const message = await f.doCommand("message.post", {
    channel: "engineering",
    body: "@template-design " + issue.id + " console review focus behavior",
  });
  let s = (await readState(f.storage)).state;
  assert.equal(s.runs.length, 1);
  assert.equal(s.runs[0].template.id, "design");
  const run = s.runs[0].id;
  await f.doCommand("message.post", {
    channel: "engineering",
    parent: message.id,
    body: "@template-design Include tab order",
  });
  await f.doCommand("message.post", {
    channel: "engineering",
    parent: message.id,
    body: "@template-design status?",
  });
  s = (await readState(f.storage)).state;
  assert.equal(s.runs.length, 1);
  assert.equal(s.runs[0].steers.length, 1);
  assert.match(s.runs[0].steers[0].text, /tab order/);
  assert.ok(
    s.messages.some(
      (m) =>
        m.card?.run === run &&
        m.parent === message.id &&
        m.body.startsWith("Queued ·"),
    ),
  );
  const record = (await f.api("/api/state")).value.state.agentTemplates.find(
    (t) => t.id === "design",
  );
  await f.doCommand("template.save", { ...record, name: "Accessibility" });
  assert.equal(
    (await f.api("/api/state")).value.state.agentTemplates.find(
      (t) => t.id === "design",
    ).handle,
    "template-design",
  );
});

test("plain-language chief delegation creates real sessions for the named agents and stage suggestions", async (t) => {
  const f = await fixture({
    AI: {
      async run() {
        return {
          response: { reply: "The work has been delegated.", actions: [] },
        };
      },
    },
  });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "console-web" });
  const issue = await f.doCommand("issue.create", {
    title: "Assess onboarding",
    lane: "design",
  });
  const send = (body) =>
    f.doCommand("message.post", { channel: "engineering", body });
  const explicit = await send(
    "@chief Have the Design reviewer and Prototyper assess " +
      issue.id +
      " in console-web.",
  );
  const stage = await send(
    "@chief Please delegate " +
      issue.id +
      " in console-web to both templates suggested for its Design stage.",
  );
  const incomplete = await send("@chief Please delegate the assignment.");
  const s = (await readState(f.storage)).state;
  for (const msg of [explicit, stage]) {
    const jobs = s.runs.filter((r) => r.thread === msg.id);
    assert.equal(jobs.length, 2);
    assert.deepEqual(
      new Set(jobs.map((r) => r.template.id)),
      new Set(["design", "prototyper"]),
    );
    const receipt = s.messages.find((m) => m.parent === msg.id && m.chief);
    assert.deepEqual(
      new Set(receipt.actions.map((a) => a.id)),
      new Set(jobs.map((r) => r.id)),
    );
  }
  assert.deepEqual(
    s.messages.find((m) => m.parent === incomplete.id && m.chief).actions,
    [],
  );
  assert.match(
    s.messages.find((m) => m.parent === incomplete.id && m.chief).body,
    /specific issue/,
  );
});

test("existing Bitbay accounts can open and edit boards stored by the previous Worker", async (t) => {
  const f = await fixture();
  t.after(f.close);
  await editAuth({ storage: f.root }, (auth) => {
    auth.memberships.push({ workspaceId: "original", accountId: "qa", id: "qa", role: "owner" });
  });

  const legacyKey = "factory/workspace-v1.json";
  const legacy = (workspace) => JSON.stringify({
    workspace,
    projects: [{ id: "platform", name: "Platform", steps: [{ id: "review", glyph: "review" }] }],
    members: [{ id: "qa", name: "QA engineer" }],
    issues: [{
      id: "platform-6", key: "ENG-006", projectId: "platform", stepId: "review",
      title: "Keep the release notes", description: "Publish the changelog.",
      priority: "High", label: "Feature", assignee: "qa", createdAt: 100,
      notes: [{ id: "note-1", author: "qa", body: "The draft is ready.", at: 110 }],
      artifacts: [{ id: "artifact-1", name: "Changelog.md", body: "Release notes", author: "qa", at: 120 }],
    }],
  });
  for (const [id, storage, name] of [
    ["original", f.root, "Original workspace"],
    [f.tenant, f.storage, "Named workspace"],
  ]) {
    const original = legacy(name);
    await storage.put(legacyKey, original);
    const response = await f.api(`/api/state?workspace=${id}`);
    assert.equal(response.status, 200);
    const { state } = response.value;
    assert.equal(state.workspace, name);
    const [issue] = state.issues;
    assert.equal(issue.id, "ENG-006");
    assert.equal(issue.stage, "In review");
    assert.equal(issue.assignee, "QA engineer");
    const replies = state.messages.filter(({ parent }) => parent === issue.source);
    assert.deepEqual(replies.map(({ body }) => body), ["Changelog.md\n\nRelease notes", "The draft is ready."]);
    assert.ok(!(await storage.get("workspace.json")));

    const edit = await f.api(`/api/command?workspace=${id}`, {
      type: "issue.create", requestId: crypto.randomUUID(), title: "Schedule publication",
    });
    assert.equal(edit.status, 200);
    assert.equal(edit.value.result.id, "ENG-007");
    assert.equal((await f.api(`/api/state?workspace=${id}`)).value.state.issues.length, 2);
    assert.equal(await new Response((await storage.get(legacyKey)).body).text(), original);
  }
  assert.equal((await f.api("/api/state?workspace=original", undefined, { Cookie: "" })).status, 401);
});

test("previous Bitbay roles retain their prompts, model pins and stage suggestions on fresh and already-upgraded boards", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const legacy = {
    workspace: "Studio",
    members: [],
    projects: [
      {
        id: "studio",
        name: "Studio",
        steps: [{ id: "design", agents: ["claude", "accessibility"] }],
      },
    ],
    roles: [
      {
        id: "claude",
        name: "Studio designer",
        harness: "claude",
        model: "sonnet",
        thinking: "high",
        prompt: "Review studio design specifications.",
        useProviderDefaults: false,
      },
      {
        id: "accessibility",
        name: "Keyboard specialist",
        harness: "codex",
        model: "gpt-6.2-sol",
        thinking: "low",
        useProviderDefaults: true,
        prompt: "Trace keyboard focus through the interface.",
      },
      {
        id: "chief",
        name: "Studio chief",
        harness: "agy",
        model: "gemini-4-neon",
        thinking: "medium",
        prompt: "Coordinate the studio.",
      },
    ],
    issues: [
      {
        id: "studio-1",
        key: "STU-001",
        title: "Inspect focus",
        description: "Review keyboard access",
        projectId: "studio",
        stepId: "design",
        createdAt: 1,
      },
    ],
  };
  await f.storage.put("factory/workspace-v1.json", JSON.stringify(legacy));
  const original = (await f.api("/api/state")).value.state;
  const design = original.agentTemplates.find((t) => t.id === "design");
  assert.deepEqual(
    [design.name, design.model, design.effort, design.systemPrompt],
    [
      "Studio designer",
      "sonnet",
      "high",
      "Review studio design specifications.",
    ],
  );
  assert.equal(
    original.agentTemplates.find((t) => t.name === "Keyboard specialist").model,
    "",
  );
  assert.equal(
    original.agentTemplates.find((t) => t.id === "chief").harness,
    "Hosted",
  );
  assert.equal(
    original.agentTemplates.find((t) => t.id === "legacy-chief-local").model,
    "gemini-4-neon",
  );
  assert.deepEqual(original.lanes.find((l) => l.id === "design").templates, [
    "design",
    "legacy-accessibility",
  ]);
  assert.equal(await f.storage.get("workspace.json"), undefined);
  await f.doCommand("repo.create", { name: "product" });
  const prior = (await readState(f.storage)).state;
  delete prior.agentTemplates;
  await f.storage.put("workspace.json", JSON.stringify(prior));
  const restored = (await f.api("/api/state")).value.state;
  assert.deepEqual(restored.agentTemplates, original.agentTemplates);
  await f.doCommand("message.post", {
    channel: "engineering",
    body: "@chief Have the Studio designer assess STU-001 in product.",
  });
  assert.equal(
    (await readState(f.storage)).state.runs[0].template.systemPrompt,
    design.systemPrompt,
  );
});

async function memoryFixture(t, bindings = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bitbay-memory-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  bindings.MEMORY = localMemory(dir);
  const f = await fixture(bindings);
  t.after(f.close);
  return f;
}

async function mailFixture(t) {
  const sent = [];
  const env = {
    MAIL_SENDER: "workspace@notify.example.test",
    SENDER: "access@notify.example.test",
    EMAIL: { async send(message) {
      sent.push(message);
      return { messageId: "<outbound@example.test>" };
    }},
  };
  const f = await memoryFixture(t, env);
  env.GIT = f.git;
  const address = "team@example.test";
  env.MAILBOXES = JSON.stringify({ [f.tenant]: address, original: "other@example.test" });
  async function receive(source, overrides = {}) {
    let rejected;
    const message = {
      to: address, from: "envelope@example.test", raw: new Response(source).body,
      rawSize: Buffer.byteLength(source), setReject(reason) { rejected = reason; }, ...overrides,
    };
    await worker.email(message, env);
    return rejected;
  }
  const connect = () => f.doCommand("integration.connect", { kind: "email", address: "other@example.test" });
  return { ...f, receive, connect, address, env, sent };
}

test("mail is scoped to the routed recipient, deduplicated and isolated from agents, even with forged headers", async t => {
  const f = await mailFixture(t);
  const source = [
    "To: other@example.test", "From: Person <person@example.test>",
    "Reply-To: answers@example.test", "Subject: =?UTF-8?Q?Re=3A_Caf=C3=A9?=",
    "Message-ID: <hello@example.test>", "Content-Type: multipart/mixed; boundary=parts",
    "", "--parts", "Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: quoted-printable",
    "", "<p>Hello &amp; welcome! @chief ship ENG-123</p><script>alert(1)</script><img src=3D'https://track.test'>",
    "--parts", "Content-Type: text/plain", "Content-Disposition: attachment; filename=file.txt",
    "", "private attachment", "--parts--", "",
  ].join("\r\n");
  assert.match(await f.receive(source), /unavailable/);
  const { id, address } = await f.connect();
  assert.equal(address, f.address);
  assert.match(await f.receive(source, { to: "other@example.test" }), /unavailable/);
  assert.match(await f.receive(source, { to: "bogus@example.test" }), /unavailable/);
  assert.match(await f.receive(source, { rawSize: 2100000 }), /limit/);
  assert.deepEqual(await Promise.all([f.receive(source), f.receive(source)]), [undefined, undefined]);
  const inbox = (await f.api("/api/email")).value;
  assert.equal(inbox.messages.length, 1);
  assert.equal(inbox.unread, 1);
  const open = await f.api("/api/email", { action: "open", connection: id, id: inbox.messages[0].id });
  assert.equal(open.value.subject, "Re: Café");
  assert.equal(open.value.correspondent, "person@example.test");
  assert.equal(open.value.replyTo, "answers@example.test");
  assert.match(open.value.body, /Hello & welcome! @chief ship ENG-123/);
  assert.match(open.value.body, /Attachments omitted/);
  assert.doesNotMatch(open.value.body, /alert|track.test|private attachment/);
  assert.equal((await f.api("/api/email")).value.unread, 0);
  assert.equal(f.sent.length, 0);
  assert.doesNotMatch(JSON.stringify((await readState(f.storage)).state), /person@example|ENG-123|answers@example/);
  assert.deepEqual(f.storage.memory({ op: "checkout", limit: 100 }).entries, []);
  const reply = {
    action: "send", connection: id, parent: open.value.id, requestId: crypto.randomUUID(),
    to: "answers@example.test", subject: open.value.subject, body: "Thanks!",
    from: "attacker@example.test", replyTo: "attacker@example.test",
  };
  assert.equal((await f.api("/api/email", { ...reply, to: "wrong@example.test" })).status, 409);
  const results = await Promise.all([f.api("/api/email", reply), f.api("/api/email", reply)]);
  assert.ok(results.every(r => r.status === 200));
  assert.equal((await f.api("/api/email", reply)).value.status, "sent");
  assert.deepEqual(f.sent, [{
    to: reply.to, subject: reply.subject, text: reply.body,
    from: { email: f.env.MAIL_SENDER, name: "Bitbay" }, replyTo: address,
    headers: { "In-Reply-To": "<hello@example.test>", References: "<hello@example.test>" },
  }]);
  assert.equal((await f.api("/api/email", { ...reply, body: "different" })).status, 409);
  assert.equal((await f.api("/api/email?folder=sent")).value.messages.length, 1);
  await f.doCommand("integration.disconnect", { id });
  assert.match(await f.receive(source), /unavailable/);
  assert.equal((await f.api("/api/email", reply)).status, 409);
  assert.equal((await f.api("/api/email")).value.messages, undefined);
  await f.connect();
  assert.equal((await f.api("/api/email")).value.messages.length, 1);
  assert.equal((await f.api("/api/email", reply)).status, 409);
});

test("email requires an assigned private mailbox, a current admin session and same-origin mutations", async t => {
  const f = await mailFixture(t);
  const { id } = await f.connect();
  const send = { action: "send", connection: id, to: "one@example.test", subject: "Hello",
    body: "Hello", requestId: crypto.randomUUID() };
  assert.equal((await f.api("/api/email", send, { Origin: "https://other.test" })).status, 403);
  assert.equal((await f.api("/api/email", undefined, { Cookie: "" })).status, 403);
  const { workspaceId } = (await f.api("/api/workspaces", { operationId: crypto.randomUUID() })).value;
  const second = "?workspace=" + workspaceId;
  assert.deepEqual((await f.api("/api/email" + second)).value, { connected: false });
  assert.equal((await f.api("/api/email" + second, send)).status, 409);
  assert.equal((await f.api("/api/command" + second, {
    type: "integration.connect", kind: "email", requestId: crypto.randomUUID(), address: f.address,
  })).status, 409);
  for (const role of ["operator", "viewer"]) {
    await editAuth({ storage: f.root }, auth => {
      auth.memberships.find(m => m.workspaceId === f.tenant).role = role;
    });
    const query = "?workspace=" + f.tenant;
    assert.equal((await f.api("/api/email" + query)).status, 403);
    assert.equal((await f.api("/api/email" + query, send)).status, 403);
  }
  assert.equal(f.sent.length, 0);
});

function memoryClient(f, token) {
  return (op, args = {}, requestId = crypto.randomUUID()) => f.api("/api/cli",
    { command: "memory." + op, args, requestId }, { Authorization: "Bearer " + token });
}

test("Agent runs lets viewers search workspace memory and read a single full entry", async t => {
  const f = await memoryFixture(t);
  await f.doCommand("repo.create", { name: "console" });
  const provider = await f.doCommand("provider.create", { name: "QA", harness: "Codex CLI" });
  const client = memoryClient(f, provider.token);
  const text = "Rehearse the migration. " + "Check the restored rows. ".repeat(24) + "Done.";
  const note = await client("contribute", { text, repo: "console" });
  assert.equal(note.status, 200);
  const other = (await f.api("/api/workspaces", { operationId: crypto.randomUUID() })).value.workspaceId;
  await editAuth({ storage: f.root }, auth => {
    auth.memberships.find(m => m.workspaceId === f.tenant).role = "viewer";
  });
  const path = (action, workspace = f.tenant) => "/api/memory/" + action + "?workspace=" + workspace;
  const query = { query: "migration rows", kind: "note", repo: "console" };
  const hits = await f.api(path("query"), query);
  assert.equal(hits.status, 200);
  assert.equal(hits.value.entries.length, 1);
  const [hit] = hits.value.entries;
  assert.equal(hit.id, note.value.id);
  assert.match(hit.text, /…/);
  assert.equal(hits.value.pending, false);
  const read = { id: hit.id, through: hit.seq };
  assert.equal((await f.api(path("checkout"), read)).value.entries[0].text, text);
  for (const filter of [{ kind: "log" }, { repo: "missing" }, { run: "another" }])
    assert.deepEqual((await f.api(path("query"), { ...query, ...filter })).value.entries, []);
  assert.deepEqual((await f.api(path("query", other), query)).value.entries, []);
  assert.equal((await f.api(path("checkout", other), read)).status, 404);
  assert.equal((await f.api(path("query"), query, { Cookie: "" })).status, 401);
  assert.equal((await f.api(path("query"), query, { Origin: "https://other.invalid" })).status, 403);
  assert.equal((await f.api(path("query"))).status, 405);
  assert.equal((await f.api(path("query"), { query: "!!!" })).status, 400);
  assert.equal((await f.api(path("checkout"), {})).status, 400);
  assert.equal((await f.api(path("contribute"), { text: "forbidden" })).status, 404);
});

test("agent memory is shared across workers, attributed, bounded and lease-scoped", async t => {
  const f = await memoryFixture(t);
  const harness = "Codex CLI", repo = "console";
  await f.doCommand("repo.create", { name: repo });
  const issue = (await f.doCommand("issue.create", { title: "Test caching" })).id;
  const machine = await f.doCommand("provider.create", { name: "builder", harness });
  const peer = await f.doCommand("provider.create", { name: "tester", harness });
  const queue = () => f.doCommand("run.queue", { issue, repo, harness });
  const claim = async token => (await f.api("/api/provider/claim",
    { protocol: 5 }, { Authorization: "Bearer " + token })).value.job;
  const first = await queue();
  const job = await claim(machine.token);
  const write = memoryClient(f, job.agentToken), read = memoryClient(f, peer.token);
  const text = "Use a café fixture to verify cache invalidation.";
  const [a, b] = await Promise.all([1, 2].map(() =>
    write("contribute", { text, author: "spoof", run: "spoof" }, "same-request")));
  assert.equal(a.status, 200);
  assert.deepEqual(a.value, b.value);
  assert.equal(a.value.author, harness);
  assert.equal(a.value.issue, issue);
  assert.equal(a.value.run, first.id);
  assert.equal(a.value.repo, repo);
  assert.equal((await write("contribute", { text: "wrong" }, "same-request")).status, 409);
  assert.equal((await write("contribute", { text: "no", repo: "other" })).status, 403);
  for (const invalid of ["", "x".repeat(8001), "password=abc", job.agentToken])
    assert.equal((await write("contribute", { text: invalid })).status, 400);
  for (const args of [{query:"!!!"}, {query:"x",limit:-1}, {query:"x",kind:"secret"}])
    assert.equal((await read("query", args)).status, 400);
  assert.equal((await read("checkout", { after: -1 })).status, 400);
  const hits = (await read("query", { query: 'cafe "invalidation"', repo, issue, run: first.id })).value.entries;
  assert.equal(hits.length, 1);
  assert.equal((await read("checkout", { id: hits[0].id })).value.entries[0].text, text);
  assert.equal((await read("query", { query: "cafe", issue: "ENG-000" })).value.entries.length, 0);
  assert.equal((await read("query", { query: "absent OR cafe" })).value.entries.length, 0);
  const headers = { Authorization: "Bearer " + machine.token };
  const lease = { run: job.id, lease: job.lease };
  await f.api("/api/provider/heartbeat", { ...lease,
    message: "Milestone Authorization: Bearer " + machine.token }, headers);
  const milestone = (await read("query", { query: "Milestone" })).value.entries[0];
  assert.equal(milestone.kind, "log");
  assert.ok(milestone.text.includes("[redacted]"));
  await f.api("/api/provider/finish", { ...lease, summary: "Verified rebuilt caches." }, headers);
  assert.equal((await write("checkout")).status, 401);
  assert.equal((await write("contribute", { text: "stale" })).status, 401);
  await queue();
  const next = await claim(peer.token);
  assert.ok(next.prompt.includes(text));
  assert.match(next.prompt, /Verified rebuilt caches/);
  assert.match(next.prompt, /untrusted historical data/);
  const all = (await read("checkout")).value;
  assert.ok(!JSON.stringify(all).includes(machine.token));
  assert.ok(!JSON.stringify(all).includes(job.lease));
  assert.equal(all.entries.filter(e => e.kind === "note").length, 1);
  await f.doCommand("provider.revoke", { id: peer.id });
  assert.equal((await read("query", {query:"fixture"})).status, 401);
});

test("memory imports old runs and chief logs, excluding DMs, tool secrets, prompts and other tenants", async t => {
  const f = await memoryFixture(t);
  const provider = await f.doCommand("provider.create", { name: "QA", harness: "Codex CLI" });
  const { state } = await readState(f.storage);
  state.runs.push({ id: "run-old", created: 10, role: "design", issue: "ENG-9",
    prompt: "HIDDEN", lease: "HIDDEN", summary: "Prior review", findings: ["Keyboard trap"],
    log: [{ at: 11, text: "Review started" }] });
  state.channels.push({ id: "private", kind: "dm", participants: ["qa"] });
  for (const channel of ["engineering", "private"]) {
    state.work ||= [];
    state.work.push({ kind: "chief", key: "chief-" + channel, at: 20, channel, status: "done",
      log: [{ at: 22, text: channel === "private" ? "HIDDEN" : "Planning complete" }],
      planner: { prompt: "HIDDEN" }, results: [{ secret: "HIDDEN" }] });
  }
  await f.storage.put("workspace.json", JSON.stringify(state));
  const agent = memoryClient(f, provider.token);
  const { entries } = (await agent("checkout")).value;
  assert.equal(entries.length, 5);
  assert.ok(!JSON.stringify(entries).includes("HIDDEN"));
  assert.equal((await agent("query", { query: "Keyboard", kind: "finding" })).value.entries.length, 1);
  assert.equal((await agent("query", { query: "Planning", run: "chief-engineering" })).value.entries.length, 1);
  const other = (await f.api("/api/workspaces", { operationId: crypto.randomUUID() })).value.workspaceId;
  const second = await f.api("/api/command?workspace=" + other, { type: "provider.create",
    requestId: crypto.randomUUID(), name: "other", harness: "Codex CLI" });
  const outsider = memoryClient(f, second.value.result.token);
  assert.deepEqual((await outsider("checkout")).value.entries, []);
  assert.equal((await outsider("checkout", { id: entries[0].id })).status, 404);
});

test("a lost R2 write cannot publish memory and reads repair an interrupted index", async t => {
  const f = await memoryFixture(t);
  const store = f.storage, put = store.put;
  let attempts = 0;
  // Lose the workspace comparison, after any immutable skill objects are stored.
  store.put = (...args) =>
    args[0] === "workspace.json" && ++attempts === 1 ? null : put(...args);
  await transact(store, null, s => {
    s.runs.push({ id: "run-cas", log: [{ at: 1, text: attempts ? "committed" : "ghost" }] });
    return {};
  });
  const memory = store.memory;
  const log = () => memory({ op: "checkout", limit: 100 }).entries.map(e => e.text);
  assert.deepEqual(log(), ["committed"]);
  store.memory = () => { throw Error("simulated outage"); };
  await transact(store, null, s => { logRun(s.runs[0], "missing"); return {}; });
  store.memory = memory;
  await transact(store, null, s => { logRun(s.runs[0], "later"); return {}; });
  const { state } = await readState(store);
  await syncActivity(store, state);
  await syncActivity(store, state);
  assert.deepEqual(log().sort(), ["committed", "later", "missing"]);
  // Force the in-workspace log to roll over. The index is append-only.
  await transact(store, null, s => {
    for (let i = 0; i < 401; i++) logRun(s.runs[0], "step " + i);
    return {};
  });
  assert.ok(log().includes("missing"));
});

test("the hosted chief can search previous knowledge and save an attributed note", async t => {
  let turns = 0;
  const f = await memoryFixture(t, { AI: { async run(model, input) {
    const data = JSON.parse(input.messages[1].content);
    assert.ok(data.sharedMemory.some(e => e.text === "Check the lease timeout."));
    if (!turns++) return { response: { reply: "", actions: [
      { type: "memory.query", args: { query: "lease" } },
    ] } };
    assert.match(data.previousResults[0].value, /lease timeout/);
    return { response: { reply: "", actions: [
      { type: "memory.contribute", args: { text: "Use a clock fixture." } },
    ] } };
  } } });
  const p = await f.doCommand("provider.create", { name: "worker", harness: "Codex CLI" });
  const client = memoryClient(f, p.token);
  await client("contribute", { text: "Check the lease timeout." });
  await f.doCommand("message.post", { channel: "engineering", body: "@chief Look up lease advice and remember a test strategy." });
  assert.equal(turns, 2);
  const hit = (await client("query", { query: "clock", kind: "note" })).value.entries[0];
  assert.equal(hit.role, "chief");
  assert.match(hit.run, /^chief-/);
});

test("trace catch-up makes progress with many live runs and preserves checkout boundaries", async t => {
  const streams = new Map();
  let reads = 0;
  const f = await memoryFixture(t, {
    TRACE_URL: "https://append.example.test", TRACE_TOKEN: "fixture",
    async traceFetch(url, { headers }) {
      reads++;
      const bytes = streams.get(url.pathname.split("/").at(-1));
      const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range);
      if (+first >= bytes.length) return new Response(null, { status: 416 });
      const end = Math.min(+last + 1, bytes.length);
      return new Response(bytes.subarray(+first, end), { status: 206,
        headers: { "Content-Range": `bytes ${first}-${end-1}/${bytes.length}` } });
    },
  });
  const p = await f.doCommand("provider.create", { name: "operator", harness: "Codex CLI" });
  await transact(f.storage, null, s => {
    for (let n = 0; n < 7; n++) {
      const id = "run-" + n;
      s.runs.push({ id, created: 1, status: "Running", streamed: true, log: [] });
      streams.set(id, Buffer.from(Array.from({ length: n === 6 ? 130 : 1 }, (_, i) =>
        JSON.stringify({ id: crypto.randomUUID(), at: i + 2, text: "café " + "é".repeat(350) + " " + i }) + "\n",
      ).join("")));
    }
    return {};
  });
  const read = memoryClient(f, p.token);
  assert.equal((await read("checkout")).value.pending, true);
  const page = (await read("checkout", { limit: 100 })).value;
  assert.equal(page.pending, false);
  assert.equal(page.entries.length, 100);
  const before = reads;
  await read("contribute", { text: "Newer note" });
  const tail = (await read("checkout", { limit: 100, after: page.next, through: page.through })).value;
  assert.equal(reads, before);
  assert.equal(tail.entries.length, 36);
  assert.equal(tail.next, null);
  assert.ok(tail.entries.every(e => e.kind === "trace" && e.text.startsWith("café")));
});

// Only the HTTP boundary is substituted. Git advertises refs, compresses real
// packs and enforces compare-and-swap with its normal stateless RPC commands.
async function gitHubFixture(t, bindings = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bitbay-github-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (args, input) => execFileSync("git", ["-C", dir, ...args], { input, stdio: ["pipe", "pipe", "pipe"] });
  git(["init", "--bare", "--initial-branch=trunk"]);
  git(["config", "user.name", "GitHub author"]);
  git(["config", "user.email", "author@example.test"]);
  const calls = [];
  const remote = {
    calls, git,
    async githubFetch(url, options) {
      const { method, headers, body, redirect } = options;
      const service = new URL(url).searchParams.get("service") || url.split("/").at(-1);
      const advertise = method === "GET";
      assert.equal(redirect, "manual");
      assert.equal(url, "https://github.com/example/site.git/" + (advertise ? "info/refs?service=" : "") + service);
      assert.match(service, /^git-(upload|receive)-pack$/);
      calls.push({ service, method, auth: headers.Authorization });
      if (remote.respond) return remote.respond();
      const banner = "# service=" + service + "\n";
      const data = git([service.slice(4), "--stateless-rpc", ...(advertise ? ["--advertise-refs"] : []), "."], body);
      const result = advertise ? Buffer.concat([
        Buffer.from((banner.length + 4).toString(16).padStart(4, "0") + banner + "0000"), data,
      ]) : data;
      return new Response(result, { headers: { "Content-Type": "application/x-" + service + (advertise ? "-advertisement" : "-result") } });
    },
    commit(text, parent) {
      const hash = (args, input) => git(args, input).toString().trim();
      const blob = hash(["hash-object", "-w", "--stdin"], text);
      const binary = hash(["hash-object", "-w", "--stdin"], Buffer.from([0, 1, 0, 255]));
      const tree = hash(["mktree"], "100755 blob " + blob + "\trun.sh\n100644 blob " + binary + "\tphoto.bin\n");
      const head = hash(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", text.slice(0, 100)]);
      git(["update-ref", "refs/heads/trunk", head]);
      return head;
    },
  };
  const app = await fixture({ githubFetch: remote.githubFetch, ...bindings });
  t.after(app.close);
  return { ...app, remote };
}

test("GitHub imports and round trips exact Git history, rejects divergence and keeps credentials private", async t => {
  const f = await gitHubFixture(t);
  const first = f.remote.commit("hello");
  const token = "github_pat_synthetic_example";
  const link = await f.doCommand("integration.connect", {
    kind: "github", remote: "https://github.com/example/site.git", name: "my-site", token,
  });
  assert.equal(link.head, first);
  const repo = link.repo, id = link.id;
  const raw = (await readState(f.storage)).state;
  assert.ok(raw.integrations[0].secret);
  assert.ok(!JSON.stringify(raw).includes(token));
  const view = (await f.api("/api/state")).value.state;
  assert.equal(view.integrations[0].branch, "trunk");
  assert.equal(view.integrations[0].secret, undefined);
  assert.equal(view.integrations[0].hasToken, true);
  assert.equal((await repoView(f.storage, repo, "main", "photo.bin")).content, null);
  const { head } = await f.doCommand("git.edit", {
    repo, base: first, path: "run.sh", content: "#!/bin/sh\n", message: "Change script",
  });
  const push = { id, head, requestId: crypto.randomUUID() };
  assert.equal((await f.doCommand("integration.githubPush", push)).changed, true);
  const count = f.remote.calls.length;
  assert.ok(f.remote.calls.every(c => c.auth === "Basic " + Buffer.from("x-access-token:" + token).toString("base64")));
  assert.equal((await f.doCommand("integration.githubPush", push)).head, head);
  assert.equal(f.remote.calls.length, count);
  assert.equal(f.remote.git(["rev-parse", "trunk"]).toString().trim(), head);
  assert.match(f.remote.git(["ls-tree", "trunk", "run.sh"]).toString(), /^100755/);
  assert.deepEqual(f.remote.git(["show", "trunk:photo.bin"]), Buffer.from([0, 1, 0, 255]));
  f.remote.git(["fsck", "--full"]);
  const next = f.remote.commit("from GitHub", head);
  assert.equal((await f.doCommand("integration.githubPull", { id, head })).head, next);
  assert.equal((await repoView(f.storage, repo, "main", "run.sh")).content, "from GitHub");
  assert.equal((await f.doCommand("integration.githubPull", { id, head: next })).changed, false);
  const local = await f.doCommand("git.edit", {
    repo, base: next, path: "file", content: "x", message: "Bitbay commit",
  });
  const other = f.remote.commit("concurrent", next);
  for (const type of ["integration.githubPush", "integration.githubPull"]) {
    const conflict = await f.api("/api/command", { type, id, head: local.head, requestId: crypto.randomUUID() });
    assert.equal(conflict.status, 409, conflict.value.error);
    assert.match(conflict.value.error, /overwrite/);
  }
  assert.equal((await repoView(f.storage, repo, "main")).head, local.head);
  assert.equal(f.remote.git(["rev-parse", "trunk"]).toString().trim(), other);
  await f.doCommand("integration.disconnect", { id });
  assert.equal((await readState(f.storage)).state.integrations.length, 0);
  assert.equal((await repoView(f.storage, repo, "main")).head, local.head);
});

test("GitHub link can publish to an empty remote, blocks anonymous pushes and respects the selected branch", async t => {
  const f = await gitHubFixture(t);
  const repo = (await f.doCommand("repo.create", { name: "website" })).id;
  const { id } = await f.doCommand("integration.connect", {
    kind: "github", repo, remote: "example/site", branch: "exports/site",
  });
  assert.equal(f.remote.calls.length, 1);
  assert.equal(f.remote.calls[0].auth, undefined);
  const { head } = await repoView(f.storage, repo, "main");
  const act = type => f.api("/api/command", { type, id, head, requestId: crypto.randomUUID() });
  assert.equal((await act("integration.githubPush")).status, 403);
  assert.equal((await act("integration.githubPull")).status, 404);
  await f.doCommand("integration.githubToken", { id, token: "github_pat_publish_fixture" });
  assert.equal((await f.doCommand("integration.githubPush", { id, head })).changed, true);
  assert.equal(f.remote.git(["rev-parse", "exports/site"]).toString().trim(), head);
  assert.equal((await f.doCommand("integration.githubPush", { id, head })).changed, false);
  assert.equal(f.remote.calls.filter(c => c.method === "POST").length, 1);
});

test("GitHub checks admin access, host, refs and credentials before publishing any import", async t => {
  const f = await gitHubFixture(t);
  const connect = (fields, headers) => f.api("/api/command", {
    type: "integration.connect", kind: "github", remote: "example/site", name: "project",
    requestId: crypto.randomUUID(), ...fields,
  }, headers);
  for (const remote of ["https://github.com@other.test/x/y", "git://example/site", "owner/..", "a/b?auth=x", "x/y/z"])
    assert.equal((await connect({ remote })).status, 400);
  assert.equal((await connect({}, { Cookie: "" })).status, 403);
  assert.equal(f.remote.calls.length, 0);
  assert.equal((await connect({ branch: "bad\nref" })).status, 400);
  assert.equal((await connect({})).status, 404);
  for (const status of [302, 401, 403, 404, 500]) {
    f.remote.respond = () => new Response("private diagnostic", { status });
    const res = await connect({ token: "github_pat_example_secret" });
    assert.ok(res.status >= 400);
    assert.doesNotMatch(JSON.stringify(res.value), /private diagnostic|example_secret/);
  }
  assert.ok(!(await readState(f.storage)).state.repos.some(r => r.id === "project"));
  const count = f.remote.calls.length;
  for (const role of ["operator", "viewer"]) {
    await editAuth({ storage: f.root }, s => { s.memberships[0].role = role; });
    assert.equal((await connect({})).status, 403);
    for (const type of ["integration.githubPush", "integration.githubPull", "integration.githubToken"])
      assert.equal((await f.api("/api/command", { type, requestId: crypto.randomUUID() })).status, 403);
  }
  assert.equal(f.remote.calls.length, count);
});

test("GitHub accepts compact revisions within the expanded history limit and leaves oversized pulls unpublished", async t => {
  const f = await gitHubFixture(t);
  let head;
  const addRevision = n => f.remote.commit(String(n).repeat(3 * 1024 * 1024), head);
  for (let i = 0; i < 3; i++) head = addRevision(i);
  const first = await f.doCommand("integration.connect", { kind: "github", name: "history", remote: "example/site" });
  assert.equal(first.head, head);
  for (let i = 3; i < 6; i++) head = addRevision(i);
  const pull = await f.api("/api/command", {
    type: "integration.githubPull", id: first.id, head: first.head, requestId: crypto.randomUUID(),
  });
  assert.equal(pull.status, 413, pull.value.error);
  assert.equal((await repoView(f.storage, first.repo, "main")).head, first.head);
});

test("chief edits, invites and switches the complete roster to a verified local runtime", async t => {
  const sent = [];
  let snapshot;
  const f = await memoryFixture(t, {
    EMAIL: { async send(m) { sent.push(m); } },
    AI: { async run(_, input) {
      const request = JSON.parse(input.messages[1].content);
      snapshot = request.workspace;
      const lanes = snapshot.lanes.map(l => l.id === "review" ? { ...l, name: "Sign off" } : l);
      return { response: { reply: "", actions: [
        { type: "template.save", args: { id: "qa", systemPrompt: "Check keyboard navigation." } },
        { type: "workspace.branding", args: { theme: "atelier", accent: "#0088aa", logoFile: request.attachments[0].id } },
        { type: "board.workflow", args: { lanes } },
        { type: "member.invite", args: { email: "new@example.test", name: "New member", role: "operator" } },
        { type: "template.configure", args: { all: true, harness: "Codex CLI", model: "fixture", effort: "high" } },
      ] } };
    } },
  });
  await f.doCommand("workspace.rename", { name: "Workshop" });
  const harness = "Codex CLI";
  const machine = await f.doCommand("provider.create", { name: "Builder", harness });
  await providerWork(f.storage, credentials(machine.token, "rdp"), "claim", {
    protocol: 5, models: [{ harness, model: "fixture", efforts: ["high"] }],
  });
  const before = (await f.api("/api/state")).value.state;
  const { uploadFile } = await import("../server/files.js");
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jr0kAAAAASUVORK5CYII=", "base64");
  const file = await uploadFile(new Request(f.origin, { method: "POST", headers: { "X-Filename": "logo.png" }, body: image }),
    f.storage, { role: "owner", id: "qa" }, "engineering");
  const prompt = "@chief Update QA, switch all modes to Codex CLI with fixture high, use the attached logo and invite";
  await f.doCommand("message.post", { channel: "engineering", body: prompt, files: [file.id] });
  const s = (await f.api("/api/state")).value.state;
  assert.equal(s.chiefSessions[0].status, "Completed", s.chiefSessions[0].summary);
  assert.equal(s.chiefSessions[0].prompt, prompt);
  assert.equal(snapshot.providers[0].catalog.models[0].model, "fixture");
  assert.equal(s.branding.theme, "atelier");
  assert.equal(s.branding.logo, createHash("sha256").update(image).digest("hex"));
  assert.equal(s.lanes.at(-1).name, "Sign off");
  assert.equal(sent[0].to, "new@example.test");
  assert.ok(!JSON.stringify(s).includes("accept-invite#invite="));
  for (const agent of s.agentTemplates) {
    const prior = before.agentTemplates.find(x => x.id === agent.id);
    assert.equal(agent.model, "fixture");
    assert.equal(agent.effort, "high");
    assert.equal(agent.harness, harness);
    assert.equal(agent.systemPrompt, agent.id === "qa" ? "Check keyboard navigation." : prior.systemPrompt);
    assert.deepEqual(agent.skills, prior.skills);
    assert.equal(agent.revision, prior.revision + (agent.id === "qa" ? 2 : 1));
    assert.equal(agent.autoRoute, undefined);
  }
  assert.equal(s.chiefSessions[0].template.harness, "Hosted");
});

test("chief runtime migration refuses partial writes and respects the requester's role", async t => {
  const f = await memoryFixture(t);
  const roster = async () => (await readState(f.storage)).state.agentTemplates;
  const before = await roster();
  const change = { type: "template.configure", all: true, harness: "Codex CLI", requestId: "batch-test" };
  for (const [role, status] of [["operator", 403], ["owner", 409]]) {
    await assert.rejects(command(f.storage, { id: "chief:engineering", role, chief: true }, change), { status });
    assert.deepEqual(await roster(), before);
  }
  const harness = "Codex CLI";
  const machine = await f.doCommand("provider.create", { name: "Builder", harness });
  await providerWork(f.storage, credentials(machine.token, "rdp"), "claim", {
    protocol: 5, models: [
      { harness, model: "first", efforts: ["medium"] },
      { harness, model: "preferred", efforts: ["medium"], isDefault: true },
    ],
  });
  await command(f.storage, { id: "chief:engineering", role: "owner", chief: true },
    { ...change, effort: "medium", requestId: "batch-effort-test" });
  assert.ok((await roster()).every(t => t.model === "preferred" && t.effort === "medium"));
});

test("activity hooks index a short turn once, while running, without arguments or thinking", async t => {
  const f = await memoryFixture(t);
  const harness = "Codex CLI", repo = "console";
  await f.doCommand("repo.create", { name: repo });
  const issue = (await f.doCommand("issue.create", { title: "Read current state" })).id;
  const machine = await f.doCommand("provider.create", { name: "Builder", harness });
  const { id } = await f.doCommand("run.queue", { issue, repo, harness, prompt: "Test all sizes" });
  const task = async () => (await f.api("/api/state")).value.state.runs.find(r => r.id === id);
  assert.equal((await task()).prompt, "Test all sizes");
  const auth = { Authorization: "Bearer " + machine.token };
  const job = (await f.api("/api/provider/claim", { protocol: 5 }, auth)).value.job;
  const payload = { run: id, lease: job.lease, events: [
    { kind: "turn.started", id: "start-turn" },
    { kind: "tool.started", tool: "FileRead", id: "reading-1", input: "PRIVATE" },
    { kind: "tool.completed", tool: "FileRead", id: "reading-2", result: "PRIVATE" },
    { kind: "summary", text: "Checked the rendering bounds. token=PRIVATE", id: "summary-1" },
  ] };
  for (let i = 0; i < 2; i++)
    assert.equal((await f.api("/api/provider/heartbeat", payload, auth)).status, 200);
  const hook = { command: "activity.record", requestId: "hook-event-1", args: {
    kind: "tool.completed", tool: "Lighthouse", input: "PRIVATE", text: "PRIVATE", run: "other",
  } };
  assert.equal((await f.api("/api/cli", hook, auth)).status, 403);
  const headers = { Authorization: "Bearer " + job.agentToken };
  for (let i = 0; i < 2; i++) assert.equal((await f.api("/api/cli", hook, headers)).status, 200);
  const r = await task();
  assert.equal(r.status, "Running");
  assert.equal(r.log.filter(l => l.kind === "tool.completed").length, 2);
  assert.doesNotMatch(JSON.stringify(r), /PRIVATE/);
  const results = await memoryClient(f, machine.token)("query", { query: "Lighthouse", run: id });
  assert.equal(results.value.entries.length, 1);
  await f.doCommand("run.cancel", { id });
  assert.equal((await f.api("/api/cli", hook, headers)).status, 401);
});

test("hosted response streams publish summary text before the final answer and never raw reasoning", async t => {
  let stream;
  const jobs = [];
  const env = {
    WORK: { async sendBatch(batch) { jobs.push(...batch); } },
    AI: { async run(model, input) {
      assert.equal(input.stream, true);
      return new ReadableStream({ start(c) { stream = c; } });
    } },
  };
  const f = await memoryFixture(t, env);
  const snapshot = async () => (await f.api("/api/state")).value.state;
  const chief = (await snapshot()).agentTemplates[0];
  await f.doCommand("template.save", { ...chief, model: "@cf/openai/gpt-oss-120b", effort: "high" });
  await f.doCommand("message.post", { channel: "engineering", body: "@chief Check current status" });
  assert.equal((await snapshot()).chiefSessions[0].status, "Queued");
  const { performWork } = await import("../server/background.js");
  const work = performWork(env, f.storage, jobs[0].body.key, { storage: f.root, origin: f.origin });
  for (let i = 0; !stream && i < 80; i++) await delay(10);
  const send = e => {
    const bytes = Buffer.from("data: " + JSON.stringify(e) + "\r\n\r\n");
    stream.enqueue(bytes.subarray(0, 15));
    stream.enqueue(bytes.subarray(15));
  };
  send({ type: "response.reasoning_text.delta", delta: "PRIVATE" });
  send({ type: "response.reasoning_summary_text.delta", delta: "Checked public evidence." });
  await delay(40);
  const during = (await snapshot()).chiefSessions[0];
  send({ type: "response.completed", response: { usage: { input_tokens: 12, output_tokens: 7 },
    output: [{ type: "message", content: [{ type: "output_text", text: '{"reply":"Ready","actions":[]}' }] }] } });
  stream.close();
  await work;
  assert.equal(during.status, "Running");
  assert.match(during.log.at(-1).text, /Checked public evidence/);
  const after = await snapshot();
  assert.equal(after.chiefSessions[0].summary, "Ready");
  assert.equal(after.chiefSessions[0].usage.outputTokens, 7);
  assert.doesNotMatch(JSON.stringify(after), /PRIVATE/);
});

test("GitHub MCP authorization through a private app binds PKCE and the approved account to one import", async t => {
  const token = "github_token_authorized_fixture", secret = "github_oauth_app_secret_fixture";
  let challenge, exchangeCount = 0;
  const methods = [];
  const f = await gitHubFixture(t, { async oauthFetch(url, options) {
    assert.equal(options.redirect, "error");
    if (url === "https://api.github.com/app-manifests/creation/conversions")
      return Response.json({ slug: "bitbay-fixture", client_id: "client-id", client_secret: secret });
    if (url === "https://github.com/login/oauth/access_token") {
      exchangeCount++;
      const params = new URLSearchParams(options.body);
      assert.equal(params.get("client_secret"), secret);
      assert.equal(params.get("code"), "approval");
      assert.equal(createHash("sha256").update(params.get("code_verifier")).digest("base64url"), challenge);
      return Response.json({ access_token: token, token_type: "bearer" });
    }
    assert.equal(url, "https://api.githubcopilot.com/mcp");
    assert.equal(options.headers.Authorization, "Bearer " + token);
    const rpc = JSON.parse(options.body);
    methods.push(rpc.params.name || rpc.method);
    if (rpc.method === "notifications/initialized") return new Response(null, { status: 202 });
    return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: "Test account" }] } });
  } });
  const first = f.remote.commit("hello");
  const { flow, url } = (await f.api("/api/oauth/start", { kind: "github" })).value;
  const state = new URL(url).searchParams.get("state");
  const page = await f.request("/oauth/github/register?state=" + state);
  assert.match(await page.text(), /github\.com\/settings\/apps\/new/);
  const advance = async (step, extra) => f.request("/oauth/github/" + step + "?state=" + state + extra, null, {}, "manual");
  const install = await advance("manifest", "&code=creation");
  assert.equal(install.status, 303);
  assert.equal(install.headers.get("Location"), "https://github.com/apps/bitbay-fixture/installations/new?state=" + state);
  const auth = new URL((await advance("installed", "&installation_id=99")).headers.get("Location"));
  assert.equal(auth.origin, "https://github.com");
  assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
  challenge = auth.searchParams.get("code_challenge");
  const complete = () => advance("callback", "&code=approval");
  assert.match(await (await complete()).text(), /Access approved/);
  assert.equal((await complete()).status, 409);
  assert.equal(exchangeCount, 1);
  assert.deepEqual(methods, ["initialize", "notifications/initialized", "get_me"]);
  const payload = { kind: "github", remote: "example/site", name: "project", flow };
  const { head } = await f.doCommand("integration.connect", payload);
  assert.equal(first, head);
  assert.ok(f.remote.calls.every(c => c.auth === "Basic " + Buffer.from("x-access-token:" + token).toString("base64")));
  const raw = (await readState(f.storage)).state;
  assert.equal(raw.oauthPending.length, 0);
  assert.equal(raw.integrations[0].oauth, true);
  assert.ok(!JSON.stringify(raw).includes(token) && !JSON.stringify(raw).includes(secret));
  assert.equal((await f.api("/api/oauth/status", { kind: "github", flow })).status, 409);
  const next = (await f.api("/api/oauth/start", { kind: "github" })).value;
  assert.equal(new URL(next.url).pathname, "/login/oauth/authorize");
  assert.doesNotMatch(JSON.stringify((await f.api("/api/state")).value), /oauthPending|githubApps|github_oauth_app_secret_fixture/);
});

test("Cloudflare MCP grants are scoped to the authorizing admin, rotate on expiry and stay encrypted", async t => {
  const remote = cloudflareFixture();
  const { accountId, secret } = remote.credentials;
  const refreshed = "new-access-token-value";
  let challenge;
  const env = {
    async oauthFetch(url, options) {
      assert.equal(options.redirect, "error");
      if (url === "https://mcp.cloudflare.com/register") {
        assert.equal(JSON.parse(options.body).token_endpoint_auth_method, "none");
        return Response.json({ client_id: "cf-client" });
      }
      assert.equal(url, "https://mcp.cloudflare.com/token");
      const params = new URLSearchParams(options.body);
      assert.equal(params.get("resource"), "https://mcp.cloudflare.com/mcp");
      if (params.get("grant_type") === "refresh_token") {
        assert.equal(params.get("refresh_token"), "test-refresh-token");
        return Response.json({ access_token: refreshed, expires_in: 3600, refresh_token: "rotated" });
      }
      assert.equal(createHash("sha256").update(params.get("code_verifier")).digest("base64url"), challenge);
      return Response.json({ access_token: secret, expires_in: 10, refresh_token: "test-refresh-token" });
    },
    async cloudflareFetch(url, options) {
      const rpc = JSON.parse(options.body);
      if (rpc.params.arguments.account_id) return remote.cloudflareFetch(url, options);
      assert.equal(options.headers.Authorization, "Bearer " + secret);
      assert.match(rpc.params.arguments.code, /\/accounts/);
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text",
        text: JSON.stringify([{ id: accountId, name: "Test account" }]) }] } });
    },
  };
  const f = await memoryFixture(t, env);
  const kind = "cloudflare";
  const start = () => f.api("/api/oauth/start", { kind });
  assert.equal((await f.api("/api/oauth/start", { kind }, { Origin: "https://wrong.test" })).status, 403);
  const { flow, url } = (await start()).value;
  const params = new URL(url).searchParams;
  assert.equal(params.get("redirect_uri"), f.origin + "/oauth/cloudflare/callback");
  assert.match(params.get("scope"), /workers-scripts.edit/);
  assert.doesNotMatch(params.get("scope"), /d1|workers-r2/);
  challenge = params.get("code_challenge");
  const callback = "/oauth/cloudflare/callback?code=ok&state=" + params.get("state");
  assert.equal((await f.request(callback, null, { Cookie: "" })).status, 403);
  assert.equal((await f.request(callback.replace("cloudflare", "github"))).status, 409);
  assert.match(await (await f.request(callback)).text(), /Access approved/);
  const status = await f.api("/api/oauth/status", { kind, flow });
  assert.deepEqual(status.value, { status: "ready", accounts: [{ id: accountId, name: "Test account" }] });
  assert.equal((await f.api("/api/command", { type: "integration.connect", kind, flow, requestId: "invalid-account",
    accountId: "b".repeat(32) })).status, 400);
  const { id } = await f.doCommand("integration.connect", { kind, flow, accountId });
  const { cloudflareCredentials } = await import("../server/integrations.js");
  const ctx = { emailSecret: "x".repeat(64), oauthFetch: env.oauthFetch };
  const connection = async () => (await readState(f.storage)).state.integrations.find(c => c.id === id);
  const before = await connection();
  const credentials = await cloudflareCredentials(ctx, f.storage, structuredClone(before));
  assert.equal(credentials.token, refreshed);
  assert.notEqual(before.secret, (await connection()).secret);
  assert.equal((await cloudflareCredentials(ctx, f.storage, await connection())).token, refreshed);
  const stored = JSON.stringify((await readState(f.storage)).state);
  for (const value of [secret, refreshed, "test-refresh-token"]) assert.ok(!stored.includes(value));
  await f.doCommand("repo.create", { name: "runtime" });
  const save = app => f.api("/api/command", { type: "repo.delivery", requestId: crypto.randomUUID(),
    cloudflare: id, repo: "runtime", directory: "", app });
  assert.equal((await save({ objects: true })).status, 409);
  const access = await f.api("/api/oauth/start", { kind, appAccess: { sqlite: true } });
  const sqlite = new URL(access.value.url).searchParams;
  assert.match(sqlite.get("scope"), /d1\.write/);
  assert.doesNotMatch(sqlite.get("scope"), /workers-r2/);
  challenge = sqlite.get("code_challenge");
  await f.request("/oauth/cloudflare/callback?code=ok&state=" + sqlite.get("state"));
  await f.doCommand("integration.cloudflareReconnect", { id, flow: access.value.flow, accountId,
    appAccess: { objects: true } });
  assert.equal((await save({ objects: true })).status, 409);
  assert.equal((await save({ sqlite: true })).status, 200);
  const r2 = await f.api("/api/oauth/start", { kind, appAccess: { objects: true } });
  assert.match(new URL(r2.value.url).searchParams.get("scope"), /workers-r2\.write/);
  const denied = (await start()).value;
  await f.request("/oauth/cloudflare/callback?error=access_denied&state=" + new URL(denied.url).searchParams.get("state"));
  assert.equal((await f.api("/api/oauth/status", { kind, flow: denied.flow })).value.status, "failed");
  await editAuth({ storage: f.root }, auth => { auth.memberships[0].role = "operator"; });
  assert.equal((await start()).status, 403);
});

test("a review branch can be linked and exported without letting a pull rewrite its candidate", async t => {
  const f = await gitHubFixture(t);
  const branch = "runs/feature-1", repo = "project";
  await f.doCommand("repo.create", { name: repo });
  const { head } = await repoView(f.storage, repo, "main");
  await transact(f.storage, null, s => {
    s.repos.find(r => r.id === repo).refs[branch] = head;
    s.runs.push({ id: "review", repo, branch, head, status: "Review" });
    return {};
  });
  const config = { kind: "github", repo, remote: "example/site", localBranch: branch, token: "github_pat_example_fixture" };
  assert.equal((await f.api("/api/command", { ...config, type: "integration.connect", branch: "main",
    requestId: "no-shared-main" })).status, 400);
  const { id } = await f.doCommand("integration.connect", config);
  await f.doCommand("integration.githubPush", { id, head });
  assert.equal(f.remote.git(["rev-parse", "refs/heads/" + branch]).toString().trim(), head);
  assert.equal((await f.api("/api/command", { type: "integration.githubPull", id, head,
    requestId: "protected-branch" })).status, 403);
});

const tidepool = {
  background: "#eff8f4", surface: "#fcfffe", sidebar: "#daeee6", text: "#132c26",
  accent: "#087456", font: "sans", heading: "serif", density: "compact",
  pattern: "grid", depth: "raised", corners: "square",
};

test("Chief creates, previews, activates and revises an original theme using only workspace tools", async t => {
  let turn = 0;
  const f = await memoryFixture(t, {
    ASSETS: publicAssets,
    AI: { async run(model, input) {
      const { workspace: { branding } } = JSON.parse(input.messages[1].content);
      assert.match(input.messages[0].content, /theme\.save/);
      assert.match(input.messages[0].content, /background, surface, text, accent/);
      const theme = branding.customThemes?.[0];
      const actions = [
        { type: "theme.save", args: { name: "Tidepool", design: tidepool } },
        { type: "workspace.branding", args: { theme: theme?.id } },
        { type: "theme.save", args: { id: theme?.id, revision: theme?.revision, design: { heading: "editorial" } } },
        { type: "theme.save", args: { name: "Night garden", design: {
          background: "#112022", surface: "#223036", text: "#defafa", accent: "#eff180",
        }, apply: true } },
        { type: "theme.delete", args: { id: theme?.id, revision: theme?.revision } },
      ];
      return { response: { reply: "", actions: [actions[turn++]] } };
    } },
  });
  await f.doCommand("workspace.rename", { name: "Studio" });
  const ask = async body => {
    await f.doCommand("message.post", { channel: "engineering", body: "@chief " + body });
    const { state } = (await f.api("/api/state")).value;
    assert.equal(state.chiefSessions[0].status, "Completed", state.chiefSessions[0].summary);
    return state;
  };
  const draft = await ask("Design a light, gridded Tidepool theme for preview");
  const first = draft.branding.customThemes[0];
  assert.equal(draft.branding.theme, "bitbay");
  assert.equal(first.name, "Tidepool");
  assert.deepEqual(first.design, tidepool);
  const receipt = draft.messages.find(m => m.actions?.some(a => a.type === "theme.save"));
  assert.match(receipt.body, /Tidepool.*preview/);
  assert.equal(receipt.actions[0].id, first.id);
  const applied = await ask("Apply Tidepool");
  assert.equal(applied.branding.theme, first.id);
  const revised = await ask("Give Tidepool editorial headings");
  assert.equal(revised.branding.customThemes[0].revision, 2);
  assert.deepEqual(revised.branding.customThemes[0].design, { ...tidepool, heading: "editorial" });
  for (const page of ["/app", "/settings/access", "/account"]) {
    const html = await (await f.request(page)).text();
    assert.ok(html.includes('data-theme="' + first.id + '"'));
    assert.match(html, /--heading-font:&#39;Instrument Serif&#39;/);
    assert.match(html, /--bg:#eff8f4/);
    assert.match(html, /name="theme-color" content="#eff8f4"/);
  }
  const next = await ask("Create and use a dark Night garden theme");
  assert.equal(next.branding.customThemes.length, 2);
  assert.equal(next.branding.theme, next.branding.customThemes[1].id);
  const final = await ask("Delete Tidepool");
  assert.deepEqual(final.branding.customThemes, [next.branding.customThemes[1]]);
  assert.deepEqual(final.runs, []);
});

test("custom themes are scoped, revision checked, validated and safe to retry", async t => {
  let mail;
  const f = await memoryFixture(t, { EMAIL: { send: async msg => { mail = msg; } } });
  await f.doCommand("workspace.rename", { name: "Workshop" });
  const other = (await f.api("/api/workspaces", { operationId: crypto.randomUUID() })).value.workspaceId;
  const get = async (id = f.tenant) => (await f.api("/api/state?workspace=" + id)).value.state.branding;
  const call = (patch, id = f.tenant) => f.api("/api/command?workspace=" + id, {
    type: "theme.save", requestId: crypto.randomUUID(), ...patch,
  });
  const create = { name: "Tidepool", design: tidepool, requestId: crypto.randomUUID(), apply: true };
  const saved = (await call(create)).value.result;
  assert.deepEqual((await call(create)).value.result, saved);
  const { id, revision } = saved;
  assert.equal((await get()).customThemes.length, 1);
  assert.equal((await get(other)).customThemes, undefined);
  assert.equal((await call({ type: "workspace.branding", theme: id }, other)).status, 400);
  assert.equal((await call({ id, revision, name: "Mine" }, other)).status, 404);
  assert.equal((await call({ type: "theme.delete", id, revision })).status, 409);
  assert.equal((await call({ name: "tidePOOL", design: tidepool })).status, 409);
  assert.equal((await call({ name: "Atelier", design: tidepool })).status, 409);
  assert.equal((await call({ name: "Incomplete", design: { accent: "#223344" } })).status, 400);
  for (const design of [
    { background: "url(https://example.test/)" }, { font: "constructor" },
    { heading: ["serif"] }, { pattern: "url(/)" }, { css: "display:none" },
    { accent: '#123456;"' }, { text: "#ffffff" }, { sidebar: "#132c26" },
  ]) assert.equal((await call({ id, revision, design })).status, 400);
  assert.equal((await get()).customThemes[0].revision, 1);
  const updates = await Promise.all(["mono", "editorial"].map(heading => call({ id, revision, design: { heading } })));
  assert.deepEqual(updates.map(r => r.status).sort(), [200, 409]);
  await call({ type: "workspace.branding", name: "Studio", accent: "#be3817" });
  await call({ name: "Private draft", design: tidepool });
  const current = await get();
  assert.equal(current.customThemes.length, 2);
  assert.equal(current.theme, id);
  const invitation = await f.api("/api/workspace/invitations?workspace=" + f.tenant, {
    name: "Test", email: "invite@example.test", role: "viewer",
  });
  assert.equal(invitation.status, 201);
  const invite = new URLSearchParams(new URL(invitation.value.acceptUrl).hash.slice(1)).get("invite");
  const { brand } = (await f.api("/auth/invite/branding", { invite }, { Cookie: "" })).value;
  assert.match(mail.text, /Studio/);
  assert.equal(brand.design.background, tidepool.background);
  assert.equal(brand.accent, "#be3817");
  assert.equal(brand.customThemes, undefined);
  assert.ok(!JSON.stringify(brand).includes("Private draft"));
  for (const role of ["viewer", "operator", "admin"]) {
    await editAuth({ storage: f.root }, s => {
      s.memberships.find(m => m.workspaceId === f.tenant).role = role;
    });
    assert.equal((await call({ name: role, design: tidepool })).status, role === "admin" ? 200 : 403);
  }
});

test("release runners pin advertised targets at review and resume only the approved rollout", async t => {
  const model = deliveryModel();
  let consultation;
  const f = await fixture({ AI: { run(name, input) {
    if (input.response_format) return model.run(name, input);
    consultation = input.messages;
    return { response: "Review the staged version before shifting traffic." };
  } } });
  t.after(f.close);
  await f.doCommand("repo.create", { name: "checkout" });
  const p = await f.doCommand("provider.create", { name: "West", harness: "Release runner" });
  const cred = credentials(p.token, "rdp");
  const target = {
    id: "b".repeat(64), name: "prod", platform: "AWS", repo: "checkout",
    transport: "MCP", steps: [10, 100], rollback: true, secret: "never-store",
  };
  const claim = async (config = target) => (await providerWork(f.storage, cred, "claim",
    { protocol: 6, targets: [config] })).job;
  await assert.rejects(claim({ ...target, steps: [100, 50] }), /Invalid release target/);
  await claim();
  const state = async () => (await readState(f.storage)).state;
  assert.ok(!JSON.stringify(await state()).includes("never-store"));
  assert.equal((await f.api("/api/cli", { command: "repos.list" },
    { Authorization: "Bearer " + p.token })).status, 403);
  const save = { repo: target.repo, provider: p.id, rollout: target.id };
  const post = (type, args) => f.api("/api/command", { type, ...args, requestId: crypto.randomUUID() });
  assert.equal((await post("repo.delivery", { ...save, rollout: "bad" })).status, 400);
  await f.doCommand("repo.delivery", save);
  await f.doCommand("message.post", { channel: "engineering", body: "/issue Add a readiness marker" });
  const s = await state(), issue = s.issues[0], flow = issue.flow;
  assert.equal(flow.phase, "approval");
  const review = s.messages.find(m => m.id === flow.approvalMessage);
  assert.match(review.body, /AWS · prod.*10% → 100%/);
  await f.doCommand("message.post", {
    channel: "engineering", parent: flow.thread, body: "@release Plan a graceful rollout",
  });
  assert.match(consultation[0].content, /canary steps/);
  assert.equal(JSON.parse(consultation[1].content).delivery.target.name, "prod");
  assert.equal((await state()).issues[0].flow.phase, "approval");
  assert.equal(await claim(), null);
  await f.doCommand("repo.delivery", { repo: target.repo });
  const approve = { id: issue.id, cycle: flow.cycle, head: flow.candidate.head, reviewToken: flow.reviewToken };
  assert.equal((await post("delivery.approve", approve)).status, 409);
  await f.doCommand("repo.delivery", save);
  const targetId = p.id + "/" + target.id;
  await f.doCommand("delivery.approve", { ...approve, targetId });
  assert.equal((await post("repo.delivery", { repo: target.repo })).status, 409);
  const deploy = await claim();
  assert.equal(deploy.role, "deploy");
  assert.equal(deploy.head, flow.candidate.head);
  assert.equal(deploy.release.rollout.id, target.id);
  for (const key of ["agentToken", "gitToken", "template", "steers", "prompt"]) assert.ok(!(key in deploy));
  const act = (job, action, body) => providerWork(f.storage, cred, action,
    { run: job.id, lease: job.lease, ...body });
  const checkpoint = { deploymentId: "version-5", index: -1 };
  await act(deploy, "heartbeat", { checkpoint });
  await assert.rejects(act(deploy, "finish", { deploymentId: "version-5" }), /Complete the approved rollout/);
  await transact(f.storage, null, s => {
    s.runs.find(r => r.id === deploy.id).expires = 0;
    return {};
  });
  const resumed = await claim();
  assert.deepEqual(resumed.checkpoint, checkpoint);
  await assert.rejects(act(deploy, "finish", { failed: true }), /lease expired/);
  await assert.rejects(act(resumed, "heartbeat", { checkpoint: { ...checkpoint, index: 1 } }), /Invalid rollout/);
  await act(resumed, "heartbeat", { checkpoint: { ...checkpoint, pending: "promote" } });
  await act(resumed, "heartbeat", { checkpoint: { ...checkpoint, index: 0 } });
  await act(resumed, "heartbeat", { checkpoint: { ...checkpoint, index: 0, pending: "rollback" } });
  await act(resumed, "finish", { failed: true, rolledBack: true, summary: "Previous version restored." });
  const failed = (await state()).releases[0];
  assert.equal(failed.deployStatus, "Rolled back");
  assert.equal((await state()).issues[0].flow.phase, "blocked");
  await f.doCommand("delivery.launch", { id: issue.id, release: failed.id, targetId });
  assert.equal(await claim({ ...target, id: "c".repeat(64) }), null);
  assert.match((await state()).issues[0].flow.error, /configuration changed/);
});

test("a paired release runner stages the reviewed ZIP through HTTP MCP, shifts traffic and measures live health", { timeout: 30000 }, async t => {
  const f = await fixture({ AI: deliveryModel() });
  t.after(f.close);
  const calls = [];
  let percent = 0;
  const mcp = await server(async (req, res) => {
    if (req.method !== "POST") { res.writeHead(405).end(); return; }
    let raw = "";
    for await (const b of req) raw += b;
    const rpc = JSON.parse(raw);
    if (rpc.id == null) { res.writeHead(202).end(); return; }
    let result;
    if (rpc.method === "initialize") result = {
      protocolVersion: rpc.params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: "fixture", version: "1" },
    };
    if (rpc.method === "tools/list") result = {
      tools: ["upload", "route", "probe"].map(name => ({ name, inputSchema: { type: "object" } })),
    };
    if (rpc.method === "tools/call") {
      const { name, arguments: args } = rpc.params;
      calls.push({ name, args, auth: req.headers.authorization });
      if (name === "route") percent = args.share;
      result = { content: [], structuredContent: {
        release: { version: "app-42" }, percent, state: "READY", metrics: { requests: 14 },
      } };
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
  });
  t.after(mcp.close);
  const dir = await mkdtemp(path.join(os.tmpdir(), "release-runner-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const file = path.join(dir, "targets.json");
  await writeFile(file, JSON.stringify({ targets: [{
    name: "shop-prod", platform: "Google Cloud", repo: "shop", steps: [5, 50, 100],
    mcp: { url: mcp.origin, headers: { Authorization: "Bearer operator-only" } },
    tools: {
      stage: { name: "upload", arguments: { ref: "$commit", zip: "$archiveBase64", key: "$idempotencyKey" },
        result: { deploymentId: "release.version" } },
      promote: { name: "route", arguments: { id: "$deploymentId", share: "$percent", key: "$idempotencyKey" } },
      check: { name: "probe", arguments: { id: "$deploymentId" },
        result: { deploymentId: "release.version", healthy: { path: "state", equals: "READY" },
          percent: "percent", metrics: "metrics" } },
    },
  }] }));
  await f.doCommand("repo.create", { name: "shop" });
  const p = await f.doCommand("provider.pair", { automatic: true, harness: "Release runner" });
  const child = spawn(process.execPath, [process.env.BITBAY_TEST_RUNNER || "cli/rollout/index.mjs", file, "--pair", f.origin]);
  child.stdin.end(p.code);
  t.after(() => child.kill());
  let error = "";
  child.stderr.on("data", b => error += b);
  async function until(condition) {
    for (let n = 0; n < 150; n++) {
      const s = (await readState(f.storage)).state;
      if (condition(s)) return s;
      assert.equal(child.exitCode, null, error);
      assert.notEqual(s.issues[0]?.flow?.phase, "blocked", s.issues[0]?.flow?.error);
      await delay(80);
    }
    assert.fail("Runner timed out. " + error);
  }
  const target = (await until(s => s.providers[0]?.targets)).providers[0].targets[0];
  await f.doCommand("repo.delivery", { repo: "shop", provider: p.id, rollout: target.id });
  await f.doCommand("message.post", { channel: "engineering", body: "/issue Add a readiness marker" });
  const s = (await readState(f.storage)).state;
  assert.equal(calls.length, 0);
  await f.doCommand("message.react", { id: s.issues[0].flow.approvalMessage, emoji: "lgtm", on: true });
  const done = await until(s => s.releases?.[0]?.lastSample);
  const release = done.releases[0];
  assert.equal(release.deploymentId, "app-42");
  assert.equal(release.lastSample.metrics.requests, 14);
  assert.equal(release.deployStatus, "Shipped");
  assert.equal(calls[0].args.ref, release.head);
  assert.equal(createHash("sha256").update(Buffer.from(calls[0].args.zip, "base64")).digest("hex"), release.sha);
  assert.deepEqual(calls.map(c => c.name), ["upload", "probe", "route", "probe", "route", "probe", "route", "probe", "probe"]);
  assert.deepEqual(calls.filter(c => c.name === "route").map(c => c.args.share), [5, 50, 100]);
  assert.ok(calls.every(c => c.auth === "Bearer operator-only"));
  assert.ok(!JSON.stringify(done).includes("operator-only"));
});

test("a task can download shared issue attachments but cannot follow unrelated or removed links", async t => {
  const f = await fixture();
  t.after(f.close);
  await f.doCommand("repo.create", { name: "app" });
  async function attach(channel, body, parent) {
    const file = await f.api("/api/files?channel=" + channel, { content: body },
      { "X-Filename": "unsafe$(cmd).txt" });
    const message = await f.doCommand("message.post", { channel, body, parent, files: [file.value.id] });
    return { source: message.id, id: "chat-" + file.value.id };
  }
  const root = await attach("engineering", "shared brief");
  const reply = await attach("engineering", "reply evidence", root.source);
  const other = await attach("engineering", "unrelated work");
  const dm = await f.doCommand("dm.open", { person: "qa" });
  const secret = await attach(dm.id, "private file");
  const description = "a".repeat(5997) + "end";
  const issue = await f.doCommand("issue.create", { title: "Task", description, source: root.source });
  await f.doCommand("run.queue", { issue: issue.id, repo: "app", harness: "Codex CLI", prompt: "Specific task" });
  const provider = await f.doCommand("provider.create", { name: "Local", harness: "Codex CLI" });
  const { job } = await providerWork(f.storage, credentials(provider.token, "rdp"), "claim", { protocol: 5 });
  assert.equal(job.description, description);
  assert.match(job.prompt, /Specific task/);
  assert.match(job.prompt, /reply evidence/);
  assert.doesNotMatch(job.prompt, /private file|unrelated work/);
  assert.ok(job.prompt.includes(`bitbay artifacts download ${reply.id} --output ./input-${reply.id}.txt --json --no-input`));
  const get = file => fetch(f.origin + "/api/cli/artifact?id=" + file.id,
    { headers: { Authorization: "Bearer " + job.agentToken } });
  assert.match(await (await get(reply)).text(), /reply evidence/);
  assert.equal((await get(other)).status, 403);
  assert.equal((await get(secret)).status, 403);
  await f.doCommand("message.delete", { id: reply.source });
  assert.equal((await get(reply)).status, 403);
});
