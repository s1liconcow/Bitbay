import { h } from "preact";
import { useState } from "preact/hooks";
import { LiveWork, TaskUsage } from "./activity.jsx";
import { Mentions } from "./mentions.jsx";
import { activeRun } from "../public/activity.js";
import {
  I,
  Pill,
  AgentMark,
  Priority,
  Empty,
  Terrain,
  fmtTime,
  ago,
  typeInfo,
} from "./ui.jsx";
export function bins(events, hours, count = 24, end = Date.now()) {
  const b = Array(count).fill(0),
    start = end - hours * 3600000;
  for (const e of events) {
    const i = Math.floor(((e.at - start) / (end - start)) * count);
    if (i >= 0 && i < count) b[i]++;
  }
  return b;
}
function Spark({ values, tone }) {
  const max = Math.max(1, ...values),
    pts = values.map((v, i) => [
      (i / (values.length - 1)) * 77 + 1,
      24 - (v / max) * 19,
    ]);
  const path = pts
    .map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1))
    .join(" ");
  return (
    <svg class={"spark " + tone} viewBox="0 0 80 29" aria-hidden="true">
      <path d={path + " L78 29 L1 29Z"} fill="currentColor" opacity=".075" />
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.55"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
export function Fleet({ data, open, go }) {
  const providers = data.providers;
  return (
    <section class="panel fleet">
      <header class="panel-heading">
        <div class="heading-with-icon">
          <I n="cpu" size={17} />
          <h2>Agent fleet</h2>
          <span class="count">{providers.length}</span>
        </div>
        <button
          class="iconbtn"
          title="Open providers"
          aria-label="Open providers"
          onClick={() => go("providers")}
        >
          <I n="up" size={16} />
        </button>
      </header>
      <div class="fleet-list">
        {providers.slice(0, 4).map((p) => {
          const sessions = p.sessions || [];
          const single = sessions.length === 1 ? sessions[0] : null;
          const online = p.sample || Date.now() - p.seen < 110000;
          const status = sessions.length > 1
            ? sessions.length + " running"
            : single ? "Running" : online ? "Idle" : "Offline";
          return (
            <button
              class="fleet-row"
              key={p.id}
              onClick={() => single?.run ? open("run", single.run) : open("provider", p.id)}
            >
              <AgentMark harness={p.harness} />
              <div class="grow">
                <strong>{p.name}</strong>
                <small>
                  {p.harness} <span>·</span> {p.machine || "unpaired"}
                </small>
              </div>
              <span class={"state-label " + (sessions.length ? "mint" : "muted")}>
                <i />
                {status}
              </span>
            </button>
          );
        })}
        {!providers.length && (
          <Empty icon="cable" title="No providers linked">
            Connect a machine to run agents.
          </Empty>
        )}
      </div>
    </section>
  );
}
export function Stream({ events, openEvent, expanded = false, go }) {
  const [type, T] = useState("all");
  const options = [
    ["all", "All events"],
    ["agent", "Agents"],
    ["git", "Git"],
    ["issue", "Issues"],
    ["chat", "Chat"],
  ];
  const list = events.filter((e) => type === "all" || e.type === type);
  return (
    <section class="panel stream">
      <header class="panel-heading">
        <div class="heading-with-icon">
          <I n="activity" size={17} />
          <h2>Activity stream</h2>
        </div>
        <label class="compact-select">
          <I n="list" size={13} />
          <select
            aria-label="Filter activity"
            value={type}
            onChange={(e) => T(e.target.value)}
          >
            {options.map(([key, label]) => (
              <option value={key}>{label}</option>
            ))}
          </select>
          <I n="down" size={11} />
        </label>
      </header>
      {list.slice(0, expanded ? 100 : 5).map((e) => {
        const t = typeInfo[e.type];
        return (
          <button key={e.id} class="event-row" onClick={() => openEvent(e)}>
            <span class={"event-icon " + t.tone}>
              <I n={t.icon} size={16} />
            </span>
            <span class="event-body">
              <span class="event-action">
                <strong>{e.actor}</strong> {e.action}
              </span>
              <span class="event-detail">{e.detail}</span>
            </span>
            <span class="event-side">
              <time>{ago(e.at)}</time>
              <span class={"event-ref " + t.tone}>{e.ref}</span>
            </span>
          </button>
        );
      })}
      {!list.length && (
        <Empty title="No matching events">
          New workspace activity will appear here.
        </Empty>
      )}
      {!expanded && (
        <button class="panel-link" onClick={() => go("activity")}>
          View activity log <I n="right" size={13} />
        </button>
      )}
    </section>
  );
}
function Attention({ data, open }) {
  const [all, showAll] = useState(false);
  const pending = [
    ...data.issues.filter((i) => i.stage === "In review" ||
      ["blocked", "approval", "changes"].includes(i.flow?.phase)).map((i) => {
        const review = !i.flow && data.runs.find((r) => r.issue === i.id && r.status === "Review");
        return {
          id: i.id, title: i.title, run: review?.id,
          label: ({ blocked: "Blocked", approval: "Approval", changes: "Changes" })[i.flow?.phase] ||
            (review ? "Review diff" : "In review"),
        };
      }),
    ...data.runs.filter((r) => r.status === "Paused").map((r) => ({
      id: r.issue, title: data.issues.find((i) => i.id === r.issue)?.title || r.id,
      label: "Paused", run: r.id,
    })),
  ];
  if (!pending.length) return null;
  return (
    <section class="panel attention-panel">
      <header class="panel-heading">
        <div class="heading-with-icon">
          <I n="review" /><h2>Needs attention</h2><span class="count">{pending.length}</span>
        </div>
      </header>
      {pending.slice(0, all ? pending.length : 4).map((item) => (
        <button class="attention-row" key={item.run || item.id}
          onClick={() => item.run ? open("run", item.run) : open("issue", item.id)}>
          <span><small>{item.id}</small><strong>{item.title}</strong></span>
          <span class="attention-action">{item.label} <I n="next" size={13} /></span>
        </button>
      ))}
      {pending.length > 4 && <button class="panel-link" onClick={() => showAll(!all)}>
        {all ? "Show fewer" : "Show all " + pending.length + " items"}
      </button>}
    </section>
  );
}
export function Overview({ data, hours, open, go, openEvent, user, online, mentions }) {
  const now = Date.now(),
    visible = data.events.filter((e) => e.at >= now - hours * 3600000),
    series = bins(visible, hours),
    runs = [...data.runs, ...(data.chiefSessions || [])].filter(activeRun).length,
    issues = data.issues.filter((i) => i.stage !== "Done").length;
  const metrics = [
    ["Active runs", runs, "agent", "runs"],
    ["Open issues", issues, "issue", "issues"],
    [
      "Git events",
      visible.filter((e) => e.type === "git").length,
      "git",
      "repos",
    ],
    [
      "Messages",
      visible.filter((e) => e.type === "chat").length,
      "chat",
      "channels",
    ],
  ];
  return (
    <>
      <section class="pulse panel">
        <div class="pulse-top">
          <div class="pulse-info">
            <div class="signal-label">
              <span class="signal-bars">
                <i />
                <i />
                <i />
                <i />
              </span>{" "}
              WORKSPACE PULSE
            </div>
            <div class="signal-number">
              {visible.length.toLocaleString()}
              <span>events</span>
            </div>
            <div class="signal-period">
              <span class="tiny-dot" />
              Last {hours === 168 ? "7 days" : hours + " hours"} of activity
            </div>
          </div>
          <div class="signal-art">
            <div class="chart-grid" />
            <Terrain values={series} />
            <div class="signal-ticks">
              {[0, 1, 2, 3, 4].map((i) => (
                <span>
                  {hours === 168
                    ? new Date(now - (4 - i) * 42 * 3600000).toLocaleDateString(
                        "en-US",
                        { month: "short", day: "numeric" },
                      )
                    : fmtTime(now - (((4 - i) * hours) / 4) * 3600000)}
                </span>
              ))}
            </div>
          </div>
        </div>
        <div class="metric-strip">
          {metrics.map(([label, n, type, view]) => {
            const t = typeInfo[type];
            return (
              <button class="metric" onClick={() => go(view)}>
                <span class="metric-label">
                  <I n={t.icon} size={14} class={t.tone} />
                  {label}
                </span>
                <span class="metric-line">
                  <strong>{n.toLocaleString()}</strong>
                  <Spark
                    values={bins(
                      visible.filter((e) => e.type === type),
                      hours,
                      18,
                    )}
                    tone={t.tone}
                  />
                </span>
              </button>
            );
          })}
        </div>
      </section>
      <div class="mission-panels">
        <LiveWork {...{ data, open, go, online }} />
        <Mentions compact {...{ data, user, mentions, go }} />
      </div>
      <div class="dashboard-grid">
        <div class="dashboard-aside">
          <Stream events={visible} openEvent={openEvent} go={go} />
          <TaskUsage {...{ data, hours, open }} />
        </div>
        <div class="dashboard-aside">
          <Attention data={data} open={open} />
          <Fleet data={data} open={open} go={go} />
          <section class="panel">
            <header class="panel-heading">
              <div class="heading-with-icon">
                <I n="layers" size={16} />
                <h2>Priority queue</h2>
              </div>
              <button
                class="iconbtn"
                aria-label="View all issues"
                onClick={() => go("issues")}
              >
                <I n="up" size={16} />
              </button>
            </header>
            <div>
              {data.issues
                .filter((i) => i.stage !== "Done")
                .sort(
                  (a, b) =>
                    ["Urgent", "High", "Medium", "Low"].indexOf(a.priority) -
                    ["Urgent", "High", "Medium", "Low"].indexOf(b.priority),
                )
                .slice(0, 3)
                .map((i) => (
                  <button class="queue-row" onClick={() => open("issue", i.id)}>
                    <div>
                      <span class="mono subtle">{i.id}</span>
                      <Priority value={i.priority} />
                    </div>
                    <strong>{i.title}</strong>
                  </button>
                ))}
              {!issues && <Empty title="Queue is clear" />}
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
