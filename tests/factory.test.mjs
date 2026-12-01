import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createInitialState, upgradeWorkspace } from "../src/seed.js";
import {
  applyCommand,
  claimJob,
  publicState,
  reportJob,
} from "../src/domain.js";
import { handleApi } from "../src/server.js";
import { defaultSelection, modelChoices } from "../public/capabilities.js";
import { renderPage } from "../src/page.js";
import { issueLifecycle } from "../src/lifecycle.js";
import { lifecycleView } from "../public/lifecycle.js";
import { boardModel, defaultView } from "../public/model.js";
import { createWorkspaceViews } from "../public/views.js";

class TestStorage {
  objects = new Map();
  async get(key) {
    await new Promise((resolve) => setImmediate(resolve));
    return this.objects.get(key) ?? null;
  }
  async put(key, value, { ifMatch, ifNoneMatch, contentType, filename }) {
    await new Promise((resolve) => setImmediate(resolve));
    const old = this.objects.get(key);
    if ((ifNoneMatch === "*" && old) || (ifMatch && old?.etag !== ifMatch))
      return null;
    const obj = {
      etag: crypto.randomUUID(),
      body: Buffer.from(value),
      contentType,
      filename,
    };
    this.objects.set(key, obj);
    return { etag: obj.etag };
  }
}
const user = { id: "test-engineer", name: "Engineer" };
const domain = (s, cmd) => applyCommand(s, cmd, user);
const base = "https://bitbay.test";
const testMembers = new Map([
  ["u1", { id: "user-u1", name: "Test Engineer", role: "owner", verified: true }],
  ["u2", { id: "user-u2", name: "Second Engineer", role: "admin", verified: true }],
  ["alice", { id: "user-returning-member", name: "Alice", role: "operator", verified: true }],
]);
const api = (request, storage) =>
  handleApi(request, { storage, user: testMembers.get(request.headers.get("X-Test-Member")) });
const catalog = [
  { harness: "codex", model: "engineering", efforts: ["low", "high"] },
  { harness: "claude", model: "sonnet", efforts: ["medium", "high"] },
  { harness: "agy", model: "prototype", efforts: ["default"] },
];
function connectedWorkspace() {
  const state = createInitialState();
  state.credentials.push({
    id: "laptop",
    kind: "local",
    label: "Laptop",
    lastSeen: Date.now(),
    capabilities: catalog,
  });
  for (const [i, id] of ["codex", "claude", "antigravity"].entries()) {
    domain(state, {
      ...state.roles.find((r) => r.id === id),
      type: "role.save",
      model: catalog[i].model,
      thinking: catalog[i].efforts.at(-1),
    });
  }
  return state;
}
function client(storage, login = "u1") {
  return async function request(path, data, extra = {}) {
    const req = new Request(base + path, {
      method: data ? "POST" : "GET",
      headers: {
        "X-Test-Member": login,
        ...(data ? { Origin: base, "X-Bitbay-Request": "1", "content-type": "application/json" } : {}),
        ...extra,
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    const res = await api(req, storage);
    return { status: res.status, ...(await res.json()) };
  };
}

test("concurrent members keep both notes and retries create a single issue", async () => {
  const storage = new TestStorage(),
    a = client(storage),
    b = client(storage, "u2");
  const initial = await a("/api/workspace");
  assert.equal(initial.state.issues.length, 10);
  const cmd = {
    type: "issue.create",
    projectId: "platform",
    title: "Concurrency check",
    operationId: crypto.randomUUID(),
  };
  const [one, two] = await Promise.all([
    a("/api/actions", cmd),
    a("/api/actions", cmd),
  ]);
  assert.equal(one.status, 200);
  assert.equal(two.result, one.result);
  const notes = await Promise.all([
    a("/api/actions", {
      type: "note.add",
      issueId: one.result,
      body: "First engineer",
      operationId: crypto.randomUUID(),
    }),
    b("/api/actions", {
      type: "note.add",
      issueId: one.result,
      body: "Second engineer",
      operationId: crypto.randomUUID(),
    }),
  ]);
  assert.ok(notes.every((n) => n.status === 200));
  const final = await b("/api/workspace");
  assert.equal(final.state.issues.length, 11);
  const created = final.state.issues.find((i) => i.id === one.result);
  assert.equal(created.key, "PLT-035");
  assert.deepEqual(created.notes.map((n) => n.body).sort(), [
    "First engineer",
    "Second engineer",
  ]);
  assert.equal((await a("/api/workspace?after=" + final.version)).state, null);
  assert.ok(!("credentials" in final.state) && !("receipts" in final.state));
});

test("the first HTML response includes the current board and a private hydration snapshot", async () => {
  const storage = new TestStorage(),
    request = client(storage);
  await request("/api/actions", {
    type: "issue.create",
    projectId: "platform",
    title: "Review R&D <layout>",
    operationId: crypto.randomUUID(),
  });
  const connection = await request("/api/connections", {
    kind: "local",
    label: "Paired runner",
    operationId: crypto.randomUUID(),
  });
  assert.ok(connection.token);
  const template = await readFile(
    new URL("../public/index.html", import.meta.url),
    "utf8",
  );
  const html = await renderPage(template, {
    storage,
    user: testMembers.get("alice"),
  });
  assert.match(html, /Review R&amp;D &lt;layout&gt;/);
  assert.match(html, /class="brief-banner"/);
  assert.match(html, /<title>Issue board · bitbay<\/title>/);
  assert.doesNotMatch(html, /class="boot"/);
  assert.ok(!html.includes(connection.token));
  const snapshot = JSON.parse(
    html.match(
      /<script type="application\/json" id="bitbay-state">([\s\S]*?)<\/script>/,
    )[1],
  );
  assert.equal(snapshot.user.name, "Alice");
  assert.equal(snapshot.user.id, "user-returning-member");
  assert.equal(snapshot.state.issues.length, 11);
  assert.ok(!("credentials" in snapshot.state));
});

test("the branded board shows human handoffs for the selected workflow", () => {
  const state = createInitialState();
  const view = defaultView(state, user);
  const { shell } = createWorkspaceViews(boardModel(view));
  const project = state.projects[0];
  const review = project.steps.find((step) => step.id === "review");
  review.name = "Check & sign off";
  review.next = ["design", "review"];
  const html = shell();
  assert.match(html, /src="\/brand\/bitbay\.svg"[^>]*alt="bitbay"/);
  assert.match(html, /2 issues ready for review/);
  assert.match(html, /Check &amp; sign off/);
  assert.doesNotMatch(html, /Signal routing|patch-cables/);
  view.projectId = state.projects[1].id;
  assert.match(shell(), /Your review queue is clear/);
  view.s = null;
  assert.match(shell(), /src="\/brand\/bitbay\.svg"/);
});

test("overlapping issue fields conflict and disjoint edits merge", () => {
  const s = createInitialState(),
    old = structuredClone(s.issues[0]);
  domain(s, {
    type: "issue.edit",
    issueId: old.id,
    base: old,
    title: "Updated title",
  });
  domain(s, {
    type: "issue.edit",
    issueId: old.id,
    base: old,
    title: old.title,
    priority: "Low",
  });
  assert.equal(s.issues[0].title, "Updated title");
  assert.equal(s.issues[0].priority, "Low");
  assert.throws(
    () =>
      domain(s, {
        type: "issue.edit",
        issueId: old.id,
        base: old,
        title: "A competing title",
      }),
    /teammate edited/,
  );
});

test("intents create editable drafts, explicit approval, linked follow-ups and controlled moves", () => {
  const s = createInitialState(),
    count = s.issues.length;
  const mid = domain(s, {
    type: "chief.chat",
    projectId: "platform",
    body: "Add single sign-on and build an audit log",
  });
  assert.equal(s.issues.length, count);
  const plans = s.chats.find((m) => m.id === mid).proposals;
  assert.equal(plans.length, 2);
  const chosen = plans[0];
  const [id] = domain(s, {
    type: "chief.approve",
    messageId: mid,
    ids: [chosen.id],
    edits: { [chosen.id]: { title: "Support SAML login", stepId: "design" } },
  });
  assert.equal(s.issues.find((i) => i.id === id).stepId, "design");
  assert.throws(
    () =>
      domain(s, { type: "chief.approve", messageId: mid, ids: [chosen.id] }),
    /pending draft/,
  );
  const parent = s.issues.find((i) => i.id === id);
  const follow = domain(s, {
    type: "issue.create",
    projectId: "platform",
    parentId: id,
    title: "Add login handoff notes",
  });
  assert.equal(s.issues.find((i) => i.id === follow).parentId, id);
  const moveId = domain(s, {
    type: "chief.chat",
    projectId: "platform",
    body: "Move " + parent.key + " to Review",
  });
  const draft = s.chats.find((m) => m.id === moveId).proposals[0];
  assert.equal(draft.kind, "move");
  domain(s, { type: "chief.approve", messageId: moveId, ids: [draft.id] });
  assert.equal(parent.stepId, "review");
});

test("branching workflows, human-only stages and capacity apply to queued runs", () => {
  const s = connectedWorkspace(),
    p = s.projects[0],
    steps = structuredClone(p.steps);
  steps.push({
    id: "canary",
    name: "Canary",
    agents: ["codex"],
    next: ["review"],
    color: "mint",
    glyph: "custom",
  });
  steps.find((st) => st.id === "build").next.push("canary");
  domain(s, {
    type: "workflow.save",
    projectId: p.id,
    steps,
    base: JSON.stringify(p.steps),
  });
  assert.throws(
    () => domain(s, { type: "job.queue", issueId: "plt-27", roleId: "codex" }),
    /agent assigned/,
  );
  domain(s, { type: "job.queue", issueId: "plt-33", roleId: "codex" });
  domain(s, { type: "job.queue", issueId: "plt-26", roleId: "codex" });
  const run = claimJob(s, s.credentials[0]);
  assert.ok(run.lease);
  assert.equal(claimJob(s, s.credentials[0]), null);
  assert.throws(
    () =>
      reportJob(s, s.credentials[0], {
        id: run.id,
        lease: "old",
        type: "complete",
        summary: "Stale",
      }),
    /no longer holds/,
  );
  assert.throws(
    () =>
      reportJob(s, s.credentials[0], {
        id: run.id,
        lease: run.lease,
        type: "complete",
        nextStep: "intake",
        summary: "Wrong route",
      }),
    /outside/,
  );
  reportJob(s, s.credentials[0], {
    id: run.id,
    lease: run.lease,
    type: "complete",
    nextStep: "canary",
    summary: "Ready for canary",
    followups: [{ title: "Add release notes" }],
    artifacts: [{ name: "validation.md", body: "Checks passed" }],
  });
  const moved = s.issues.find((i) => i.id === run.issue.id);
  assert.equal(moved.stepId, "canary");
  assert.ok(moved.artifacts.some((a) => a.name === "validation.md"));
  assert.ok(s.issues.some((i) => i.parentId === moved.id));
  const older = claimJob(s, s.credentials[0]);
  assert.equal(older.issue.stepId, "build");
  const canary = claimJob(s, s.credentials[0]);
  assert.equal(canary.issue.stepId, "canary");
  reportJob(s, s.credentials[0], {
    id: canary.id,
    lease: canary.lease,
    type: "complete",
    summary: "Ready for human review",
    nextStep: "review",
  });
  assert.equal(moved.stepId, "review");
  assert.equal(
    s.jobs.filter(
      (j) => j.issueId === moved.id && ["queued", "running"].includes(j.status),
    ).length,
    0,
  );
});

test("leased work is reclaimed after interruption and cancelled by human handoffs", () => {
  const s = connectedWorkspace();
  domain(s, { type: "job.queue", issueId: "plt-33", roleId: "codex" });
  const first = claimJob(s, s.credentials[0]);
  s.jobs[0].expires = Date.now() - 1;
  const retry = claimJob(s, s.credentials[0]);
  assert.notEqual(first.lease, retry.lease);
  domain(s, {
    type: "issue.move",
    issueId: "plt-33",
    stepId: "review",
    from: "build",
  });
  assert.throws(
    () =>
      reportJob(s, s.credentials[0], {
        id: first.id,
        lease: retry.lease,
        type: "complete",
        summary: "Late",
      }),
    /no longer holds/,
  );
  assert.equal(s.issues.find((i) => i.id === "plt-33").stepId, "review");
});

test("a model-backed Chief of Staff can coordinate with the swarm and propose work", () => {
  const s = connectedWorkspace(),
    p = s.roles.find((p) => p.id === "chief");
  domain(s, {
    ...p,
    type: "role.save",
    harness: "claude",
    thinking: "medium",
    model: "sonnet",
  });
  domain(s, { type: "job.queue", issueId: "plt-33", roleId: "codex" });
  const run = claimJob(s, s.credentials[0]),
    mid = reportJob(s, s.credentials[0], {
      id: run.id,
      lease: run.lease,
      type: "consult",
      body: "Plan a follow-up for consumer documentation.",
    });
  const briefing = claimJob(s, s.credentials[0]);
  assert.equal(briefing.kind, "brief");
  assert.equal(briefing.harness, "claude");
  assert.equal(briefing.role.id, "chief");
  assert.equal(briefing.issue.id, run.issue.id);
  reportJob(s, s.credentials[0], {
    id: briefing.id,
    lease: briefing.lease,
    type: "complete",
    summary: "Proposed a documentation follow-up.",
    proposals: [{ title: "Document event resumption", stepId: "intake" }],
  });
  const draft = s.chats.find((m) => m.id === mid).proposals[0];
  assert.equal(draft.parentId, run.issue.id);
  const [created] = domain(s, {
    type: "chief.approve",
    messageId: mid,
    ids: [draft.id],
  });
  assert.equal(s.issues.find((i) => i.id === created).parentId, run.issue.id);
});

test("file artifacts round trip and workspace routes enforce origin and identity", async () => {
  const storage = new TestStorage(),
    request = client(storage),
    oid = crypto.randomUUID();
  const form = new FormData();
  form.set("operationId", oid);
  form.set("issueId", "plt-32");
  form.set(
    "file",
    new File(["Design feedback"], "notes.txt", { type: "text/plain" }),
  );
  const res = await api(
    new Request(base + "/api/upload", {
      method: "POST",
      headers: { Origin: base, "X-Bitbay-Request": "1", "X-Test-Member": "u1" },
      body: form,
    }),
    storage,
  );
  assert.equal(res.status, 200);
  const body = await res.json(),
    file = body.state.issues.find((i) => i.id === "plt-32").artifacts.at(-1);
  const fileUrl = base + "/api/artifacts/" + file.fileKey;
  const fileRes = await api(
    new Request(fileUrl, { headers: { "X-Test-Member": "u1" } }),
    storage,
  );
  assert.equal(await fileRes.text(), "Design feedback");
  assert.ok(
    fileRes.headers.get("content-disposition").startsWith("attachment"),
  );
  assert.equal(
    (
      await request(
        "/api/actions",
        { type: "workspace.rename", name: "New", operationId: oid },
        { Origin: "https://unrelated.test" },
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await api(
        new Request(base + "/api/actions", { method: "POST", body: "{}" }),
        storage,
      )
    ).status,
    401,
  );
  const denied = await api(new Request(fileUrl), storage);
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get("WWW-Authenticate"), null);
  const spoofed = await request("/api/workspace", undefined, {
    "X-Test-Member": "",
    "x-bitbay-member": "u1",
    "oai-authenticated-user-id": "u1",
  });
  assert.equal(spoofed.status, 401);
  assert.equal(spoofed.state, undefined);
});

test("pair, claim, consult, complete and revoke through the runner HTTP contract", async () => {
  const storage = new TestStorage(),
    request = client(storage);
  const conn = await request("/api/connections", {
    kind: "local",
    label: "Test runner",
    operationId: crypto.randomUUID(),
  });
  assert.ok(conn.token && !JSON.stringify(conn.state).includes(conn.token));
  const runCall = (endpoint, body, token = conn.token) =>
    request(
      "/api/runner/" + endpoint,
      { ...body, operationId: crypto.randomUUID() },
      { Authorization: "Bearer " + token },
    );
  assert.equal((await runCall("claim", {}, "not-a-token")).status, 401);
  assert.equal((await runCall("claim", {})).status, 400);
  assert.equal(
    (await runCall("claim", { capabilities: catalog })).result,
    null,
  );
  const role = conn.state.roles.find((r) => r.id === "codex");
  const save = await request("/api/actions", {
    ...role,
    type: "role.save",
    model: "engineering",
    thinking: "high",
    operationId: crypto.randomUUID(),
  });
  assert.equal(save.status, 200);
  await request("/api/actions", {
    type: "job.queue",
    issueId: "plt-33",
    roleId: "codex",
    operationId: crypto.randomUUID(),
  });
  assert.equal(
    (await runCall("claim", { capabilities: [catalog[1]] })).result,
    null,
  );
  const [first, second] = await Promise.all([
    runCall("claim", { capabilities: catalog }),
    runCall("claim", { capabilities: catalog }),
  ]);
  const jobs = [first.result, second.result].filter(Boolean);
  assert.equal(jobs.length, 1);
  const [job] = jobs;
  const tracePath = "/api/issues/plt-33/sessions/" + job.sessionId + "/trace";
  const trace = {
    id: job.id,
    lease: job.lease,
    sessionId: job.sessionId,
    page: 0,
    entries: [
      {
        kind: "tool",
        at: Date.now(),
        title: "Run checks",
        text: "trace-only <payload> " + conn.token + " " + job.lease,
      },
    ],
    usage: { input: 8, output: 3, total: 11 },
    toolCalls: 1,
  };
  const other = await request("/api/connections", {
    kind: "local",
    operationId: crypto.randomUUID(),
  });
  assert.equal((await runCall("trace", trace, other.token)).status, 400);
  assert.equal((await runCall("trace", { ...trace, page: 2 })).status, 409);
  const duplicates = await Promise.all([
    runCall("trace", trace),
    runCall("trace", trace),
  ]);
  assert.ok(duplicates.every((reply) => reply.status === 200));
  assert.equal(
    (
      await runCall("trace", {
        ...trace,
        entries: [{ ...trace.entries[0], text: "different" }],
      })
    ).status,
    409,
  );
  assert.equal((await runCall("trace", { ...trace, page: 1 })).status, 200);
  assert.equal(
    (await handleApi(new Request(base + tracePath), { storage, user: null })).status,
    401,
  );
  assert.equal(
    (await request(tracePath.replace("plt-33", "plt-28"))).status,
    404,
  );
  assert.equal((await request(tracePath + "?page=2")).status, 404);
  const page = await request(tracePath);
  assert.equal(page.pages, 2);
  assert.equal(
    page.entries[0].text,
    "trace-only <payload> [redacted] [redacted]",
  );
  assert.ok(
    !JSON.stringify((await request("/api/workspace")).state).includes(
      "trace-only",
    ),
  );
  assert.equal(
    (
      await runCall(
        "report",
        { type: "heartbeat", id: job.id, lease: job.lease },
        other.token,
      )
    ).status,
    400,
  );
  assert.equal(job.issue.key, "PLT-033");
  const upload = new FormData();
  upload.set("operationId", crypto.randomUUID());
  upload.set("id", job.id);
  upload.set("lease", job.lease);
  upload.set(
    "file",
    new File(
      [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])],
      "layout.png",
      { type: "image/png" },
    ),
  );
  const attach = await api(
    new Request(base + "/api/runner/artifact", {
      method: "POST",
      headers: { Authorization: "Bearer " + conn.token },
      body: upload,
    }),
    storage,
  );
  assert.equal(attach.status, 200);
  const current = (await request("/api/workspace")).state;
  const mockup = current.issues
    .find((i) => i.id === job.issue.id)
    .artifacts.at(-1);
  assert.equal(mockup.author, "codex");
  assert.equal(mockup.mime, "image/png");
  assert.ok(mockup.fileKey);

  assert.equal(
    (
      await runCall("report", {
        id: job.id,
        lease: job.lease,
        type: "consult",
        body: "Document the reconnect cursor",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await runCall("report", {
        id: job.id,
        lease: job.lease,
        type: "complete",
        summary: "Verified",
        nextStep: "review",
      })
    ).status,
    200,
  );
  await request("/api/connections", {
    action: "revoke",
    id: conn.id,
    operationId: crypto.randomUUID(),
  });
  assert.equal((await runCall("claim", {})).status, 401);
  const lifecycle = await request("/api/issues/plt-33/lifecycle");
  const run = lifecycle.jobs.find((j) => j.id === job.id);
  const saved = run.sessions[0];
  assert.equal(saved.status, "completed");
  assert.deepEqual(saved.usage, trace.usage);
  assert.equal(saved.toolCalls, 1);
  assert.equal(saved.pages, 2);
  assert.deepEqual(saved.toolPages, [0, 1]);
  assert.ok(saved.activity.some((a) => a.artifactId === mockup.id));
  assert.ok(saved.activity.some((a) => a.messageId));
  const html = lifecycleView({
    lifecycle,
    trace: { id: saved.id, page: 0, data: page },
  });
  assert.match(html, /11 recorded tokens/);
  assert.match(html, /trace-only &lt;payload&gt;/);
  assert.doesNotMatch(JSON.stringify(lifecycle), /"lease"|"chunks"|trace-only/);
});

test("the downloadable bridge invokes a CLI adapter and publishes its handoff", async () => {
  const temp = await mkdtemp(join(tmpdir(), "bitbay-bridge-test-"));
  try {
    const resultPath = join(temp, "reports.json"),
      hook = join(temp, "transport.mjs"),
      agent = join(temp, "adapter.mjs");
    await writeFile(
      hook,
      `import {writeFile} from "node:fs/promises";
      const reports=[];globalThis.fetch=async(url,opts)=>{if(opts.headers.Authorization!=="Bearer test-scope"||opts.headers["OAI-Sites-Authorization"])throw Error("Unexpected authorization headers");
      const body=opts.body instanceof FormData?{type:"artifact",name:opts.body.get("file").name}:JSON.parse(opts.body);let result=true;
      if(new URL(url).pathname.endsWith("/claim"))result={id:"run1",sessionId:"custom-attempt",lease:"lease1",issue:{id:"i1",key:"TEST-001",title:"Validate adapter"},harness:"agy",role:{id:"adapter",name:"Adapter",model:"configured-test-model",thinking:"high",prompt:"Validate the adapter."},routes:[],siblings:[]};
      else {reports.push(body);await writeFile(process.env.REPORT_FILE,JSON.stringify(reports));}
      return Response.json({result});};`,
    );
    await writeFile(
      agent,
      `import {writeFile} from "node:fs/promises";let input="";for await(const chunk of process.stdin)input+=chunk;
      for (const prefix of ["BITBAY_", "FOUNDRY_"]) {
        if (process.env[prefix+"RUNNER_TOKEN"] || process.env[prefix+"SITE_TOKEN"]) throw Error("Unexpected runner credential");
        if (process.env[prefix+"MODEL"] !== "configured-test-model") throw Error("Missing model");
      }
      if (!input.includes("TEST-001")) throw Error("Missing issue");
      await writeFile("preview.png",Buffer.from([137,80,78,71,13,10,26,10]));
      console.log(JSON.stringify({summary:"Adapter verified",usage:{input_tokens:17,output_tokens:4},
        trace:[{type:"tool_call",id:"read-1",name:"read"},{type:"tool_result",id:"read-1",output:"passed"}],artifacts:[{name:"result.md",body:"Passed"},{name:"preview.png",path:"preview.png"}]}));`,
    );
    const run = promisify(execFile);
    for (const prefix of ["BITBAY_", "FOUNDRY_"]) {
      const { stderr } = await run(
        process.execPath,
        ["--import", hook, resolve("public/bitbay-runner.mjs")],
        {
          cwd: temp,
          env: {
            ...process.env,
            [prefix + "RUNNER_TOKEN"]: "test-scope",
            [prefix + "SITE_TOKEN"]: "test-site",
            [prefix + "URL"]: base,
            [prefix + "AGENT_COMMAND"]: process.execPath,
            [prefix + "CAPABILITIES"]: JSON.stringify([
              {
                harness: "agy",
                model: "configured-test-model",
                efforts: ["high"],
              },
            ]),
            [prefix + "AGENT_ARGS"]: JSON.stringify([agent]),
            [prefix + "ONCE"]: "1",
            REPORT_FILE: resultPath,
          },
          timeout: 10000,
        },
      );
      const reports = JSON.parse(await readFile(resultPath));
      assert.equal(
        reports.at(-1).type,
        "complete",
        stderr + " " + reports.at(-1).summary,
      );
      assert.equal(reports.at(-1).summary, "Adapter verified");
      const telemetry = reports.find((r) => r.entries?.some((e) => e.kind === "tool"));
      assert.equal(telemetry.usage.total, 21);
      assert.equal(telemetry.toolCalls, 1);
      assert.ok(
        reports.some(
          (report) =>
            report.type === "artifact" && report.name === "preview.png",
        ),
      );
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("only a matching provider can take a role's work, in arrival order within slot limits", () => {
  const s = connectedWorkspace(),
    laptop = s.credentials[0];
  const limited = {
    id: "limited",
    capabilities: [
      { harness: "codex", model: "engineering", efforts: ["low"] },
    ],
  };
  const edit = { ...s.roles.find((r) => r.id === "codex"), type: "role.save" };
  for (const invalid of [
    { model: "unknown" },
    { thinking: "medium" },
    { model: "prototype", thinking: "high" },
  ])
    assert.throws(
      () => domain(s, { ...edit, ...invalid }),
      /supported by the selected harness/,
    );
  const queue = (issueId, roleId) =>
    domain(s, { type: "job.queue", issueId, roleId });
  const first = queue("plt-33", "codex"),
    second = queue("plt-26", "codex");
  const design = queue("plt-32", "claude");
  assert.equal(claimJob(s, limited), null);
  assert.equal(claimJob(s, laptop).id, first);
  assert.equal(claimJob(s, laptop).id, design);
  assert.equal(claimJob(s, laptop), null);
  assert.equal(s.jobs.find((j) => j.id === second).status, "queued");
  const view = defaultView(publicState(s), user);
  Object.assign(view, { page: "runs", queueStep: "build" });
  const html = createWorkspaceViews(boardModel(view)).shell();
  assert.match(html, /Implement the event stream API/);
  assert.match(html, /Add indexes for issue search/);
  assert.doesNotMatch(html, /Design the onboarding flow/);
  assert.match(html, /Laptop/);
  assert.match(html, /Busy/);
});

test("roles can be saved from public catalogs offline and require an exact harness at pickup", () => {
  const s = createInitialState();
  const save = (harness, model, thinking) =>
    domain(s, {
      type: "role.save",
      name: "Reviewer",
      prompt: "Review the issue.",
      harness,
      model,
      thinking,
    });
  for (const selection of [
    ["codex", "gpt-6.2-sol", "ultra"],
    ["claude", "claude-sonnet-4-6", "max"],
    ["agy", "gemini-pro-orchestrator", "default"],
  ]) {
    const id = save(...selection);
    const role = s.roles.find((r) => r.id === id);
    assert.deepEqual([role.harness, role.model, role.thinking], selection);
  }
  for (const selection of [
    ["codex", "gpt-6-luna", "ultra"],
    ["claude", "claude-sonnet-4-6", "xhigh"],
    ["agy", "gemini-4-carbon", "xhigh"],
    ["agy", "gemini-pro-orchestrator", "high"],
    ["codex", "sonnet", "low"],
    ["builtin", "Workspace planner", "default"],
  ])
    assert.throws(() => save(...selection), /selected harness/);

  const role = s.roles.find((r) => r.id === "codex");
  domain(s, {
    ...role,
    type: "role.save",
    harness: "claude",
    model: "sonnet",
    thinking: "max",
  });
  const jobId = domain(s, {
    type: "job.queue",
    roleId: role.id,
    issueId: "plt-33",
  });
  const provider = (harness, efforts, props = {}) => ({
    id: crypto.randomUUID(),
    lastSeen: Date.now(),
    capabilities: [{ harness, model: "sonnet", efforts }],
    ...props,
  });
  const wrongHarness = provider("codex", ["max"]);
  const wrongEffort = provider("claude", ["low"]);
  const scoped = provider("claude", ["high"], { roleId: "other-role" });
  const offline = provider("claude", ["xhigh"], { lastSeen: 1 });
  s.credentials.push(wrongHarness, wrongEffort, scoped, offline);
  const choices = modelChoices(s.credentials, role.id, "claude");
  assert.deepEqual([...choices.get("sonnet")], ["low"]);
  assert.ok(!choices.has("gpt-6.2-sol"));
  for (const p of [wrongHarness, wrongEffort, scoped])
    assert.equal(claimJob(s, p), null);
  const compatible = provider("claude", ["max"]);
  s.credentials.push(compatible);
  assert.deepEqual(
    [...modelChoices(s.credentials, role.id, "claude").get("sonnet")],
    ["low", "max"],
  );
  const job = claimJob(s, compatible);
  assert.deepEqual(
    [job.id, job.harness, job.role.model, job.role.thinking],
    [jobId, "claude", "sonnet", "max"],
  );
});

test("role defaults are valid offline and prefer a live, eligible harness and its recommended settings", () => {
  for (const role of createInitialState().roles) {
    assert.ok(
      modelChoices([], role.id, role.harness)
        .get(role.model)
        ?.has(role.thinking),
    );
  }
  const provider = (capabilities, extra = {}) => ({
    lastSeen: Date.now(),
    capabilities,
    ...extra,
  });
  const old = provider(
    [{ harness: "codex", model: "previous", efforts: ["low"] }],
    { lastSeen: 1 },
  );
  const scoped = provider(
    [{ harness: "codex", model: "private", efforts: ["high"] }],
    { roleId: "restricted" },
  );
  const live = provider([
    { harness: "claude", model: "first", efforts: ["medium"] },
    {
      harness: "claude",
      model: "recommended",
      efforts: ["low", "high"],
      isDefault: true,
      defaultEffort: "high",
    },
  ]);
  const providers = [old, scoped, live];
  assert.deepEqual(defaultSelection(undefined, providers), {
    harness: "claude",
    model: "recommended",
    thinking: "high",
  });
  assert.deepEqual(defaultSelection("codex", providers), {
    harness: "codex",
    model: "previous",
    thinking: "low",
  });
  assert.equal(
    defaultSelection("codex", providers, "restricted").model,
    "private",
  );
  assert.deepEqual(defaultSelection("agy", []), {
    harness: "agy",
    model: "gemini-4-neon",
    thinking: "medium",
  });
  const fixed = provider([
    {
      harness: "agy",
      model: "router",
      efforts: ["default"],
      defaultEffort: "high",
    },
  ]);
  assert.deepEqual(defaultSelection("agy", [fixed]), {
    harness: "agy",
    model: "router",
    thinking: "default",
  });
});

test("a newly connected provider can immediately run a default role while saved pins and running jobs keep their selections", async () => {
  const request = client(new TestStorage());
  const action = (cmd) =>
    request("/api/actions", { ...cmd, operationId: crypto.randomUUID() });
  const { state } = await request("/api/workspace");
  const engineer = state.roles.find((r) => r.id === "codex");
  assert.ok(engineer.useProviderDefaults);
  const reviewer = state.roles.find((r) => r.id === "claude");
  const pinned = await action({
    ...reviewer,
    type: "role.save",
    harness: "codex",
    model: engineer.model,
    thinking: engineer.thinking,
  });
  assert.equal(
    pinned.state.roles.find((r) => r.id === reviewer.id).useProviderDefaults,
    false,
  );
  const queue = await action({
    type: "job.queue",
    issueId: "plt-33",
    roleId: engineer.id,
  });
  const connection = await request("/api/connections", {
    label: "Laptop",
    operationId: crypto.randomUUID(),
  });
  const claim = (model, effort) =>
    request(
      "/api/runner/claim",
      {
        capabilities: [
          {
            harness: "codex",
            model,
            efforts: [effort],
            isDefault: true,
            defaultEffort: effort,
          },
        ],
        operationId: crypto.randomUUID(),
      },
      { Authorization: "Bearer " + connection.token },
    );
  const picked = await claim("account-compiler", "high");
  assert.equal(picked.result.id, queue.result);
  assert.deepEqual(
    [
      picked.result.harness,
      picked.result.role.model,
      picked.result.role.thinking,
    ],
    ["codex", "account-compiler", "high"],
  );
  await claim("next-compiler", "low");
  const latest = (await request("/api/workspace")).state;
  assert.equal(
    latest.roles.find((r) => r.id === engineer.id).model,
    "next-compiler",
  );
  assert.equal(
    latest.roles.find((r) => r.id === reviewer.id).model,
    engineer.model,
  );
  const running = latest.jobs.find((j) => j.id === queue.result);
  assert.deepEqual(
    [running.model, running.thinking],
    ["account-compiler", "high"],
  );
  const automatic = await action({
    type: "role.save",
    name: "Build assistant",
    prompt: "Build the project.",
  });
  const role = automatic.state.roles.find((r) => r.id === automatic.result);
  assert.deepEqual(
    [role.model, role.thinking, role.useProviderDefaults],
    ["next-compiler", "low", true],
  );
});

test("obsolete starter selections are repaired and complete custom selections stay pinned on upgrade", () => {
  const s = createInitialState();
  for (const role of s.roles) delete role.useProviderDefaults;
  const [chief, engineer, reviewer, prototype] = s.roles;
  Object.assign(chief, {
    harness: "claude",
    model: "fable",
    thinking: "xhigh",
  });
  Object.assign(engineer, { harness: "", model: "gpt-5.4", thinking: "high" });
  Object.assign(prototype, {
    harness: "agy",
    model: "gemini-3-pro",
    thinking: "medium",
  });
  Object.assign(reviewer, { model: "private-reviewer", thinking: "max" });
  upgradeWorkspace(s);
  for (const role of [engineer, prototype]) {
    assert.ok(role.useProviderDefaults);
    assert.ok(
      modelChoices([], role.id, role.harness)
        .get(role.model)
        ?.has(role.thinking),
    );
  }
  assert.deepEqual(
    [chief.model, chief.thinking, chief.useProviderDefaults],
    ["fable", "xhigh", false],
  );
  assert.deepEqual(
    [reviewer.model, reviewer.thinking, reviewer.useProviderDefaults],
    ["private-reviewer", "max", false],
  );
  assert.deepEqual(upgradeWorkspace(structuredClone(s)), s);
});

test("upgrading pre-harness roles preserves selections and holds ambiguous work until a harness is chosen", () => {
  const s = connectedWorkspace();
  const [chief, engineer, designer, prototyper] = s.roles;
  for (const role of s.roles) delete role.harness;
  engineer.model = "custom-shared";
  designer.model = "custom-unique";
  prototyper.model = prototyper.thinking = "";
  s.credentials[0].capabilities = [
    { harness: "codex", model: engineer.model, efforts: [engineer.thinking] },
    { harness: "agy", model: engineer.model, efforts: [engineer.thinking] },
    { harness: "claude", model: designer.model, efforts: [designer.thinking] },
  ];
  const jobId = domain(s, {
    type: "job.queue",
    roleId: engineer.id,
    issueId: "plt-33",
  });
  upgradeWorkspace(s);
  assert.equal(chief.harness, "builtin");
  assert.equal(designer.harness, "claude");
  assert.equal(prototyper.harness, "agy");
  assert.ok(prototyper.model && prototyper.thinking);
  assert.deepEqual([engineer.harness, engineer.model], ["", "custom-shared"]);
  assert.equal(claimJob(s, s.credentials[0]), null);
  domain(s, { ...engineer, type: "role.save", harness: "agy" });
  assert.equal(claimJob(s, s.credentials[0]).id, jobId);
  assert.deepEqual(upgradeWorkspace(structuredClone(s)), s);
});

test("workspace administrators receive a one-time setup command with only the provider token", async () => {
  const storage = new TestStorage();
  const request = client(storage);
  const body = { kind: "local", operationId: crypto.randomUUID() };
  const pairing = await request("/api/connections", body);
  assert.equal(pairing.status, 200);
  assert.ok(pairing.token);
  const { stdout } = await promisify(execFile)("/bin/sh", [
    "-c",
    [
      'node() { printf "%s\\n" "$BITBAY_URL" "$BITBAY_RUNNER_TOKEN" "$1"; }',
      pairing.setupCommand,
    ].join("\n"),
  ]);
  assert.deepEqual(stdout.trimEnd().split("\n"), [
    base,
    pairing.token,
    "bitbay-runner.mjs",
  ]);
  assert.doesNotMatch(pairing.setupCommand, /SITE_TOKEN|factory-test/);
  const replay = await request("/api/connections", body);
  assert.equal(replay.id, pairing.id);
  assert.equal(replay.token, null);
  assert.equal(replay.setupCommand, null);
  const pair = (header) =>
    request(
      "/api/connections",
      { ...body, operationId: crypto.randomUUID() },
      header,
    );
  const otherMember = await pair({ "X-Test-Member": "u2" });
  assert.ok(otherMember.token && otherMember.setupCommand.includes(otherMember.token));
  assert.equal((await pair({ "X-Test-Member": "" })).status, 401);
  assert.equal(
    (await pair({ Origin: "https://elsewhere.test" })).status,
    403,
  );
  for (const value of [
    JSON.stringify(await request("/api/workspace")),
    ...[...storage.objects.values()].map((x) => x.body.toString()),
  ]) {
    assert.ok(!value.includes(pairing.token) && !value.includes(otherMember.token));
  }
});

test("arrival policy queues creations, moves, approved drafts and repeats exactly once", async () => {
  const storage = new TestStorage(),
    request = client(storage);
  const { state } = await request("/api/workspace");
  const steps = state.projects[0].steps;
  steps.find((st) => st.id === "design").runPolicy = "arrival";
  steps.find((st) => st.id === "build").runPolicy = "manual";
  const act = (cmd) =>
    request("/api/actions", { operationId: crypto.randomUUID(), ...cmd });
  assert.equal(
    (await act({ type: "workflow.save", projectId: "platform", steps })).state
      .jobs.length,
    0,
  );
  const cmd = {
    type: "issue.create",
    projectId: "platform",
    title: "Incoming",
    stepId: "design",
    assignee: "antigravity",
    operationId: crypto.randomUUID(),
  };
  const [created, replay] = await Promise.all([act(cmd), act(cmd)]);
  assert.equal(created.result, replay.result);
  const [run] = created.state.jobs;
  assert.equal(run.roleId, "antigravity");
  assert.equal(created.state.jobs.length, 1);
  const move = { type: "issue.move", issueId: created.result };
  const parked = await act({ ...move, from: "design", stepId: "build" });
  assert.equal(parked.state.jobs[0].status, "cancelled");
  assert.equal(parked.state.jobs.length, 1);
  const edited = await act({
    type: "issue.edit",
    issueId: created.result,
    stepId: "design",
    assignee: "claude",
  });
  assert.equal(edited.state.jobs[0].roleId, "claude");
  assert.equal((await act({ ...move, stepId: "design" })).state.jobs.length, 2);
  const plan = await act({
    type: "chief.chat",
    projectId: "platform",
    body: "Build an editor",
  });
  const draft = plan.state.chats.find((m) => m.id === plan.result).proposals[0];
  const approved = await act({
    type: "chief.approve",
    messageId: plan.result,
    ids: [draft.id],
    edits: { [draft.id]: { stepId: "design" } },
  });
  assert.equal(
    approved.state.jobs.filter(
      (j) => j.issueId === approved.result[0] && j.status === "queued",
    ).length,
    1,
  );

  const s = connectedWorkspace();
  const build = s.projects[0].steps.find((st) => st.id === "build");
  build.next.push("build");
  build.runPolicy = "arrival";
  const id = domain(s, {
    type: "issue.create",
    title: "Repeatable",
    stepId: "build",
    projectId: "platform",
  });
  const first = claimJob(s, s.credentials[0]);
  reportJob(s, s.credentials[0], {
    id: first.id,
    lease: first.lease,
    type: "complete",
    nextStep: "build",
    summary: "One pass",
  });
  assert.equal(
    s.jobs.filter((j) => j.issueId === id && j.status === "queued").length,
    1,
  );
  const again = claimJob(s, s.credentials[0]);
  build.runPolicy = "manual";
  reportJob(s, s.credentials[0], {
    id: again.id,
    lease: again.lease,
    type: "complete",
    nextStep: "build",
    summary: "Finished",
  });
  assert.ok(s.jobs.every((j) => j.status === "completed"));
});

test("legacy workspaces preserve roles, pending tasks and the scope of issued tokens", () => {
  const s = createInitialState();
  s.profiles = s.roles.map((role, i) => ({
    id: role.id,
    name: i === 1 ? "Release engineer" : role.name,
    prompt: role.prompt,
    role: role.description,
    provider: ["Built-in", "Codex", "Claude", "Antigravity"][i],
    model: i ? "shared-model" : "Workspace planner",
    thinking: "Standard",
  }));
  delete s.roles;
  const [project] = s.projects;
  for (const st of project.steps) delete st.runPolicy;
  s.jobs = ["codex", "claude"].map((profileId, i) => ({
    id: "legacy-" + i,
    profileId,
    projectId: project.id,
    issueId: i ? "plt-30" : "plt-33",
    stepId: "build",
    status: "queued",
  }));
  s.credentials.push({
    id: "old",
    label: "My old runner",
    hash: "secret-hash",
    profileId: "codex",
  });
  upgradeWorkspace(s);
  const provider = s.credentials[0];
  assert.equal(s.roles[1].name, "Release engineer");
  assert.equal(s.roles[1].thinking, "medium");
  assert.equal(project.steps[0].runPolicy, "handoff");
  assert.equal(provider.roleId, "codex");
  assert.equal(claimJob(s, provider), null);
  provider.capabilities = [
    { harness: "codex", model: "shared-model", efforts: ["medium"] },
  ];
  assert.equal(claimJob(s, provider).id, "legacy-0");
  assert.equal(claimJob(s, provider), null);
  assert.ok(!JSON.stringify(publicState(s)).includes("secret-hash"));
  assert.deepEqual(upgradeWorkspace(structuredClone(s)), s);
});

test("local CLI discovery drives the exact model, effort and prompt used for a run", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bitbay-harnesses-"));
  const hook = join(dir, "transport.mjs");
  const script = `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { basename } from "node:path";
const harness = basename(process.argv[1]), args = process.argv.slice(2);
if (process.env.BITBAY_RUNNER_TOKEN || process.env.BITBAY_SITE_TOKEN) throw Error("Credential exposed to CLI");
const emit = (value) => console.log(JSON.stringify(value));
if (args[0] === "app-server" || (harness === "claude" && args.includes("--input-format"))) {
  for await (const line of createInterface({input: process.stdin})) {
    const req = JSON.parse(line);
    if (req.method === "initialize") emit({id: req.id, result: {}});
    if (req.method === "account/read")
      emit({id: req.id, result: {requiresOpenaiAuth: true, account: process.env.TEST_SIGNED_OUT ? null : {type:"apiKey"}}});
    if (req.method === "model/list") {
      const extra = req.params.cursor === "next";
      emit({ id: req.id, result: {
        data: [{model: extra ? "hidden-model" : "compiler", hidden: extra, isDefault: !extra, defaultReasoningEffort: "xhigh",
          supportedReasoningEfforts: [{reasoningEffort: "xhigh"}]}],
        nextCursor: extra ? null : "next",
      }});
    }
    if (req.type === "control_request") emit({type: "control_response", response: {
      request_id: req.request_id, response: {models: [
        {value: "default", resolvedModel: "reviewer-v2", supportedEffortLevels: ["max"]},
        {value: "reviewer", resolvedModel: "reviewer-v2", supportedEffortLevels: ["max"]}, {value: "fixed", supportsEffort: false}
      ]}
    }});
  }
} else if (args[0] === "auth") {
  emit({loggedIn: !process.env.TEST_SIGNED_OUT});
} else if (args[0] === "models") {
  console.log("design-high    Design (High)\\ndesign-low     Design (Low)\\nauto-router    Auto Router");
} else {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  if (harness === "claude" && process.env.CLAUDE_CODE_EFFORT_LEVEL) throw Error("Inherited effort overrides the selected role");
  writeFileSync("invocation.json", JSON.stringify({harness, args, input}));
  const output = JSON.stringify({summary: "Done"});
  if (harness === "codex") {
    if (!args.includes("--json")) throw Error("Expected JSON event stream");
    emit({type:"thread.started",thread_id:"thread-1"});
    emit({type:"item.started",item:{id:"cmd-1",type:"command_execution",command:"npm test"}});
    emit({type:"item.completed",item:{id:"cmd-1",type:"command_execution",command:"npm test",
      aggregated_output:"checked".repeat(14000)+"last output line",api_key:"test-private-key"}});
    emit({type:"turn.completed",usage:{input_tokens:18,cached_input_tokens:3,output_tokens:5}});
    if (process.env.TEST_FAIL_AFTER_TOOLS === "yes") process.exitCode = 1;
    else writeFileSync(args[args.indexOf("--output-last-message")+1], output);
  } else if (harness === "agy") {
    for (const state of ["ACTIVE","DONE"])
      emit({event:"step_update",step_update:{step_type:"tool",tool_name:"run_command",step_index:2,state}});
    emit({event:"result",result:{status:"SUCCESS",response:output,usage:{input_tokens:18,output_tokens:5,cache_read_tokens:3,total_tokens:23}}});
  } else {
    if (args[args.indexOf("--output-format")+1] !== "stream-json") throw Error("Expected JSON event stream");
    emit({type:"assistant",message:{id:"message-1",content:[{type:"tool_use",id:"tool-1",name:"Read",input:{file_path:"README.md"}}]}});
    emit({type:"user",message:{content:[{type:"tool_result",tool_use_id:"tool-1",content:"test output"}]}});
    emit({type:"result",result:output,usage:{input_tokens:15,cache_read_input_tokens:3,output_tokens:5}});
  }
}`;
  try {
    for (const harness of ["codex", "claude", "agy"])
      await writeFile(join(dir, harness), script, { mode: 0o755 });
    await writeFile(
      hook,
      `import { writeFileSync, appendFileSync } from "node:fs";
      globalThis.fetch = async (url, opts) => {
        const body = JSON.parse(opts.body);
        if (url.pathname.endsWith("/claim")) {
          writeFileSync("catalog.json", JSON.stringify(body.capabilities));
          if (process.env.TEST_SIGNED_OUT) return Response.json({result: null});
          return Response.json({result:{id:"job",sessionId:"attempt",lease:"private-lease",harness:process.env.TEST_HARNESS,
            role:{id:"role",name:"Role",model:process.env.TEST_MODEL,thinking:process.env.TEST_EFFORT,
              prompt:"Review the release."},issue:{key:"TEST-42"}}});
        }
        if (url.pathname.endsWith("/trace")) appendFileSync("trace-pages.jsonl", JSON.stringify(body)+"\\n");
        else writeFileSync("last-report.json", JSON.stringify(body));
        return Response.json({result:true});
      };`,
    );
    for (const [harness, model, thinking, cliModel, fail] of [
      ["codex", "compiler", "xhigh", "compiler"],
      ["codex", "compiler", "xhigh", "compiler", true],
      ["claude", "reviewer", "max", "reviewer"],
      ["claude", "reviewer-v2", "max", "reviewer-v2"],
      ["claude", "fixed", "default", "fixed"],
      ["agy", "design", "low", "design-low"],
      ["agy", "auto-router", "default", "auto-router"],
      ["agy", "design", "max", null],
    ]) {
      await rm(join(dir, "invocation.json"), { force: true });
      await rm(join(dir, "trace-pages.jsonl"), { force: true });
      await promisify(execFile)(
        process.execPath,
        ["--import", hook, resolve("public/bitbay-runner.mjs")],
        {
          cwd: dir,
          env: {
            ...process.env,
            PATH: dir + ":" + process.env.PATH,
            BITBAY_URL: base,
            BITBAY_RUNNER_TOKEN: "test-local-provider",
            BITBAY_ONCE: "1",
            CLAUDE_CODE_EFFORT_LEVEL: "low",
            TEST_HARNESS: harness,
            TEST_FAIL_AFTER_TOOLS: fail ? "yes" : "no",
            TEST_MODEL: model,
            TEST_EFFORT: thinking,
          },
          timeout: 10000,
        },
      );
      const advertised = JSON.parse(await readFile(join(dir, "catalog.json")));
      assert.ok(!advertised.some((m) => m.model === "hidden-model"));
      assert.equal(
        advertised.find((m) => m.harness === "codex" && m.isDefault)
          ?.defaultEffort,
        "xhigh",
      );
      assert.equal(
        advertised.find((m) => m.harness === "claude" && m.isDefault)?.model,
        "reviewer-v2",
      );
      const report = JSON.parse(await readFile(join(dir, "last-report.json")));
      if (!cliModel) {
        assert.equal(report.type, "failed");
        await assert.rejects(readFile(join(dir, "invocation.json")), {
          code: "ENOENT",
        });
        continue;
      }
      assert.ok(
        advertised.some(
          (m) =>
            m.model === model &&
            m.harness === harness &&
            m.efforts.includes(thinking),
        ),
      );
      assert.equal(report.type, fail ? "failed" : "complete", report.summary);
      const pages = (await readFile(join(dir, "trace-pages.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.equal(pages.at(-1).usage.total, 23);
      assert.equal(pages.at(-1).usage.input, 18);
      assert.equal(pages.at(-1).usage.output, 5);
      assert.equal(pages.at(-1).toolCalls, 1);
      if (harness === "codex") assert.equal(pages.at(-1).providerSessionId, "thread-1");
      assert.deepEqual(
        pages.map((p) => p.page),
        pages.map((_, i) => i),
      );
      const entries = pages.flatMap((p) => p.entries);
      assert.ok(entries.some((e) => e.kind === "tool"));
      assert.doesNotMatch(
        JSON.stringify(entries),
        /private-lease|test-private-key|test-local-provider/,
      );
      if (harness === "codex") {
        assert.ok(pages.length > 1);
        assert.match(
          entries
            .filter((e) => e.kind === "tool")
            .map((e) => e.text)
            .join(""),
          /last output line/,
        );
      }
      const invocation = JSON.parse(
        await readFile(join(dir, "invocation.json")),
      );
      assert.equal(invocation.harness, harness);
      assert.equal(
        invocation.args[invocation.args.indexOf("--model") + 1],
        cliModel,
      );
      assert.ok(invocation.input.includes("TEST-42"));
      assert.ok(!invocation.input.includes("private-lease"));
      assert.ok(
        (invocation.input + invocation.args.join(" ")).includes(
          "Review the release.",
        ),
      );
      if (harness === "codex")
        assert.ok(invocation.args.includes('model_reasoning_effort="xhigh"'));
      if (harness === "claude") {
        if (thinking === "default")
          assert.ok(!invocation.args.includes("--effort"));
        else
          assert.equal(
            invocation.args[invocation.args.indexOf("--effort") + 1],
            thinking,
          );
      }
    }
    await promisify(execFile)(
      process.execPath,
      ["--import", hook, resolve("public/bitbay-runner.mjs")],
      {
        cwd: dir,
        env: {
          ...process.env,
          PATH: dir + ":" + process.env.PATH,
          BITBAY_URL: base,
          BITBAY_RUNNER_TOKEN: "test-local-provider",
          BITBAY_ONCE: "1",
          TEST_SIGNED_OUT: "1",
        },
        timeout: 10000,
      },
    );
    const signedOut = JSON.parse(await readFile(join(dir, "catalog.json")));
    assert.deepEqual([...new Set(signedOut.map((m) => m.harness))], ["agy"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("switching back to the built-in planner answers pending briefings and recovers an expired briefing", () => {
  const s = connectedWorkspace(),
    chief = s.roles.find((r) => r.id === "chief");
  const builtIn = { ...chief, type: "role.save" };
  domain(s, {
    ...builtIn,
    harness: "claude",
    model: "sonnet",
    thinking: "high",
  });
  for (const body of ["Summarize the board", "Add a settings panel"])
    domain(s, { type: "chief.chat", projectId: "platform", body });
  const claimed = claimJob(s, s.credentials[0]);
  domain(s, builtIn);
  assert.equal(s.jobs[0].status, "completed");
  assert.ok(s.chats.at(-1).proposals.length);
  const interrupted = s.jobs.find((j) => j.id === claimed.id);
  interrupted.expires = Date.now() - 1;
  assert.equal(claimJob(s, s.credentials[0]), null);
  assert.equal(interrupted.status, "completed");
  assert.match(
    s.chats.find((m) => m.id === interrupted.messageId).body,
    /open issues/,
  );
});

test("an edited CoS proposal keeps its request, planning session, stages and every attempt after completion", () => {
  const s = connectedWorkspace(),
    provider = s.credentials[0];
  domain(s, {
    ...s.roles[0],
    type: "role.save",
    harness: "claude",
    model: "sonnet",
    thinking: "high",
  });
  const intent = "Explain the cost of a release before approval";
  const messageId = domain(s, {
    type: "chief.chat",
    projectId: "platform",
    body: intent,
  });
  const planning = claimJob(s, provider);
  reportJob(s, provider, {
    ...planning,
    type: "complete",
    summary: "Surface the estimate at review.",
    proposals: [
      {
        title: "Estimate release cost",
        description: "Include provider usage.",
        stepId: "build",
      },
    ],
  });
  const reply = s.chats.find((m) => m.id === messageId);
  const proposal = reply.proposals[0];
  const [id] = domain(s, {
    type: "chief.approve",
    messageId,
    ids: [proposal.id],
    edits: {
      [proposal.id]: {
        title: "Show estimated release cost",
        description: "Display on the review screen.",
      },
    },
  });
  const issue = s.issues.find((i) => i.id === id);
  domain(s, {
    type: "issue.edit",
    issueId: id,
    title: "Final release estimate",
    description: "Revised",
  });
  const jobId = domain(s, { type: "job.queue", issueId: id, roleId: "codex" });
  const first = claimJob(s, provider);
  assert.equal(first.lineage[0].intent, intent);
  s.jobs.find((j) => j.id === jobId).expires = Date.now() - 1;
  const retry = claimJob(s, provider);
  assert.notEqual(retry.sessionId, first.sessionId);
  assert.throws(
    () => reportJob(s, provider, { ...first, type: "update", body: "stale" }),
    /no longer holds/,
  );
  reportJob(s, provider, {
    ...retry,
    type: "complete",
    summary: "Added and verified the estimate.",
    nextStep: "review",
    followups: [{ title: "Expand the cost breakdown", stepId: "build" }],
  });
  const child = s.issues.find((i) => i.parentId === id);
  const project = s.projects[0];
  const steps = structuredClone(project.steps);
  steps.find((st) => st.id === "build").name = "Implementation";
  domain(s, { type: "workflow.save", projectId: project.id, steps });
  const role = s.roles.find((r) => r.id === "codex");
  domain(s, { ...role, type: "role.save", name: "Release engineer" });
  domain(s, { type: "issue.done", issueId: id, done: true });
  domain(s, { type: "issue.done", issueId: id, done: false });
  domain(s, { type: "issue.done", issueId: id, done: true });
  s.events = []; // The rolling board feed is no longer the source of this history.
  const reloaded = upgradeWorkspace(JSON.parse(JSON.stringify(s)));
  const history = issueLifecycle(
    reloaded,
    reloaded.issues.find((i) => i.id === id),
  );
  assert.equal(history.origin.request.body, intent);
  assert.equal(history.origin.proposal.id, proposal.id);
  assert.equal(history.origin.proposal.title, "Estimate release cost");
  assert.equal(history.origin.title, "Show estimated release cost");
  assert.equal(history.origin.actor.name, user.name);
  assert.equal(history.origin.briefing.planner.model, "sonnet");
  assert.deepEqual(
    history.jobs.map((j) => j.id),
    [planning.id, jobId],
  );
  const sessions = history.jobs[1].sessions;
  assert.deepEqual(
    sessions.map((a) => a.status),
    ["interrupted", "completed"],
  );
  assert.ok(
    sessions.every(
      (a) => a.role.name === "Software engineer" && a.stage.name === "Build",
    ),
  );
  assert.equal(sessions[1].summary, "Added and verified the estimate.");
  assert.deepEqual(
    history.history.map((e) => e.label),
    [
      "Issue created",
      "Stage handoff",
      "Issue completed",
      "Issue reopened",
      "Issue completed",
    ],
  );
  const childHistory = issueLifecycle(s, child);
  assert.equal(childHistory.origin.sourceSessionId, retry.sessionId);
  assert.equal(childHistory.ancestors[0].intent, intent);
  assert.equal(childHistory.jobs[0].id, jobId);
  const childJob = domain(s, {
    type: "job.queue",
    issueId: child.id,
    roleId: "codex",
  });
  claimJob(s, provider);
  domain(s, { type: "job.cancel", id: childJob });
  assert.equal(
    issueLifecycle(s, child).jobs.at(-1).sessions[0].status,
    "cancelled",
  );
  const detached = structuredClone(s);
  detached.chats = [];
  const independent = issueLifecycle(detached, detached.issues.find((i) => i.id === id));
  assert.equal(independent.origin.request.body, intent);
  assert.equal(independent.origin.briefing.body, "Surface the estimate at review.");
  assert.equal(independent.origin.hasThread, false);
  assert.equal(independent.jobs[0].id, planning.id);
  const historical = structuredClone(s);
  const old = historical.issues.find((i) => i.id === issue.id);
  delete old.origin;
  delete old.history;
  delete historical.chats.find((m) => m.id === messageId).requestId;
  assert.equal(issueLifecycle(historical, old).origin.request.body, intent);
  const seed = issueLifecycle(
    s,
    s.issues.find((i) => i.id === "plt-32"),
  );
  assert.equal(seed.origin.kind, "historical");
  assert.match(
    lifecycleView({ lifecycle: seed }),
    /original request was not recorded/,
  );
});

test("project setup previews all patterns, keeps occupied stages and atomically configures project roles", async () => {
  const storage = new TestStorage(),
    request = client(storage);
  const action = (cmd) =>
    request("/api/actions", { operationId: crypto.randomUUID(), ...cmd });
  const ask = (body) =>
    action({ type: "chief.chat", projectId: "platform", body });
  const draft = await ask("Help me set up my stages and agent roles");
  const msg = draft.state.chats.find((m) => m.id === draft.result);
  assert.deepEqual(msg.setup.options, ["swarm", "adversarial", "refinement"]);
  assert.equal(draft.state.roles.length, 4);
  const result = await action({
    type: "chief.applySetup",
    messageId: msg.id,
    topology: "adversarial",
    harnesses: { verifier: "codex" },
  });
  assert.equal(result.status, 200);
  const board = result.state;
  const stages = board.projects[0].steps;
  assert.equal(stages[0].id, "debate-build");
  assert.ok(
    board.issues.every((issue) =>
      stages.some((stage) => stage.id === issue.stepId),
    ),
  );
  assert.equal(board.projects[1].steps[0].id, "intake");
  assert.deepEqual(
    board.roles.filter((r) => r.projectId === "platform").map((r) => r.harness),
    ["codex", "claude", "codex"],
  );
  assert.equal(
    (
      await action({
        type: "chief.applySetup",
        messageId: msg.id,
        topology: "swarm",
      })
    ).status,
    409,
  );
  const next = await ask("Use an evaluator–optimizer");
  const wf = board.projects[0].steps.map((s, i) =>
    i ? s : { ...s, name: "Custom build" },
  );
  await action({ type: "workflow.save", projectId: "platform", steps: wf });
  assert.equal(
    (
      await action({
        type: "chief.applySetup",
        messageId: next.result,
        topology: "refinement",
      })
    ).status,
    409,
  );
});

test("archive, restore and delete handle the final project, stored files and in-flight runs", async () => {
  const storage = new TestStorage();
  storage.delete = async (key) => storage.objects.delete(key);
  const request = client(storage);
  const action = (cmd) =>
    request("/api/actions", { operationId: crypto.randomUUID(), ...cmd });
  const archive = {
    type: "project.archive",
    projectId: "platform",
    confirmName: "Platform v2",
  };
  const staged = await action({
    type: "job.queue",
    issueId: "plt-33",
    roleId: "codex",
  });
  assert.equal(staged.status, 200);
  const form = new FormData();
  form.set("operationId", crypto.randomUUID());
  form.set("issueId", "plt-33");
  form.set("file", new File(["private"], "notes.txt", { type: "text/plain" }));
  const stored = await (
    await api(
      new Request(base + "/api/upload", {
        method: "POST",
        body: form,
        headers: {
          Origin: base,
          "X-Bitbay-Request": "1",
          "X-Test-Member": "u1",
        },
      }),
      storage,
    )
  ).json();
  const key = stored.state.issues
    .find((i) => i.id === "plt-33")
    .artifacts.at(-1).fileKey;
  assert.equal((await action({ ...archive, confirmName: "" })).status, 400);
  const gone = await action(archive);
  assert.equal(gone.state.archivedProjects[0].id, "platform");
  assert.equal(gone.state.issues.length, 0);
  assert.equal((await request("/api/artifacts/" + key)).status, 404);
  assert.equal(
    (
      await action({
        type: "note.add",
        issueId: "plt-33",
        body: "Late comment",
      })
    ).status,
    409,
  );
  const back = await action({ type: "project.restore", projectId: "platform" });
  assert.equal(back.state.issues.length, 10);
  assert.equal(back.state.jobs[0].status, "cancelled");
  assert.equal(
    (await action({ type: "project.delete", projectId: "platform" })).status,
    400,
  );
  for (const project of back.state.projects)
    assert.equal(
      (
        await action({
          type: "project.delete",
          projectId: project.id,
          confirmName: project.name,
        })
      ).status,
      200,
    );
  const state = (await request("/api/workspace")).state;
  assert.equal(state.projects.length, 0);
  assert.equal(state.jobs.length, 0);
  assert.equal(storage.objects.has("files/" + key), false);
  assert.match(
    createWorkspaceViews(
      boardModel(defaultView(state, { role: "owner" })),
    ).shell(),
    /No active projects/,
  );
  assert.equal(
    (await action({ type: "project.create", name: "Fresh", prefix: "NEW" }))
      .state.projects.length,
    1,
  );
});

test("research swarm dispatches independent investigations and includes their findings for synthesis", () => {
  const state = createInitialState();
  const projectId = state.projects[1].id;
  const msg = domain(state, {
    type: "chief.chat",
    projectId,
    body: "Set up a research swarm",
  });
  domain(state, {
    type: "chief.applySetup",
    messageId: msg,
    topology: "swarm",
  });
  const provider = {
    id: "research-machine",
    label: "Research",
    capabilities: state.roles
      .filter((r) => r.projectId === projectId)
      .map((r) => ({
        harness: r.harness,
        model: r.model,
        efforts: [r.thinking],
      })),
  };
  const issueId = domain(state, {
    type: "issue.create",
    projectId,
    title: "Compare release options",
  });
  const lead = claimJob(state, provider);
  assert.equal(lead.issue.id, issueId);
  reportJob(state, provider, {
    id: lead.id,
    lease: lead.lease,
    type: "complete",
    summary: "Split into two questions.",
    followups: [
      { title: "Check evidence", stepId: "swarm-evidence" },
      { title: "Compare alternatives", stepId: "swarm-alternatives" },
    ],
    nextStep: "swarm-synthesis",
  });
  const first = claimJob(state, provider),
    second = claimJob(state, provider);
  assert.notEqual(first.id, second.id);
  assert.equal(first.issue.parentId, issueId);
  assert.equal(second.issue.parentId, issueId);
  for (const job of [first, second])
    reportJob(state, provider, {
      id: job.id,
      lease: job.lease,
      type: "complete",
      nextStep: "swarm-review",
      summary: "Evidence for " + job.issue.title,
    });
  assert.equal(claimJob(state, provider), null);
  const editor = state.roles.find(
    (role) => role.templateKey === "swarm-editor",
  );
  domain(state, { type: "job.queue", issueId, roleId: editor.id });
  assert.ok(
    claimJob(state, provider).followupFindings.every((child) =>
      child.findings.some((note) => note.startsWith("Evidence for")),
    ),
  );
});
