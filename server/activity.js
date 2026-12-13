import { check } from "./domain.js";
import { logRun } from "./delivery.js";
import { publicText } from "./memory-index.js";

const labels = {
  "turn.started": "Model turn started",
  "turn.completed": "Model turn completed",
  "turn.failed": "Model turn failed",
  "tool.started": "Tool started",
  "tool.completed": "Tool completed",
  "tool.failed": "Tool failed",
  "summary": "Reasoning summary",
  "commentary": "Agent update",
};

// Only public event fields enter the log and its memory projection. Stable IDs
// make replay of a heartbeat (including a lost response) safe.
export function recordActivity(run, events) {
  if (!events) return;
  check(Array.isArray(events) && events.length <= 64, "Invalid activity batch.");
  for (const e of events) {
    check(typeof e?.id === "string" && /^[a-zA-Z0-9_-]{8,80}$/.test(e.id) &&
      typeof e.kind === "string" && Object.hasOwn(labels, e.kind), "Invalid activity event.");
    const id = "activity-" + e.id;
    if (run.log?.some(l => l.id === id)) continue;
    const detail = e.kind.startsWith("tool.")
      ? (typeof e.tool === "string" && /^[\w.:-]{1,96}$/.test(e.tool) ? publicText(e.tool) : "")
      : ["summary", "commentary"].includes(e.kind) && typeof e.text === "string"
        ? publicText(e.text).slice(0, 1600) : "";
    logRun(run, labels[e.kind] + (detail ? " · " + detail : ""), e.kind);
    run.log.at(-1).id = id;
    run.updated = run.log.at(-1).at;
  }
}
