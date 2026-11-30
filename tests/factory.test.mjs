import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createInitialState } from "../src/seed.js";
import { applyCommand, claimJob, reportJob } from "../src/domain.js";
import { handleApi } from "../src/server.js";
import { renderPage } from "../src/page.js";
import { boardModel, defaultView } from "../public/model.js";
import { createWorkspaceViews } from "../public/views.js";

class TestBucket {
  objects = new Map();
  async get(key) {
    await new Promise((resolve) => setImmediate(resolve));
    const obj = this.objects.get(key);
    return obj
      ? {
          ...obj,
          body: obj.bytes,
          json: async () => JSON.parse(obj.bytes.toString()),
        }
      : null;
  }
  async put(key, value, options = {}) {
    await new Promise((resolve) => setImmediate(resolve));
    const old = this.objects.get(key),
      condition = options.onlyIf || {};
    if (condition.etagDoesNotMatch === "*" && old) return null;
    if (condition.etagMatches && old?.etag !== condition.etagMatches)
      return null;
    const obj = {
      etag: crypto.randomUUID(),
      bytes: Buffer.from(value),
      httpMetadata: options.httpMetadata,
      customMetadata: options.customMetadata,
    };
    this.objects.set(key, obj);
    return { etag: obj.etag };
  }
}
const user = { id: "test-engineer", name: "Engineer" };
const domain = (s, cmd) => applyCommand(s, cmd, user);
const base = "https://bitbay.test";
function client(env, userId = "u1") {
  return async function request(path, data, extra = {}) {
    const req = new Request(base + path, {
      method: data ? "POST" : "GET",
      headers: {
        "oai-authenticated-user-id": userId,
        "oai-authenticated-user-full-name": "Test Engineer",
        ...(data ? { Origin: base, "content-type": "application/json" } : {}),
        ...extra,
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    const res = await handleApi(req, env);
    return { status: res.status, ...(await res.json()) };
  };
}

test("concurrent members keep both notes and retries create a single issue", async () => {
  const env = { BUCKET: new TestBucket() },
    a = client(env),
    b = client(env, "u2");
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
  const env = { BUCKET: new TestBucket() };
  const request = client(env);
  await request("/api/actions", {
    type: "issue.create",
    projectId: "platform",
    title: "Review R&D <layout>",
    operationId: crypto.randomUUID(),
  });
  const connection = await request("/api/connections", {
    profileId: "codex",
    label: "Paired runner",
    operationId: crypto.randomUUID(),
  });
  const template = await readFile(
    new URL("../public/index.html", import.meta.url),
    "utf8",
  );
  const html = await renderPage(
    new Request(base, {
      headers: {
        "oai-authenticated-user-id": "alice",
        "oai-authenticated-user-full-name": "Alice",
      },
    }),
    env,
    template,
  );
  assert.match(html, /Review R&amp;D &lt;layout&gt;/);
  assert.match(html, /class="brief-banner"/);
  assert.match(html, /<title>Patchboard · bitbay<\/title>/);
  assert.doesNotMatch(html, /class="boot"/);
  assert.ok(!html.includes(connection.token));
  const snapshot = JSON.parse(
    html.match(
      /<script type="application\/json" id="bitbay-state">([\s\S]*?)<\/script>/,
    )[1],
  );
  assert.equal(snapshot.user.name, "Alice");
  assert.equal(snapshot.state.issues.length, 11);
  assert.ok(!("credentials" in snapshot.state));
});

test("the patch matrix uses the current project's routes, including loops and disconnected steps", () => {
  const state = createInitialState();
  const project = state.projects[1];
  project.steps = [
    {
      id: "design",
      name: "Design & build",
      agents: ["codex"],
      next: ["design", "human"],
    },
    { id: "human", name: "Human review", agents: [], next: [] },
    { id: "canary", name: "Canary", agents: [], next: [] },
  ];
  const view = defaultView(state, user);
  view.projectId = project.id;
  const { shell } = createWorkspaceViews(boardModel(view));
  let html = shell();
  assert.equal([...html.matchAll(/<g class="cable /g)].length, 2);
  assert.match(html, /Design &amp; build to Human review/);
  assert.match(html, /Design &amp; build to Design &amp; build/);
  assert.doesNotMatch(html, /Intake to|to Canary/);
  project.steps[0].next = [];
  html = shell();
  assert.match(html, /No handoff routes configured/);
  assert.doesNotMatch(html, /<g class="cable /);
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
  const s = createInitialState(),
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
    () =>
      domain(s, { type: "job.queue", issueId: "plt-27", profileId: "codex" }),
    /agent assigned/,
  );
  domain(s, { type: "job.queue", issueId: "plt-33", profileId: "codex" });
  domain(s, { type: "job.queue", issueId: "plt-26", profileId: "codex" });
  const run = claimJob(s, "codex");
  assert.ok(run.lease);
  assert.equal(claimJob(s, "codex"), null);
  assert.throws(
    () =>
      reportJob(s, "codex", {
        id: run.id,
        lease: "old",
        type: "complete",
        summary: "Stale",
      }),
    /no longer holds/,
  );
  assert.throws(
    () =>
      reportJob(s, "codex", {
        id: run.id,
        lease: run.lease,
        type: "complete",
        nextStep: "intake",
        summary: "Wrong route",
      }),
    /outside/,
  );
  reportJob(s, "codex", {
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
  const canary = claimJob(s, "codex");
  assert.equal(canary.issue.stepId, "canary");
  reportJob(s, "codex", {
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
  const s = createInitialState();
  domain(s, { type: "job.queue", issueId: "plt-33", profileId: "codex" });
  const first = claimJob(s, "codex");
  s.jobs[0].expires = Date.now() - 1;
  const retry = claimJob(s, "codex");
  assert.notEqual(first.lease, retry.lease);
  domain(s, {
    type: "issue.move",
    issueId: "plt-33",
    stepId: "review",
    from: "build",
  });
  assert.throws(
    () =>
      reportJob(s, "codex", {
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
  const s = createInitialState(),
    p = s.profiles.find((p) => p.id === "chief");
  domain(s, {
    ...p,
    type: "profile.save",
    provider: "Claude",
    model: "sonnet",
  });
  domain(s, { type: "job.queue", issueId: "plt-33", profileId: "codex" });
  const run = claimJob(s, "codex"),
    mid = reportJob(s, "codex", {
      id: run.id,
      lease: run.lease,
      type: "consult",
      body: "Plan a follow-up for consumer documentation.",
    });
  const briefing = claimJob(s, "chief");
  assert.equal(briefing.kind, "brief");
  assert.equal(briefing.profile.provider, "Claude");
  assert.equal(briefing.issue.id, run.issue.id);
  reportJob(s, "chief", {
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

test("file artifacts round trip and write endpoints enforce origin and identity", async () => {
  const env = { BUCKET: new TestBucket() },
    request = client(env),
    oid = crypto.randomUUID();
  const form = new FormData();
  form.set("operationId", oid);
  form.set("issueId", "plt-32");
  form.set(
    "file",
    new File(["Design feedback"], "notes.txt", { type: "text/plain" }),
  );
  const res = await handleApi(
    new Request(base + "/api/upload", {
      method: "POST",
      headers: { Origin: base, "oai-authenticated-user-id": "u1" },
      body: form,
    }),
    env,
  );
  assert.equal(res.status, 200);
  const body = await res.json(),
    file = body.state.issues.find((i) => i.id === "plt-32").artifacts.at(-1);
  const fileRes = await handleApi(
    new Request(base + "/api/artifacts/" + file.fileKey),
    env,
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
      await handleApi(
        new Request(base + "/api/actions", { method: "POST", body: "{}" }),
        env,
      )
    ).status,
    401,
  );
});

test("pair, claim, consult, complete and revoke through the runner HTTP contract", async () => {
  const env = { BUCKET: new TestBucket() },
    request = client(env);
  const conn = await request("/api/connections", {
    profileId: "codex",
    label: "Test runner",
    operationId: crypto.randomUUID(),
  });
  assert.ok(conn.token && !JSON.stringify(conn.state).includes(conn.token));
  await request("/api/actions", {
    type: "job.queue",
    issueId: "plt-33",
    profileId: "codex",
    operationId: crypto.randomUUID(),
  });
  const runCall = (endpoint, body, token = conn.token) =>
    request(
      "/api/runner/" + endpoint,
      { ...body, operationId: crypto.randomUUID() },
      { Authorization: "Bearer " + token },
    );
  assert.equal((await runCall("claim", {}, "not-a-token")).status, 401);
  const { result: job } = await runCall("claim", {});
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
  const attach = await handleApi(
    new Request(base + "/api/runner/artifact", {
      method: "POST",
      headers: { Authorization: "Bearer " + conn.token },
      body: upload,
    }),
    env,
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
      const reports=[];globalThis.fetch=async(url,opts)=>{const body=opts.body instanceof FormData?{type:"artifact",name:opts.body.get("file").name}:JSON.parse(opts.body);let result=true;
      if(new URL(url).pathname.endsWith("/claim"))result={id:"run1",lease:"lease1",issue:{id:"i1",key:"TEST-001",title:"Validate adapter"},profile:{name:"Adapter",provider:"Antigravity",model:"configured-test-model",thinking:"High",prompt:"Validate the adapter."},routes:[],siblings:[]};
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
      console.log(JSON.stringify({summary:"Adapter verified",artifacts:[{name:"result.md",body:"Passed"},{name:"preview.png",path:"preview.png"}]}));`,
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
