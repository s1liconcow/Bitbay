import { esc, icon } from "./icons.js";
import { button } from "./model.js";

const number = (n) => n.toLocaleString();
const countedLabel = (n, noun) => number(n) + " " + noun + (n === 1 ? "" : "s");
const meta = (parts) => parts.filter(Boolean).map(esc).join(" · ");
const stamp = (at) =>
  at
    ? '<time datetime="' +
      new Date(at).toISOString() +
      '">' +
      esc(
        new Date(at).toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: "medium",
        }),
      ) +
      "</time>"
    : "";
const identity = (id) => 'data-id="' + esc(id) + '"';
const paragraph = (text) =>
  text ? '<p class="life-text">' + esc(text) + "</p>" : "";
const subdued = (text) => '<p class="life-meta">' + esc(text) + "</p>";
const link = (label, action, id) =>
  button(label, action, "", "inline-link", identity(id));
const disclosure = (id, title, content) =>
  '<details class="life-disclosure" data-disclosure="' +
  esc(id) +
  '"><summary>' +
  esc(title) +
  "</summary>" +
  content +
  "</details>";

function originCard(origin, parent, ancestors) {
  const who = origin.request?.actor?.name;
  const approver =
    origin.proposal?.approvedBy || (origin.kind === "chief" && origin.actor);
  const source = {
    chief: "Chief of Staff proposal",
    manual: "Created directly",
    followup: "Follow-up issue",
    agent: "Agent follow-up",
    historical: "Earlier issue",
  }[origin.kind];
  const intent =
    origin.request?.body ||
    [origin.title, origin.description].filter(Boolean).join("\n\n");
  let detail = "";
  if (origin.proposal) {
    detail +=
      paragraph(origin.proposal.title) +
      paragraph(origin.proposal.description) +
      (origin.proposal.stage ? subdued(origin.proposal.stage.name) : "");
    if (
      origin.title &&
      (origin.title !== origin.proposal.title ||
        origin.description !== origin.proposal.description ||
        (origin.stage && origin.stage.id !== origin.proposal.stepId))
    )
      detail +=
        "<h4>Approved issue</h4>" +
        paragraph(origin.title) +
        paragraph(
          origin.description !== origin.proposal.description
            ? origin.description
            : "",
        ) +
        (origin.stage ? subdued(origin.stage.name) : "");
  }
  return (
    '<section class="life-origin"><div class="life-heading">' +
    icon("chief", 17) +
    "<h3>Originating intent</h3></div>" +
    (intent
      ? "<blockquote>" + esc(intent) + "</blockquote>"
      : subdued("The original request was not recorded.")) +
    '<div class="life-meta">' +
    meta([
      source,
      who ? "Requested by " + who : null,
      !approver && origin.actor?.name
        ? "Created by " + origin.actor.name
        : null,
    ]) +
    (origin.request?.at || origin.at
      ? " · " + stamp(origin.request?.at || origin.at)
      : "") +
    "</div>" +
    (approver
      ? '<div class="life-meta">Approved by ' +
        esc(approver.name) +
        " · " +
        stamp(origin.proposal?.approvedAt || origin.at) +
        "</div>"
      : "") +
    (origin.briefing
      ? disclosure(
          "brief-" + origin.briefing.id,
          "Planning decision and proposal",
          subdued(
            metaPlain([
              origin.briefing.planner?.name || "Chief of Staff",
              origin.briefing.planner?.model,
            ]),
          ) +
            paragraph(origin.briefing.body) +
            (detail ? "<h4>Proposed issue</h4>" + detail : "") +
            (origin.hasThread
              ? link("Open source briefing", "source-brief", origin.briefing.id)
              : ""),
        )
      : "") +
    (parent
      ? '<div class="life-parent">' +
        icon("link", 14) +
        link(
          "Parent · " + parent.key + " · " + parent.title,
          "source-issue",
          parent.id,
        ) +
        "</div>"
      : "") +
    (ancestors.length
      ? disclosure(
          "ancestors",
          "Upstream intent",
          ancestors
            .map(
              (a) =>
                link(a.key, "source-issue", a.issueId) +
                paragraph(a.intent || "Original intent unavailable.") +
                (a.requestedBy ? subdued(a.requestedBy) : ""),
            )
            .join(""),
        )
      : "") +
    "</section>"
  );
}
function metaPlain(parts) {
  return parts.filter(Boolean).join(" · ");
}
function tracePane(session, trace) {
  if (trace?.id !== session.id)
    return session.pages
      ? button(
          "Explore full trace",
          "trace-open",
          "code",
          "btn small",
          identity(session.id),
        )
      : subdued(
          session.status === "running"
            ? "Waiting for trace events."
            : "No detailed trace was recorded for this attempt.",
        );
  let contents;
  if (trace.error)
    contents = subdued(trace.error) + link("Retry", "trace-page", trace.page);
  else if (!trace.data)
    contents = '<p class="life-meta" role="status">Loading trace…</p>';
  else {
    const toolPages = trace.tools && session.toolPages;
    const previous = toolPages
      ? toolPages.findLast((p) => p < trace.page)
      : trace.page - 1;
    const next = toolPages
      ? toolPages.find((p) => p > trace.page)
      : trace.page + 1;
    const events = trace.data.entries.filter(
      (e) => !trace.tools || e.kind === "tool",
    );
    contents =
      '<label class="trace-filter"><input type="checkbox" data-trace-tools ' +
      (trace.tools ? "checked" : "") +
      (session.toolPages
        ? ">Tool events only</label>"
        : ">Tool events on this page</label>") +
      (events
        .map((e, index) =>
          disclosure(
            "event-" +
              session.id +
              "-" +
              trace.page +
              "-" +
              trace.tools +
              "-" +
              index,
            e.title,
            '<div class="life-meta">' +
              esc(e.kind) +
              " · " +
              stamp(e.at) +
              "</div><pre>" +
              esc(e.text) +
              "</pre>",
          ),
        )
        .join("") ||
        subdued(
          toolPages && !toolPages.length
            ? "No tool events recorded."
            : "No tool events on this page.",
        )) +
      (session.pages > 1
        ? '<nav class="trace-pages" aria-label="Trace pages">' +
          button(
            "Previous",
            "trace-page",
            "",
            "btn small",
            identity(previous ?? -1) + (previous >= 0 ? "" : " disabled"),
          ) +
          "<span>Page " +
          (trace.page + 1) +
          " of " +
          session.pages +
          "</span>" +
          button(
            "Next",
            "trace-page",
            "",
            "btn small",
            identity(next ?? -1) + (next < session.pages ? "" : " disabled"),
          ) +
          "</nav>"
        : "");
  }
  return (
    '<section class="trace-pane"><div class="life-heading"><h4>Full trace</h4>' +
    link("Close trace", "trace-close", session.id) +
    "</div>" +
    subdued("Session " + (session.providerSessionId || session.id)) +
    contents +
    "</section>"
  );
}
const statusText = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "Unknown");
function runCard(job, session, index, data, trace) {
  const role = session?.role || job.role;
  const stage = session?.stage || job.stage;
  const status = session?.status || job.status;
  const at = session?.startedAt || job.at;
  const ended = session?.finishedAt || job.finishedAt;
  const u = session?.usage;
  const source =
    job.id === data.origin.sourceJobId ? "Originating run" : job.kind;
  const info = [
    source,
    job.linkedIssues > 1 && "Shared across " + job.linkedIssues + " issues",
    stage?.name,
    job.sessions.length > 1 ? "Attempt " + (index + 1) : null,
  ];
  const summary =
    session?.summary ||
    (!session || index === job.sessions.length - 1 ? job.summary : null);
  const usage = [];
  const activity = (session?.activity || []).filter((a) => a.text !== summary);
  for (const [key, label] of [
    ["input", "input"],
    ["output", "output"],
    ["cached", "cached"],
    ["cacheWrite", "cache write"],
    ["thinking", "thinking"],
  ])
    if (u?.[key] != null) usage.push(number(u[key]) + " " + label);
  return (
    '<article class="life-run"><div class="life-meta">' +
    meta(info) +
    '</div><div class="life-run-title">' +
    "<h4>" +
    esc(role?.name || "Agent run") +
    '</h4><span class="run-state">' +
    esc(statusText(status)) +
    "</span></div>" +
    '<div class="life-meta">' +
    meta([
      session?.provider?.name,
      session?.harness || job.harness,
      session?.model || job.model,
      (session?.thinking || job.thinking) &&
        (session?.thinking || job.thinking) + " effort",
    ]) +
    '</div><div class="life-meta">' +
    stamp(at) +
    (ended ? " – " + stamp(ended) : "") +
    "</div>" +
    (summary ? paragraph(summary) : "") +
    disclosure(
      "run-" + (session?.id || job.id),
      "Run details",
      '<div class="life-meta">' +
        esc(job.queuedBy ? "Queued by " + job.queuedBy.name : "Queued") +
        " · " +
        stamp(job.at) +
        "</div>" +
        subdued("Run " + job.id) +
        (job.issueId && job.issueId !== data.issueId
          ? link("Source issue · " + job.issueKey, "source-issue", job.issueId)
          : ""),
    ) +
    (session
      ? '<div class="life-metrics"><span>' +
        (u?.total != null
          ? countedLabel(u.total, "token")
          : "Token total unavailable") +
        "</span><span>" +
        (session.toolCalls != null
          ? countedLabel(session.toolCalls, "tool call")
          : "Tool count unavailable") +
        "</span></div>" +
        (usage.length ? subdued(metaPlain(usage)) : "") +
        (activity.length
          ? disclosure(
              "activity-" + session.id,
              "Session activity · " + activity.length,
              activity
                .map(
                  (a) =>
                    '<div class="life-activity"><div class="life-meta">' +
                    stamp(a.at) +
                    "</div>" +
                    (a.artifactId
                      ? button(
                          a.text,
                          "run-artifact",
                          "clip",
                          "inline-link",
                          identity(a.artifactId) +
                            ' data-issue="' +
                            esc(job.issueId) +
                            '"',
                        )
                      : a.messageId
                        ? link(a.text, "source-brief", a.messageId)
                        : a.issueId
                          ? link(a.text, "source-issue", a.issueId)
                          : paragraph(a.text)) +
                    "</div>",
                )
                .join(""),
            )
          : "") +
        tracePane(session, trace)
      : subdued(
          status === "queued"
            ? "Waiting for a provider."
            : status === "cancelled"
              ? "No session details recorded."
              : "Detailed session telemetry is unavailable.",
        )) +
    "</article>"
  );
}
function milestone(e) {
  return (
    '<article class="life-stage"><h4>' +
    esc(e.label) +
    '</h4><div class="life-meta">' +
    meta([
      e.from ? e.from.name + " → " + e.stage.name : e.stage?.name,
      e.actor?.name,
      e.assignee && "Assigned to " + e.assignee.name,
    ]) +
    " " +
    stamp(e.at) +
    "</div>" +
    paragraph(e.summary) +
    (e.messageId
      ? link("Open source briefing", "source-brief", e.messageId)
      : "") +
    "</article>"
  );
}
export function lifecycleView(d, parent) {
  const data = d.lifecycle;
  if (d.lifeError && !data)
    return subdued(d.lifeError) + link("Retry", "life-retry", d.id);
  if (!data)
    return '<p class="life-meta" role="status">Loading issue history…</p>';
  const items = data.history.map((e) => ({
    at: e.at,
    type: "stages",
    html: milestone(e),
  }));
  const sessions = data.jobs.flatMap((j) => j.sessions);
  for (const job of data.jobs) {
    for (const [index, session] of (job.sessions.length
      ? job.sessions
      : [null]
    ).entries())
      items.push({
        at: session?.startedAt || job.at,
        type: "runs",
        html: runCard(job, session, index, data, d.trace),
      });
  }
  const totals = sessions.filter((s) => s.usage?.total != null);
  const counted = sessions.filter((s) => s.toolCalls != null);
  const filter = d.lifeFilter || "all";
  const list = items
    .sort((a, b) => a.at - b.at)
    .filter((e) => filter === "all" || e.type === filter);
  return (
    '<div class="issue-lifecycle">' +
    originCard(data.origin, parent, data.ancestors) +
    '<section><div class="life-heading"><h3>Lifecycle timeline</h3><label><span class="sr-only">Timeline entries</span>' +
    '<select data-life-filter aria-label="Timeline entries">' +
    [
      ["all", "All activity"],
      ["stages", "Stages"],
      ["runs", "Agent runs"],
    ]
      .map(
        ([value, name]) =>
          '<option value="' +
          value +
          '" ' +
          (filter === value ? "selected" : "") +
          ">" +
          name +
          "</option>",
      )
      .join("") +
    "</select></label></div>" +
    (sessions.length
      ? '<div class="life-meta life-totals">' +
        meta([
          countedLabel(sessions.length, "session"),
          totals.length &&
            countedLabel(
              totals.reduce((n, s) => n + s.usage.total, 0),
              "recorded token",
            ),
          counted.length &&
            countedLabel(
              counted.reduce((n, s) => n + s.toolCalls, 0),
              "recorded tool call",
            ),
        ]) +
        "</div>"
      : "") +
    (d.lifeError
      ? subdued(d.lifeError) + link("Retry", "life-retry", d.id)
      : "") +
    '<ol class="life-timeline">' +
    list
      .map((e) => '<li class="life-' + e.type + '">' + e.html + "</li>")
      .join("") +
    "</ol>" +
    (!list.length ? subdued("No entries for this selection.") : "") +
    "</section></div>"
  );
}
