import { byId, check, choice, harnesses } from "./domain.js";
import { demoUsage } from "./demo.js";
import { agentName } from "../public/team.js";
import { roleTemplate } from "../public/templates.js";
import { activeRun } from "../public/activity.js";
import { sumUsage } from "../public/usage.js";
import { recordMessage } from "./chat.js";
import { projectRepos } from "../public/skills.js";
import { logRun, sessionControl } from "./delivery.js";
import { event } from "./state.js";

const models = {
  "Codex CLI": "gpt-5.4", "Claude Code": "claude-sonnet-4-6",
  Antigravity: "gemini-3-pro", Ollama: "qwen3:8b", "Hosted AI": "gpt-oss-120b",
};
function respond(s, run, body, mentions = []) {
  return recordMessage(s, {
    id: "agent:" + run.role,
    name: run.template?.name || agentName(run.role),
    agent: run.role, card: { issue: run.issue, run: run.id },
  }, { channel: run.channel, parent: run.thread, body, mentioned: mentions }, crypto.randomUUID());
}

// A rehearsal reads only public workspace context. It never checks out code,
// acquires a provider lease, moves the issue or approves a release.
export function queueDemoRun(s, b, user, address) {
  check(s.runs.length < 1500, "Workspace run limit reached.");
  const issue = byId(s.issues, b.issue, "Issue");
  const repo = byId(s.repos, b.repo, "Repository");
  const role = address?.role || "qa";
  const template = structuredClone(address?.template || roleTemplate(s, role));
  const harness = address
    ? (template.harness === "Hosted" ? "Hosted AI" : template.harness)
    : choice(b.harness, harnesses, "harness");
  const source = s.messages.find((m) => m.id === issue.source && !m.deleted);
  const channel = s.channels.find((c) =>
    c.kind !== "dm" && c.id === (address?.channel || source?.channel))
    || s.channels.find((c) => c.kind !== "dm");
  const thread = address?.thread || (channel.id === source?.channel && (source.parent || source.id));
  const now = Date.now();
  const run = {
    id: "run-" + crypto.randomUUID().slice(0, 12),
    sample: true, role, template, status: "Queued",
    channel: channel.id, thread: thread || null, issue: issue.id, repo: repo.id,
    harness, targetProvider: s.providers.find((p) => p.sample && p.harness === harness)?.id,
    prompt: String(b.prompt || "").trim().slice(0, 5000),
    created: now, log: [], steers: [], nextDemoStep: now + 2000,
    waitingReason: "Preparing the simulated review.",
  };
  s.runs.unshift(run);
  logRun(run, user.name + " requested a simulated review of " + issue.id + ".");
  event(s, "agent", user.name, "queued a demo run", issue.title, issue.id, run.id);
  const message = respond(s, run, "Starting a simulated review of " + issue.id + " in " + repo.name + ".");
  run.thread ||= message.id;
  return { id: run.id };
}

export function addressDemoRun(s, job, user) {
  const issue = byId(s.issues, job.issue, "Issue");
  check(!issue.flow, "Delivery has started. Reply in the delivery thread.", 409);
  const matches = s.runs.filter((r) =>
    r.sample && r.issue === issue.id && r.role === job.role);
  const prior = job.run
    ? matches.find((r) => r.id === job.run)
    : matches.find((r) => r.thread === job.thread);
  check(!job.run || prior, "That session belongs to another agent.");
  if (/\b(status|progress|how far|latest findings)\b/i.test(job.body)) {
    const r = prior || matches[0];
    return respond(s, { ...job, id: r?.id },
      r ? r.status + " · " + (r.summary || r.log.at(-1).text)
        : "I don’t have a session for " + issue.id + " yet.");
  }
  if (prior && (activeRun(prior) || prior.status === "Paused")) {
    sessionControl(s, user, { id: prior.id, text: job.body });
    return respond(s, { ...job, id: prior.id }, "Added your instructions to the simulated session.");
  }
  const projects = projectRepos(s);
  const words = job.body.toLowerCase().split(/[^a-z0-9-]+/);
  const repo = projects.find((r) => words.includes(r.id))?.id
    || s.runs.find((x) => x.issue === job.issue)?.repo
    || s.channels.find((c) => c.id === job.channel)?.repo || projects[0]?.id;
  return queueDemoRun(s, { issue: issue.id, repo, prompt: job.body }, user, job);
}

// Each browser may request a tick. Only a due, active session can move, under
// the same conditional transaction as pause, steering and cancellation.
export function advanceDemo(s, user, now) {
  const due = s.runs.filter((r) => r.sample && activeRun(r) && r.nextDemoStep <= now);
  if (!due.length) return;
  for (const r of due) {
    const issue = byId(s.issues, r.issue, "Issue");
    const provider = s.providers.find((p) => p.id === r.targetProvider);
    const configured = r.template && (r.template.harness === r.harness || r.harness === "Hosted AI");
    const model = r.runtime?.model || (configured && r.template.model) || models[r.harness];
    const prior = s.runs.filter((x) => x.issue === r.issue && x !== r);
    const thread = s.messages.filter((m) => !m.deleted && m.channel === r.channel &&
      (m.id === r.thread || m.parent === r.thread));
    r.status = "Running";
    r.provider = provider?.id;
    r.started ||= now;
    delete r.waitingReason;
    r.runtime ||= { model, provider: provider?.name || r.harness,
      effort: (configured && r.template.effort) || "default" };
    for (const steer of r.steers || []) steer.applied ||= now;
    r.usage = sumUsage([r.usage, demoUsage(model, 480 + thread.length * 38, 142,
      r.harness === "Ollama" ? 0 : 0.0032)]);
    r.nextDemoStep = now + 4000;
    r.demoStep = (r.demoStep || 0) + 1;
    if (r.demoStep === 1) {
      logRun(r, "Read " + r.issue + " and " + thread.length + " messages in #" + r.channel + ".");
    } else if (r.demoStep === 2) {
      const count = prior.reduce((n, x) => n + (x.artifacts?.length || 0), 0);
      logRun(r, "Checked earlier sessions (" + prior.length + ") and attached reports (" + count + ").");
    } else {
      const focus = r.steers?.at(-1)?.text || r.prompt;
      const review = prior.find((x) => x.status === "Review");
      const pending = prior.find((x) => activeRun(x) || x.status === "Paused");
      const blocker = prior.find((x) => x.verdict === "changes_requested");
      const report = prior.find((x) => x.artifacts?.length);
      const next = report && /\b(report|artifact|evidence|benchmark)\b/i.test(focus)
        ? "Check " + report.artifacts[0].name + " in " + report.id + " against the acceptance criteria."
        : review ? "Review the diff from " + review.id + " before merging."
        : pending ? "Follow " + pending.id + " before signing off. The session is " + pending.status.toLowerCase() + "."
        : blocker ? "Check the changes requested in " + blocker.id + " before resuming rollout."
        : issue.stage === "Done" ? "Confirm the rollout in the source thread."
        : "Confirm acceptance criteria with " + (issue.assignee || "the issue owner") + " before implementation.";
      r.findings = [issue.priority + " priority · " + issue.stage + " · " + r.repo, next];
      r.summary = "Simulated handoff for " + r.issue + " · " + issue.title;
      r.status = "Completed";
      r.completed = now;
      delete r.nextDemoStep;
      if (r.thread && s.messages.length < 5000) {
        respond(s, r, "@" + user.name + " The simulated review for " + r.issue + " is ready. " + next, [user.id]);
        logRun(r, "Prepared the handoff and posted it in #" + r.channel + ".");
      } else logRun(r, "Prepared the handoff. No thread reply was posted.");
      event(s, "agent", r.template?.name || agentName(r.role), "completed a demo run", issue.title, r.issue, r.id);
    }
  }
  return {};
}
