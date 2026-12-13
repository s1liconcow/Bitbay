import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import * as delivery from "../server/delivery.js";
import { blankState } from "../server/seed.js";

let tick = 0, seq = 0;
Date.now = () => 1700000000000 + tick;
crypto.randomUUID = () => (++seq).toString(16).padStart(8, "0") + "-0000-4000-8000-000000000000";
const s = blankState(), user = { id: "owner", name: "Owner", role: "owner" };
const issue = { id: "ENG-1", title: "Update form", description: "Show errors" };
s.issues.push(issue);
s.repos.push({ id: "site", refs: { main: "a".repeat(40) } });
const witnesses = new Set();
let replay;
function step(action) {
  tick++;
  const id = action.id.split(":")[0];
  if (id === "start") return delivery.startFlow(s, issue, { repo: "site" }, user);
  if (id === "retry") {
    witnesses.add("retry");
    return delivery.revision(s, issue, user, { cycle: issue.flow.cycle, text: "Try again" });
  }
  const r = id === "replay" ? replay : s.runs.find(r => r.id === action.key);
  if (id === "fail") return delivery.markFailure(s, r, "Missing mockup");
  if (id === "replay") witnesses.add("replay");
  if (r.role === "mockup") {
    replay = r;
    delivery.completeDesign(s, issue, r, {
      summary: "Error state", mockups: [{ title: "Form" }],
      artifacts: [{ id: r.id, name: "form.html", kind: "mockup" }],
    });
    if (r.artifacts?.length) witnesses.add("attached");
  } else if (r.role === "developer") {
    delivery.completeBuild(s, issue, r, "b".repeat(40), "Added errors");
  } else {
    delivery.completeReview(s, issue, r, { summary: "Checked form", verdict: id === "reject" ? "changes_requested" : "pass" });
  }
}
for await (const line of createInterface({ input: process.stdin })) {
  const req = JSON.parse(line);
  if (req.op === "step") step(req.action);
  const f = issue.flow, cycle = s.runs.filter(r => r.cycle === f?.cycle);
  const designers = cycle.filter(r => r.role === "mockup");
  const builders = cycle.filter(r => r.role === "developer");
  const reviews = cycle.filter(r => r.build);
  const attached = designers.length === 2 && designers.every(r => r.status === "Completed" && r.artifacts?.length);
  const built = builders.length === 1 && builders[0].head === "b".repeat(40);
  const signed = ["security", "qa", "design"].every(role =>
    reviews.some(r => r.role === role && r.verdict === "pass" && r.head === builders[0]?.head));
  const enabled = [];
  if (!f) enabled.push({ kind: "workload", id: "start" });
  else if (f.phase === "blocked" && f.cycle < 3) enabled.push({ kind: "workload", id: "retry" });
  else if (["changes", "approval"].includes(f.phase)) witnesses.add(f.phase);
  else if (f.phase !== "blocked") {
    for (const r of cycle.filter(r => r.status === "Queued")) {
      enabled.push({ kind: "schedule", id: "finish:" + r.id, key: r.id });
      if (r.role === "mockup" && f.cycle === 1) enabled.push({ kind: "fault", id: "fail:" + r.id, key: r.id });
      if (r.build) enabled.push({ kind: "workload", id: "reject:" + r.id, key: r.id });
    }
    if (replay && !witnesses.has("replay")) enabled.push({ kind: "fault", id: "replay" });
  }
  const observation = { lane: issue.lane, phase: f?.phase, count: cycle.length };
  console.log(JSON.stringify({
    protocol: 1, request_id: req.request_id, enabled, terminal: !enabled.length, observation,
    state: createHash("sha256").update(JSON.stringify([s, replay?.id, [...witnesses]])).digest("hex"),
    witnesses: [...witnesses].sort(),
    checks: [
      { id: "board.design", ok: !f || attached || (issue.lane === "design" && !builders.length), signature: "skipped_design" },
      { id: "board.build", ok: !f || !attached || (builders.length === 1 && (built || issue.lane === "build")), signature: "missing_build" },
      { id: "board.review", ok: (!reviews.length || (built && issue.lane === "review")) && (f?.phase === "approval") === signed, signature: "premature_review_or_approval" },
      { id: "board.once", ok: builders.length <= 1 && reviews.length <= 3 && designers.length <= 2, signature: "duplicate_handoff" },
    ],
  }));
}
