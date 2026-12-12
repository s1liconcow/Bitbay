export const activeRun = (r) => ["Running", "Queued"].includes(r.status);
export function runActivity(r, providers = []) {
  if (r.status === "Queued") {
    if (r.waitingReason) return r.waitingReason;
    if (r.notBefore > Date.now()) return "Scheduled for " + new Date(r.notBefore).toLocaleTimeString();
    if (r.waiting || r.executor === "local" || ["Codex CLI", "Claude Code", "Ollama", "Antigravity"].includes(r.harness))
      return "Waiting for " + (providers.find((p) => p.id === r.targetProvider)?.name || "a compatible " + r.harness + " provider");
    return "Queued for background execution";
  }
  if (r.status === "Paused") return "Paused · resume to continue";
  return r.log?.at(-1)?.text || r.summary || r.status;
}
export function issueActivity(issue, runs) {
  const active = runs.find(activeRun);
  if (active) return active;
  const phase = issue.flow?.phase;
  if (phase === "waiting") return { status: "Waiting", summary: "Waiting for a repository" };
  if (phase === "approval") return { status: "Waiting", summary: "Waiting for human approval" };
  if (phase === "blocked") return { status: "Failed", summary: issue.flow.error || "Delivery blocked" };
  if (phase === "changes") return { status: "Waiting", summary: "Review requested changes" };
  return runs[0] || (issue.stage !== "Done" ? { status: "Waiting", summary: "No agent run scheduled" } : null);
}
