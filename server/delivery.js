import { check, byId, field } from "./domain.js";
import { event } from "./state.js";
import { recordMessage, queueWork } from "./chat.js";
import { agentName, reviewers } from "../public/team.js";
import { roleTemplate, starterTemplates, workflowAgent } from "../public/templates.js";
import { hasRole } from "../public/permissions.js";
import { configureTemplate, selectedTemplates } from "./templates.js";
import { laneFor, boardLanes, deliveryLanes } from "../public/workflow.js";
import { projectRepos } from "../public/skills.js";
import { cloudflareInstructions, launchDescription } from "./cloudflare.js";
import { approvalTarget, releaseRunner, rolloutLabel, rolloutPlan } from "../public/rollouts.js";

export function logRun(r, text, kind = "event", actor) {
  r.log ||= [];
  r.log.push({
    id: crypto.randomUUID(),
    at: Date.now(),
    kind,
    text: String(text).slice(0, 2000),
    ...(actor ? { actor } : {}),
  });
  if (r.log.length > 400) r.log.splice(1, r.log.length - 400);
}
export function flowPost(s, i, role, body, extra = {}) {
  const f = i.flow;
  if (!f?.channel) return;
  const ch = s.channels.find((c) => c.id === f.channel && c.kind !== "dm");
  if (!ch) return;
  const parent =
    f.thread && s.messages.find((m) => m.id === f.thread && !m.parent)?.id;
  const id = crypto.randomUUID();
  const run = extra.run && s.runs.find((r) => r.id === extra.run);
  recordMessage(
    s,
    {
      id: "agent:" + role,
      name: run?.template?.name || agentName(role, s),
      agent: role,
      card: { issue: i.id, cycle: f.cycle, ...extra },
    },
    { channel: ch.id, parent, body },
    id,
  );
  if (!parent) f.thread = id;
  return id;
}
// The issue's lane is the cursor. Resolve the next assignment from the board
// at each handoff. A run keeps its original lane and template for the log.
function moveTo(i, lane) {
  i.lane = lane.id;
  i.stage = lane.stage;
  i.updated = Date.now();
}
function nextLane(s, i) {
  const lanes = deliveryLanes(s);
  const current = i.lane || laneFor(i, lanes)?.id;
  const index = lanes.findIndex(l => l.id === current);
  check(index >= 0, "This board step changed. Request a revision.", 409);
  return lanes[index + 1];
}
export function currentRun(s, i) {
  return s.runs.find(r => r.issue === i.id && r.cycle === i.flow?.cycle &&
    r.lane === i.lane && ["Queued", "Running", "Paused"].includes(r.status))
    || s.runs.find(r => r.id === i.flow?.builder);
}
export function schedule(s, r, waitUntil = 0) {
  r.dispatch = (r.dispatch || 0) + 1;
  queueWork(s, "session", "session-" + r.id + "-" + r.dispatch, {
    run: r.id,
    channel: r.id,
    dispatch: r.dispatch,
    ...(waitUntil ? { notBefore: waitUntil } : {}),
  });
}
function newRun(s, i, role, opts = {}) {
  check(s.runs.length < 1500, "Workspace session limit reached.", 409);
  const f = i.flow,
    id = "run-" + crypto.randomUUID().slice(0, 12),
    now = Date.now();
  // Publish, deploy and monitor share the release identity approved for this
  // cycle. The repository still controls the actual deployment target.
  const publisher = ["deploy", "monitor"].includes(role)
    ? s.runs.find((r) => r.id === f.release)
    : null;
  const template =
    opts.template ||
    structuredClone(publisher?.template || roleTemplate(s, role));
  const r = {
    id,
    issue: i.id,
    lane: i.lane,
    laneName: laneFor(i, boardLanes(s))?.name,
    repo: f.repo,
    role,
    cycle: f.cycle,
    executor: "hosted",
    template,
    harness: template.harness === "Hosted" ? "Hosted AI" : template.harness,
    status: "Queued",
    created: now,
    branch: "runs/" + id,
    log: [],
    steers: [],
    artifacts: [],
    ...opts,
  };
  r.steers = [...(f.instructions?.[role] || [])];
  s.runs.unshift(r);
  logRun(
    r,
    "Queued for " + (r.executor === "local" ? r.harness : template.name) + ".",
  );
  event(s, "agent", template.name, "queued a session", i.title, i.id, r.id);
  if (r.executor === "hosted") schedule(s, r, r.notBefore);
  return r;
}
// Only untouched, unpinned starter presets may use the hosted runtime when
// their optional local harness isn't linked. Edited templates stay pinned.
function starterRuntime(s, template) {
  const original = starterTemplates.find(t => t.id === template.id);
  if (template.revision !== 1 || template.harness === "Hosted" ||
      template.harness !== original?.harness || template.providerId ||
      template.model || template.mcpServers?.length ||
      template.systemPrompt !== original.systemPrompt ||
      s.providers.some(p => !p.sample && p.harness === template.harness))
    return template;
  return { ...template, harness: "Hosted", autoRoute: template.id === "engineer" };
}

export function designContext(s, i, excludeLane) {
  return (i.flow?.designs || [])
    .map(id => byId(s.runs, id, "Design session"))
    .filter(r => r.status === "Completed" && r.lane !== excludeLane)
    .map(r => ({
      author: r.template.name, step: r.laneName, summary: r.summary,
      files: r.artifacts.map(({ id, name }) => ({ id, name })),
      mockups: r.mockups,
    }));
}

function build(s, i, lane, opts = {}) {
  const f = i.flow, repo = byId(s.repos, f.repo, "Repository");
  const routing = f.routing || {};
  f.phase = "building";
  const selected = routing.provider && byId(s.providers, routing.provider, "Provider");
  check(selected?.harness !== releaseRunner && routing.harness !== releaseRunner,
    "A release runner cannot build candidates.");
  const intended = routing.builderIdentity ||
    selectedTemplates(s, [routing.builderTemplate || lane.templates?.[opts.index || 0]])[0];
  check(intended.kind === "implementation", "Choose an implementation agent for " + lane.name + ".", 409);
  const developer = routing.builderTemplate ? intended : starterRuntime(s, intended);
  const linked = developer.autoRoute && !routing.harness && !selected &&
    s.providers.find(p => !p.sample && p.harness !== releaseRunner && p.protocol >= 2 && p.seen > Date.now() - 120000);
  const harness = routing.harness || selected?.harness || linked?.harness;
  const builder = harness ? {
    ...developer, harness, providerId: selected?.id || "",
    model: "", effort: "default", mcpServers: [], autoRoute: true,
  } : developer;
  const r = newRun(s, i, "developer", {
    ...configureTemplate(s, builder),
    index: opts.index || 0,
    base: repo.refs.main || null,
    start: opts.start || repo.refs.main || null,
    prompt: repo.cloudflare
      ? (opts.prompt || i.description) + "\n" + cloudflareInstructions(repo.cloudflare)
      : opts.prompt || i.description,
  });
  f.builder = r.id;
  f.candidate = null;
  return r;
}
function enterLane(s, i, lane, opts = {}) {
  check(lane, "The next board step is missing. Check Workflow and request a revision.", 409);
  const f = i.flow;
  moveTo(i, lane);
  if (!f.repo) return;
  if (lane.task === "build") return build(s, i, lane, opts);
  const agents = selectedTemplates(s, lane.templates);
  if (lane.task === "design") {
    f.phase = "designing";
    const repo = byId(s.repos, f.repo, "Repository");
    return agents.map(t => {
      const run = newRun(s, i, "mockup", {
        template: structuredClone(starterRuntime(s, t)),
        base: repo.refs.main || null, start: opts.start || repo.refs.main || null,
        prompt: opts.prompt || i.description,
      });
      (f.designs ||= []).push(run.id);
      return run;
    })[0];
  }
  const c = f.candidate;
  check(c, "A review step needs a build earlier on the board.", 409);
  f.phase = "reviewing";
  return agents.map(t => {
    const specialist = workflowAgent(t)?.id;
    const role = reviewers.includes(specialist) ? specialist : "review-" + t.id;
    const run = newRun(s, i, role, {
      template: structuredClone(starterRuntime(s, t)),
      base: c.base, head: c.head, build: c.run,
      prompt: "Review " + i.id + " at " + c.head,
    });
    f.reviews[role] = run.id;
    return run;
  })[0];
}

export function completeDesign(s, i, r, report) {
  const f = i.flow;
  if (f?.cycle !== r.cycle || !f.designs?.includes(r.id) ||
      r.lane !== i.lane || !["Running", "Queued"].includes(r.status)) return;
  check(report.mockups?.length && report.artifacts?.length === report.mockups.length,
    "The design step needs an attached mockup.", 422);
  Object.assign(r, report, { status: "Completed", completed: Date.now() });
  logRun(r, r.summary, "result", r.template.name);
  i.updated = r.completed;
  flowPost(s, i, "template:" + r.template.id,
    i.id + " · Attached " + r.artifacts.map(a => a.name).join(", ") + ". " + r.summary, { run: r.id });
  if (f.phase !== "designing" ||
      f.designs.some(id => byId(s.runs, id, "Design session").status !== "Completed")) return;
  if (byId(s.repos, f.repo, "Repository").refs.main !== r.base) {
    f.phase = "blocked";
    f.error = "Main advanced during design. Request a revision to refresh the mockups.";
    return;
  }
  enterLane(s, i, nextLane(s, i), { start: r.start, prompt: r.prompt });
}

export function finishDelegation(s, run, status, summary, head) {
  run.status = status;
  run.summary = String(summary || status).slice(0, 10000);
  run.completed = Date.now();
  run.head = head || run.start;
  logRun(
    run,
    run.summary,
    status === "Failed" ? "error" : "result",
    run.template.name,
  );
  if (
    run.thread &&
    s.messages.length < 5000 &&
    s.messages.some((m) => m.id === run.thread && !m.deleted)
  ) {
    recordMessage(
      s,
      {
        id: "agent:" + run.template.id,
        name: run.template.name,
        agent: "template:" + run.template.id,
        card: { issue: run.issue, run: run.id },
      },
      {
        channel: run.channel,
        parent: run.thread,
        body: run.issue + " · " + status + "\n" + run.summary,
      },
      crypto.randomUUID(),
    );
  }
}
export function delegateTemplates(s, i, b, user) {
  const repo = byId(s.repos, b.repo, "Repository");
  const ids = b.templateIds ?? laneFor(i, boardLanes(s))?.templates;
  check(
    ids?.length,
    "Select a worker template or configure suggested agents for this workflow stage.",
  );
  const templates = selectedTemplates(s, ids);
  check(
    s.runs.length + templates.length <= 1500,
    "Workspace session limit reached.",
    409,
  );
  const runs = templates.map((t) => {
    const id = "run-" + crypto.randomUUID().slice(0, 12);
    const run = {
      id,
      issue: i.id,
      repo: repo.id,
      role: "delegate",
      ...configureTemplate(s, t),
      status: "Queued",
      ...user.delegationThread,
      branch: "runs/" + id,
      base: repo.refs.main,
      start: repo.refs.main,
      created: Date.now(),
      log: [],
      steers: [],
      artifacts: [],
      prompt: b.prompt
        ? field(b.prompt, "delegation instructions", 5000)
        : i.description,
      delegatedBy: user.name,
    };
    s.runs.unshift(run);
    logRun(
      run,
      user.name + " delegated to " + t.name + " (revision " + t.revision + ").",
    );
    event(s, "agent", user.name, "delegated to " + t.name, i.title, i.id, id);
    if (run.executor === "hosted") schedule(s, run);
    return id;
  });
  return { id: runs[0], runs };
}

function startLane(s, i, opts = {}) {
  const lanes = deliveryLanes(s), f = i.flow;
  const buildIndex = lanes.findIndex(l => l.task === "build");
  const reviewIndex = lanes.findIndex(l => l.task === "review");
  const missing = lanes.find(l => !(l.task === "build" && f.routing?.builderTemplate) &&
    (!l.templates?.length || l.templates.length > 6 ||
      (l.task === "build" && selectedTemplates(s, l.templates).some(t => t.kind !== "implementation"))));
  if (missing || buildIndex < 0 || reviewIndex < buildIndex ||
      lanes.slice(reviewIndex).some(l => l.task !== "review")) {
    if (lanes[0]) moveTo(i, lanes[0]);
    if (f.repo) f.phase = "blocked";
    f.error = missing
      ? "Check the agents assigned to " + missing.name + " in Workflow, then request a revision."
      : "The board needs a build followed by review. Check Workflow, then request a revision.";
    return;
  }
  delete f.error;
  const first = opts.lane || lanes[0];
  f.assignment = opts.prompt || f.routing?.prompt;
  return enterLane(s, i, first, { ...opts, prompt: f.assignment });
}
export function startFlow(s, i, b = {}, user) {
  if (i.flow) return { id: i.id, run: currentRun(s, i)?.id };
  let builderIdentity;
  if (b.builderTemplate) {
    const [t] = selectedTemplates(s, [b.builderTemplate]);
    check(
      t.kind === "implementation",
      "Select an implementation template for the delivery builder.",
    );
    configureTemplate(s, t);
    builderIdentity = structuredClone(t);
    check(
      !b.harness && !b.provider,
      "A builder template already specifies its harness and provider.",
    );
  }
  const source = i.source && s.messages.find((m) => m.id === i.source),
    ch =
      s.channels.find(
        (c) => c.id === (b.channel || source?.channel) && c.kind !== "dm",
      ) || s.channels.find((c) => c.kind !== "dm");
  const projects = projectRepos(s);
  const inferred =
    ch?.repo ||
    projects.find((r) => source?.body?.includes(r.name))?.id ||
    projects[0]?.id;
  const repo = b.repo ? byId(s.repos, b.repo, "Repository").id : inferred;
  i.flow = {
    phase: "waiting",
    cycle: 1,
    repo: repo || null,
    channel: ch?.id,
    thread: ch?.id === source?.channel ? source.parent || source.id : null,
    openedBy: user?.id,
    openedByName: user?.name,
    reviews: {},
    started: Date.now(),
    routing: {
      ...(b.prompt ? { prompt: String(b.prompt).slice(0, 5000) } : {}),
      ...(b.builderTemplate
        ? { builderTemplate: b.builderTemplate, builderIdentity }
        : {}),
      ...(b.harness ? { harness: b.harness } : {}),
      ...(b.provider ? { provider: b.provider } : {}),
    },
  };
  if (!i.flow.thread && ch)
    flowPost(
      s,
      i,
      "chief",
      i.id +
        " · " +
        i.title +
        ". Follow the board handoffs in this thread.",
    );
  const first = startLane(s, i);
  return { id: i.id, run: first?.id };
}
export function resumeWaiting(s, repo) {
  for (const i of s.issues.filter((i) => i.flow?.phase === "waiting")) {
    i.flow.repo = repo;
    startLane(s, i);
  }
}
export function sessionControl(s, user, b) {
  const r = byId(s.runs, b.id, "Session"),
    text = field(b.text, "steering instructions", 4000);
  check(
    ["Queued", "Running", "Paused"].includes(r.status),
    "This session has finished. Request a revision from the issue.",
    409,
  );
  check(
    !["release", "deploy"].includes(r.role) || r.status !== "Running",
    "An approved release is publishing. Open a revision after publication.",
    409,
  );
  (r.steers ||= []).push({
    id: crypto.randomUUID(),
    by: user.name,
    at: Date.now(),
    text,
  });
  check(r.steers.length <= 80, "Session steering limit reached.");
  logRun(r, text, "instruction", user.name);
  if (r.sample && user.demo) r.nextDemoStep ??= Date.now() + 2000;
  return { id: r.id };
}
export function completeBuild(s, i, r, head, summary) {
  const f = i.flow;
  if (!f || f.builder !== r.id || f.cycle !== r.cycle || f.phase !== "building") return;
  const repo = byId(s.repos, r.repo, "Repository");
  check(
    head && repo.refs.main === r.base,
    "Main advanced. Request a revision against the new head.",
    409,
  );
  r.status = "Review";
  r.head = head;
  r.summary = summary;
  r.completed = Date.now();
  repo.refs[r.branch] = head;
  const lane = laneFor(i, boardLanes(s));
  const index = (r.index || 0) + 1;
  if (!f.routing?.builderTemplate && lane.task === "build" && index < lane.templates?.length) {
    build(s, i, lane, { index, start: head, prompt: f.assignment });
    return;
  }
  f.candidate = { base: r.base, head, branch: r.branch, run: r.id, cycle: f.cycle };
  logRun(r, "Candidate " + head.slice(0, 10) + " is ready.");
  const next = nextLane(s, i);
  enterLane(s, i, next, { start: head, prompt: f.assignment });
  flowPost(s, i, "developer", i.id + " moved to " + next.name + ". " + summary, { run: r.id, head });
}
export function completeReview(s, i, r, report) {
  if (!["Queued", "Running"].includes(r.status)) return;
  r.status = "Completed";
  i.updated = r.completed = Date.now();
  r.verdict = report.verdict;
  r.summary = report.summary;
  r.findings = report.findings || [];
  logRun(r, report.summary, "result", r.template?.name || agentName(r.role));
  const f = i.flow;
  if (
    f.cycle !== r.cycle ||
    f.reviews[r.role] !== r.id ||
    f.phase !== "reviewing"
  )
    return;
  const all = Object.values(f.reviews).map(id => byId(s.runs, id, "Review"));
  if (!all.every((x) => x?.status === "Completed")) return;
  const blocking = all.filter((x) => x.verdict !== "pass");
  const next = nextLane(s, i);
  if (!blocking.length && next) {
    check(next.task === "review", "The board changed during review. Request a revision.", 409);
    enterLane(s, i, next);
    return;
  }
  const names = (runs) =>
    runs.map((x) => x.template?.name || agentName(x.role)).join(", ");
  f.phase = blocking.length ? "changes" : "approval";
  f.reviewToken = crypto.randomUUID();
  const repo = byId(s.repos, f.repo, "Repository");
  const { cloudflare: site, rollout } = repo;
  f.reviewTarget = approvalTarget(repo);
  const message = blocking.length
    ? "Changes requested by " +
      names(blocking) +
      ". Reply with revision instructions."
    : names(all) +
      " have signed off. React :lgtm: to this message to ship, or reply with revisions." +
      (site ? launchDescription(site) : rollout
        ? " Approval deploys to " + rolloutLabel(rollout) + ". " + rolloutPlan(rollout) : "");
  f.approvalMessage = flowPost(s, i, "chief", i.id + " · " + message, {
    decision: true,
    head: r.head,
    reviewToken: f.reviewToken,
  });
}
// A second opinion has its own log and report. Never overwrite the
// original verdict or permit an earlier review to authorize publication.
export function repeatReview(s, i, r, user, text) {
  const f = i.flow;
  check(f.reviews[r.role] === r.id && r.head === f.candidate?.head &&
    r.cycle === f.cycle && r.status === "Completed", "This review is no longer current.", 409);
  const next = newRun(s, i, r.role, {
    base: r.base, head: r.head, build: r.build, template: r.template, prompt: r.prompt,
  });
  next.steers = [...(r.steers || []), { id: crypto.randomUUID(), by: user.name, at: Date.now(), text }];
  f.reviews[r.role] = next.id;
  f.phase = "reviewing";
  delete f.reviewToken;
  delete f.approvalMessage;
  return next;
}

function cancelCycle(s, i, user) {
  const f = i.flow;
  for (const r of s.runs.filter(
    (r) =>
      r.issue === i.id &&
      r.cycle === f.cycle &&
      ["Queued", "Running", "Paused"].includes(r.status),
  )) {
    r.status = "Cancelled";
    r.completed = Date.now();
    delete r.lease;
    delete r.expires;
    logRun(r, "Superseded by " + user.name + ".");
  }
}

// An editor can still rename steps and change future assignments. Replacing
// a step that has started must not turn its pending result into another step.
export function reconcileBoard(s, i, user, old, lanes) {
  const f = i.flow;
  if (!f || ["shipping", "monitoring", "shipped"].includes(f.phase)) return;
  if (f.phase === "waiting") {
    if (lanes.length) moveTo(i, lanes[0]);
    return;
  }
  const prefix = list => {
    const end = list.findIndex(l => l.id === i.lane);
    return list.slice(0, end + 1).map(l => [l.id, l.task, l.templates]);
  };
  if (JSON.stringify(prefix(old)) === JSON.stringify(prefix(lanes)) &&
      !(f.phase === "approval" && lanes.at(-1)?.id !== i.lane)) return;
  cancelCycle(s, i, user);
  f.phase = "blocked";
  f.restart = true;
  f.error = "The board workflow changed. Request a revision to use the new assignments.";
  delete f.reviewToken;
}

export function revision(s, i, user, b, returnTo) {
  const f = i.flow;
  check(f, "Start delivery before requesting a revision.", 409);
  check(b.cycle === f.cycle, "This is an earlier revision.", 409);
  check(
    !["shipping", "waiting"].includes(f.phase),
    "This delivery cannot be revised at this stage.",
    409,
  );
  const text = field(b.text, "revision notes", 4000),
    prior = f.candidate,
    previousBuild = s.runs.find((run) => run.id === f.builder),
    repo = byId(s.repos, f.repo, "Repository");
  cancelCycle(s, i, user);
  const findings = Object.values(f.reviews).flatMap(
    (id) => s.runs.find((r) => r.id === id)?.findings || [],
  );
  f.cycle++;
  f.revisions ||= [];
  f.revisions.push({ at: Date.now(), by: user.name, text, head: prior?.head });
  const lanes = deliveryLanes(s);
  const start = returnTo ? byId(lanes, returnTo, "Board step")
    : previousBuild && !b.redesign && !f.restart ? lanes.find(l => l.task === "build") : lanes[0];
  const previous = lanes.slice(0, lanes.indexOf(start));
  f.designs = (f.designs || []).filter(id => {
    const r = byId(s.runs, id, "Design session");
    return r.status === "Completed" && previous.some(l => l.id === r.lane);
  });
  f.reviews = {};
  for (const key of ["approval", "approvalMessage", "reviewTarget", "error", "published",
    "deploy", "reviewToken", "release", "monitor", "builder", "candidate", "restart"]) delete f[key];
  const r = startLane(s, i, {
    lane: start,
    start: prior?.base === repo.refs.main ? prior.head
      : previousBuild?.base === repo.refs.main ? previousBuild.start : repo.refs.main,
    prompt: [i.description, "Revision requested by " + user.name + ": " + text, ...findings].join("\n"),
  });
  if (!r) return { id: i.id };
  flowPost(s, i, r.role === "mockup" ? "template:" + r.template.id : "developer",
    "Starting revision " + f.cycle + " of " + i.id + ". " + text, { run: r.id });
  return { id: r.id };
}
export function approve(s, i, user, b) {
  const f = i.flow,
    c = f?.candidate;
  check(
    hasRole(user, "operator") && !user.chief && !user.agent,
    "A workspace operator must approve the release.",
    403,
  );
  check(
    c &&
      b.cycle === f.cycle &&
      b.head === c.head &&
      b.reviewToken === f.reviewToken,
    "This approval refers to an earlier candidate.",
    409,
  );
  if (f.approval?.head === c.head && f.approval.cycle === f.cycle)
    return { id: f.release };
  check(
    f.phase === "approval" &&
      reviewers.every(role => f.reviews[role]) &&
      Object.values(f.reviews).every(id => {
        const r = s.runs.find(run => run.id === id);
        return r?.status === "Completed" && r.verdict === "pass" &&
          r.head === c.head && r.cycle === f.cycle && r.build === c.run;
      }),
    "All specialist reviews must pass before shipping.",
    409,
  );
  const repo = byId(s.repos, f.repo, "Repository");
  // A chat reaction confirms the destination shown in the review message.
  // The issue dialog can explicitly confirm a newer configuration.
  const targetId = b.targetId === undefined ? f.reviewTarget : b.targetId;
  check(
    (targetId ?? null) === (approvalTarget(repo) ?? null),
    "The release target changed. Confirm the destination in the issue.",
    409,
  );
  if (repo.rollout) checkRollout(s, repo);
  check(
    repo.refs.main === c.base && repo.refs[c.branch] === c.head,
    "The reviewed Git heads changed. Request a revision.",
    409,
  );
  f.approval = {
    by: user.id,
    name: user.name,
    at: Date.now(),
    head: c.head,
    cycle: f.cycle,
    targetProvider: repo.deliveryProvider || null,
    ...(repo.rollout ? { rollout: structuredClone(repo.rollout) } : {}),
    ...(repo.cloudflare ? { cloudflare: repo.cloudflare } : {}),
  };
  f.phase = "shipping";
  const r = newRun(s, i, "release", {
    base: c.base,
    head: c.head,
    build: c.run,
    harness: "Release publisher",
    approval: { name: user.name, head: c.head, at: f.approval.at },
  });
  f.release = r.id;
  flowPost(
    s,
    i,
    "release",
    user.name +
      " approved " +
      i.id +
      " at " +
      c.head.slice(0, 10) +
      ". Packaging the reviewed artifacts.",
    { run: r.id },
  );
  return { id: r.id };
}
export function markFailure(s, r, reason) {
  if (!r || !["Queued", "Running"].includes(r.status)) return;
  if (r.role === "delegate") {
    finishDelegation(s, r, "Failed", reason);
    return;
  }
  r.status = "Failed";
  if (r.role === "deploy") {
    const release = s.releases?.find((x) => x.id === r.releaseId);
    if (release && release.deployStatus !== "Rolled back") release.deployStatus = "Failed";
  }
  r.completed = Date.now();
  r.summary = String(reason).slice(0, 1500);
  logRun(r, r.summary, "error");
  const i = s.issues.find((i) => i.id === r.issue);
  if (!i?.flow || i.flow.cycle !== r.cycle) return;
  i.flow.phase = "blocked";
  i.flow.error = r.summary;
  flowPost(s, i, r.role, i.id + " needs attention. " + r.summary, {
    run: r.id,
  });
}
export function published(s, i, r, release) {
  const f = i.flow,
    c = f.candidate,
    repo = byId(s.repos, f.repo, "Repository");
  check(
    f.phase === "shipping" &&
      f.approval.rollout?.id === repo.rollout?.id &&
      f.release === r.id &&
      f.approval.head === r.head &&
      repo.refs.main === c.base &&
      repo.refs[c.branch] === r.head,
    "The approved candidate changed. Request a revision.",
    409,
  );
  if (f.approval.rollout) checkRollout(s, repo);
  (s.releases ||= []).unshift(release);
  repo.refs.main = r.head;
  repo.latestRelease = release.id;
  f.published = release.id;
  f.phase = "monitoring";
  i.stage = "Done";
  i.updated = Date.now();
  const builder = byId(s.runs, c.run, "Builder");
  builder.status = "Merged";
  r.status = "Completed";
  r.completed = Date.now();
  r.summary =
    "Published " + release.files + " files at " + r.head.slice(0, 10) + ".";
  logRun(r, r.summary, "result");
  if (f.approval.cloudflare) {
    queueCloudflare(s, i, release, f.approval.cloudflare, f.approval.name);
  } else if (f.approval.targetProvider) {
    queueProvider(s, i, release, f.approval.targetProvider, f.approval.rollout);
  } else startMonitor(s, i, r, release);
}
function checkRollout(s, repo) {
  const p = byId(s.providers, repo.deliveryProvider, "Release runner");
  check(p.targets?.some(t => JSON.stringify(t) === JSON.stringify(repo.rollout)),
    "The runner configuration changed. Select a release target again.", 409);
  check(!s.runs.some(r => r.repo === repo.id && r.role === "deploy" &&
    ["Queued", "Running", "Paused"].includes(r.status)),
    "A deployment is already in progress for this repository.", 409);
}
function queueProvider(s, i, release, id, rollout) {
  const f = i.flow, p = byId(s.providers, id, "Release provider");
  release.targetProvider = p.id;
  release.target = "provider";
  if (rollout) release.rollout = structuredClone(rollout);
  release.deployStatus = "Queued";
  f.phase = "shipping";
  delete f.error;
  i.stage = "In review";
  const deploy = newRun(s, i, "deploy", {
    executor: "local",
    harness: p.harness,
    targetProvider: p.id,
    base: release.head,
    start: release.head,
    head: release.head,
    releaseId: release.id,
  });
  f.deploy = deploy.id;
  flowPost(s, i, "release", i.id + " is packaged. " + p.name +
    " is deploying the approved commit" + (rollout ? " to " + rolloutLabel(rollout) : "") + ".",
    { run: deploy.id, release: release.id });
  return { id: deploy.id };
}
function queueCloudflare(s, i, release, target, name) {
  const f = i.flow;
  check(
    !s.runs.some(
      (r) =>
        r.repo === release.repo &&
        r.role === "deploy" &&
        r.executor === "hosted" &&
        ["Queued", "Running", "Paused"].includes(r.status),
    ),
    "A Cloudflare launch is already in progress for this repository.",
    409,
  );
  release.target = "cloudflare";
  release.cloudflare = target;
  release.deployStatus = "Queued";
  f.phase = "shipping";
  delete f.error;
  i.stage = "In review";
  const deploy = newRun(s, i, "deploy", {
    harness: "Cloudflare MCP",
    base: release.head,
    start: release.head,
    head: release.head,
    releaseId: release.id,
  });
  f.deploy = deploy.id;
  flowPost(
    s,
    i,
    "release",
    name + " queued " + i.id + " for public launch at " + target.url,
    {
      run: deploy.id,
      release: release.id,
    },
  );
  return { id: deploy.id };
}

// Also allow a previously archived release or a failed launch to ship without
// rebuilding it. A newer issue cycle or publication invalidates this action.
export function launchRelease(s, i, user, b) {
  check(
    hasRole(user, "operator") && !user.chief && !user.agent && !user.demo,
    "A workspace operator must launch the release.",
    403,
  );
  const f = i.flow;
  const release = byId(s.releases || [], b.release, "Release");
  const repo = byId(s.repos, release.repo, "Repository");
  check(
    b.targetId && approvalTarget(repo) === b.targetId,
    "Confirm the release target.",
    409,
  );
  check(
    f?.published === release.id &&
      f.approval?.head === release.head &&
      f.cycle === release.cycle &&
      repo.latestRelease === release.id &&
      f.repo === repo.id &&
      (!release.targetProvider || (release.rollout && release.rollout.id === repo.rollout?.id)) &&
      (!release.cloudflare || repo.cloudflare) &&
      !release.deploymentId &&
      ["shipped", "monitoring", "blocked"].includes(f.phase),
    "Choose the latest approved, undeployed release.",
    409,
  );
  const monitor = s.runs.find((r) => r.id === f.monitor);
  if (monitor && ["Queued", "Running", "Paused"].includes(monitor.status))
    monitor.status = "Cancelled";
  f.monitor = null;
  if (repo.rollout) {
    checkRollout(s, repo);
    return queueProvider(s, i, release, repo.deliveryProvider, repo.rollout);
  }
  return queueCloudflare(s, i, release, repo.cloudflare, user.name);
}
function startMonitor(s, i, r, release) {
  const f = i.flow;
  f.phase = "monitoring";
  i.stage = "Done";
  const p =
    release.targetProvider &&
    byId(s.providers, release.targetProvider, "Release provider");
  const m = newRun(s, i, "monitor", {
    head: r.head,
    base: r.head,
    start: r.head,
    releaseId: release.id,
    harness: p
      ? p.harness
      : release.cloudflare
        ? "Cloudflare site monitor"
        : "Release monitor",
    ...(release.cloudflare ? { notBefore: Date.now() + 30000 } : {}),
    ...(p ? { executor: "local", targetProvider: p.id } : {}),
    samples: [],
  });
  f.monitor = m.id;
  flowPost(
    s,
    i,
    "release",
    i.id +
      " shipped at " +
      r.head.slice(0, 10) +
      (release.cloudflare ? " on Cloudflare. " + release.url :
        release.rollout ? " to " + rolloutLabel(release.rollout) + "." : ".") +
      " Impact monitoring is live.",
    { run: m.id, release: release.id },
  );
}
export function finishAdapter(s, i, r, b) {
  const release = byId(s.releases, r.releaseId, "Release");
  if (b.failed) {
    if (r.role === "deploy" && release.rollout?.rollback &&
        r.checkpoint?.pending === "rollback" && b.rolledBack === true)
      release.deployStatus = "Rolled back";
    markFailure(s, r, b.summary || "Release adapter failed.");
    return;
  }
  if (r.role === "deploy") {
    if (release.rollout)
      check(r.checkpoint && !r.checkpoint.pending && r.checkpoint.deploymentId === b.deploymentId &&
        r.checkpoint.index === release.rollout.steps.length - 1,
        "Complete the approved rollout before shipping.", 409);
    check(
      typeof b.deploymentId === "string" &&
        b.deploymentId.length > 0 &&
        b.deploymentId.length <= 160,
      "The adapter must return a deploymentId.",
    );
    if (b.url) {
      const u = new URL(b.url);
      check(
        u.protocol === "https:" && !u.username && !u.password,
        "Use an HTTPS deployment URL.",
      );
      release.url = u.href;
    }
    release.deploymentId = b.deploymentId;
    release.deployStatus = "Shipped";
    release.deployedAt = Date.now();
    r.status = "Completed";
    r.completed = Date.now();
    r.summary = String(b.summary || "Deployment acknowledged.").slice(0, 1200);
    logRun(r, r.summary, "result");
    startMonitor(s, i, r, release);
    return;
  }
  check(
    typeof b.healthy === "boolean" &&
      b.metrics &&
      typeof b.metrics === "object",
    "The impact adapter must report health and metrics.",
  );
  const metrics = Object.fromEntries(
    Object.entries(b.metrics)
      .filter(
        ([k, v]) =>
          /^[a-zA-Z0-9_. -]{1,64}$/.test(k) &&
          typeof v === "number" &&
          Number.isFinite(v),
      )
      .slice(0, 18),
  );
  check(
    Object.keys(metrics).length,
    "At least one measured metric is required.",
  );
  const sample = {
    at: Date.now(),
    available: b.healthy,
    metrics,
    downloads: release.downloads,
    errors: release.errors,
  };
  observeImpact(
    s,
    i,
    r,
    release,
    sample,
    String(b.summary || JSON.stringify(metrics)).slice(0, 1800),
  );
}
export function recordRollout(s, run, checkpoint) {
  const { deploymentId, index, pending } = checkpoint;
  const { steps, rollback } = byId(s.releases, run.releaseId, "Release").rollout;
  const prev = run.checkpoint;
  const expected = prev?.pending === "promote" && !pending ? prev.index + 1 : prev?.index ?? -1;
  check(
    run.role === "deploy" && typeof deploymentId === "string" &&
      /^[a-zA-Z0-9_.:/-]{1,160}$/.test(deploymentId) &&
      (!prev || deploymentId === prev.deploymentId) && index === expected &&
      (!pending || (pending === "promote" && index + 1 < steps.length) ||
        (pending === "rollback" && rollback && (index >= 0 || !steps.length))) &&
      (!prev?.pending || pending === prev.pending || (prev.pending === "promote" && !pending)),
    "Invalid rollout progress.", 409,
  );
  run.checkpoint = { deploymentId, index, ...(pending && { pending }) };
}
export function observeImpact(s, i, r, release, sample, summary) {
  let count = 3;
  const rules = new Map();
  const defaults = r.template?.systemPrompt
    ? [{ text: r.template.systemPrompt }]
    : [];
  for (const note of [...defaults, ...(r.steers || [])]) {
    const n = note.text.match(
      /(?:take|collect|run|watch for)\s+(\d+)\s+(?:samples|checks|observations)/i,
    );
    if (n) count = Math.max(3, Math.min(12, Number(n[1])));
    for (const match of note.text.matchAll(
      /(?:alert|flag)\s+(?:if|when)\s+([\w.-]+)\s*(>=|<=|>|<|exceeds|above|below)\s*([0-9]+(?:\.[0-9]+)?)/gi,
    ))
      rules.set(match[1].toLowerCase(), {
        op: match[2].toLowerCase(),
        target: Number(match[3]),
      });
  }
  const metrics = Object.entries({ ...sample, ...sample.metrics });
  const alerts = [];
  for (const [name, rule] of rules) {
    const metric = metrics.find(
      ([key, v]) => key.toLowerCase() === name && typeof v === "number",
    );
    if (!metric) continue;
    const value = metric[1],
      limit = rule.target;
    if (
      rule.op === ">="
        ? value >= limit
        : rule.op === "<="
          ? value <= limit
          : ["<", "below"].includes(rule.op)
            ? value < limit
            : value > limit
    )
      alerts.push(
        metric[0] +
          " " +
          value +
          " crossed the configured threshold " +
          limit +
          ".",
      );
  }
  if (!sample.available || sample.integrity === false)
    alerts.push(
      sample.integrity === false
        ? "Release archive integrity check failed."
        : "Release target is unavailable.",
    );
  if (alerts.length) sample.alerts = alerts;
  (r.samples ||= []).push(sample);
  release.lastSample = sample;
  logRun(r, summary, "measurement");
  if (alerts.length) {
    markFailure(s, r, alerts.join(" "));
    return;
  }
  if (r.samples.length >= count) {
    r.status = "Completed";
    r.completed = Date.now();
    r.summary = sample.metrics
      ? r.samples.length + " healthy deployment observations recorded."
      : "Archive integrity verified across " +
        r.samples.length +
        " checks. " +
        sample.downloads +
        " downloads and " +
        sample.errors +
        " download errors.";
    i.flow.phase = "shipped";
    flowPost(s, i, "release", i.id + " monitoring complete. " + r.summary, {
      run: r.id,
      release: release.id,
    });
    return;
  }
  r.notBefore = Date.now() + (r.samples.length === 1 ? 60000 : 240000);
  r.nextCheck = r.notBefore;
  r.status = "Queued";
  if (r.executor === "hosted") schedule(s, r, r.nextCheck);
}
