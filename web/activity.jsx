import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import { I, Empty } from "./ui.jsx";
import { activeRun, runActivity } from "../public/activity.js";
import { sumUsage } from "../public/usage.js";

export function WorkStatus({ run, providers = [], compact = false }) {
  if (!run) return null;
  const active = activeRun(run), running = run.status === "Running";
  return <span class={"work-status " + (running ? "is-running" : active ? "is-queued" : "is-stopped")} title={runActivity(run, providers)}>
    <I n={running ? "load" : run.status === "Failed" ? "warn" : "clock"} size={13} />
    <span>{compact ? run.status : runActivity(run, providers)}</span>
  </span>;
}
const tokens = (u) => u?.inputTokens == null || u?.outputTokens == null ? "Not reported" : (u.inputTokens + u.outputTokens).toLocaleString() + (u.missingTokens ? "+" : "");
const money = (u) => u?.costUsd == null ? "Not reported" : (u.estimated ? "≈ " : "") + "$" + u.costUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: u.costUsd < 1 ? 4 : 2 }) + (u.missingCost ? "+" : "");
const models = (r) => r.usage?.models?.length ? r.usage.models.join(", ") : r.runtime?.model || (!["deploy", "monitor", "release"].includes(r.role) && r.template?.model) || "Not reported";
export function UsageDetails({ run }) {
  const u = run.usage;
  return <dl class="task-usage-details">
    <div><dt>Model</dt><dd>{models(run)}</dd></div>
    <div><dt>Input tokens</dt><dd>{u?.inputTokens?.toLocaleString() ?? "Not reported"}</dd></div>
    <div><dt>Output tokens</dt><dd>{u?.outputTokens?.toLocaleString() ?? "Not reported"}</dd></div>
    <div><dt>Cached input</dt><dd>{u?.cachedInputTokens?.toLocaleString() ?? "Not reported"}</dd></div>
    <div><dt>{u?.estimated ? "Estimated model cost" : "Reported model cost"}</dt><dd>{money(u)}</dd></div>
    {(u?.missingCost > 0 || u?.missingTokens > 0) && <p class="note">Usage is incomplete for {Math.max(u.missingCost, u.missingTokens)} model calls.</p>}
  </dl>;
}
function Elapsed({ run }) {
  const [now, N] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => N(Date.now()), 1000); return () => clearInterval(timer); }, [run.id]);
  const seconds = Math.max(0, Math.floor((now - (run.started || run.created)) / 1000));
  return <time class="task-elapsed">{Math.floor(seconds / 60)}m {seconds % 60}s</time>;
}
export function MissionWork({ data, open, hours, online }) {
  const [all, A] = useState(false), [allLive, L] = useState(false);
  const sessions = [...data.runs, ...(data.chiefSessions || [])],
    live = sessions.filter(activeRun).sort((a, b) => b.created - a.created),
    waiting = data.issues.filter((i) => i.flow?.phase === "waiting" && !live.some((r) => r.issue === i.id)),
    recent = sessions.filter((r) => activeRun(r) || Math.max(r.created || 0, r.completed || 0) >= Date.now() - hours * 3600000).sort((a, b) => b.created - a.created),
    usage = sumUsage(recent.map((r) => r.usage)),
    priced = recent.filter((r) => r.usage?.costUsd != null).length,
    metered = recent.filter((r) => r.usage?.inputTokens != null && r.usage?.outputTokens != null).length,
    title = (r) => data.issues.find((i) => i.id === r.issue)?.title || data.messages.find((m) => m.id === r.message)?.body || "Channel request";
  return <div class={"mission-work" + (!online ? " is-disconnected" : "")}>
    <section class="panel live-work">
      <header class="panel-heading"><div class="heading-with-icon"><I n="activity" /><h2>Live work</h2><span class="count">{live.length}</span></div><span class="subtle">{online ? "Updates automatically" : "Reconnecting · showing last known state"}</span></header>
      {live.slice(0, allLive ? live.length : 6).map((r) => <button class="live-task" key={r.id} onClick={() => open("run", r.id)}>
        <div class="live-task-heading"><strong>{title(r)}</strong><Elapsed run={r} /></div>
        <small>{r.issue || "#" + r.channel} · {r.template?.name || r.harness} · {r.status}</small>
        <WorkStatus run={r} providers={data.providers} />
      </button>)}
      {live.length > 6 && <button class="panel-link" onClick={() => L(!allLive)}>{allLive ? "Show fewer tasks" : "Show all " + live.length + " active tasks"}</button>}
      {waiting.map((i) => <button class="live-task waiting-task" key={i.id} onClick={() => open("issue", i.id)}><strong>{i.id} · {i.title}</strong><WorkStatus run={{ status: "Waiting", summary: "Waiting for a repository · open the issue to configure delivery" }} /></button>)}
      {!live.length && !waiting.length && <Empty icon="check" title="No background tasks running">New agent work will appear here as soon as it is queued.</Empty>}
    </section>
    <section class="panel usage-panel">
      <header class="panel-heading"><div class="heading-with-icon"><I n="cpu" /><h2>Task usage & spend</h2></div><span class="subtle">USD · model usage</span></header>
      <div class="usage-totals">
        <div><span>Model spend{usage.estimated ? " · estimated" : ""}</span><strong>{money(usage)}</strong><small>{priced} / {recent.length} tasks report cost</small></div>
        <div><span>Tokens used</span><strong>{tokens(usage)}</strong><small>{metered} / {recent.length} tasks report tokens</small></div>
        <div><span>Cost / reported task</span><strong>{priced ? money({ ...usage, costUsd: usage.costUsd / priced }) : "Not reported"}</strong><small>{usage.calls} reported model calls</small></div>
      </div>
      <p class="usage-note">Active tasks and tasks started or completed in the selected period. ≈ uses published model rates; + marks partial usage. Missing reports are excluded from totals. Infrastructure and subscription fees are excluded.</p>
      {!!recent.length && <div class="usage-table-wrap"><table class="usage-table"><thead><tr><th>Task</th><th>Model</th><th>Tokens</th><th>Cost</th></tr></thead><tbody>
        {recent.slice(0, all ? recent.length : 8).map((r) => <tr key={r.id}><td><button onClick={() => open("run", r.id)}><strong>{title(r)}</strong><small>{r.issue || r.template?.name || "Chief of Staff"} · {r.status}</small></button></td><td title={models(r)}>{models(r)}</td><td>{tokens(r.usage)}</td><td>{money(r.usage)}</td></tr>)}
      </tbody></table></div>}
      {!recent.length && <Empty title="No task usage yet">Usage appears when a model or provider reports it.</Empty>}
      {recent.length > 8 && <button class="panel-link" onClick={() => A(!all)}>{all ? "Show fewer tasks" : "Show all " + recent.length + " tasks"}</button>}
    </section>
  </div>;
}
