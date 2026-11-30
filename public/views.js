import { button, ib } from "./model.js";
import {
  esc,
  icon,
  logo,
  avatar,
  providerLogo,
  priorityIcon,
  labelView,
  statusIcon,
  relativeTime,
} from "./icons.js";
const attr = (key, val) => "data-" + key + '="' + esc(val) + '"';
const navItems = [
  ["board", "board", "Patchboard"],
  ["issues", "issues", "All issues"],
  ["agents", "bot", "Agent roster"],
  ["activity", "activity", "Activity"],
];
export const projectMark = (p) =>
  '<span class="project-mark tone-' + esc(p.color) + '"><i></i></span>';

function patchMatrix(steps) {
  const pitch = 24;
  const height = steps.length * pitch;
  const position = new Map(steps.map((step, index) => [step.id, index]));
  const inputs = new Set(steps.flatMap((step) => step.next));
  const cables = [];
  const routes = [];
  const names = (side) =>
    steps
      .map((step, index) => {
        const connected =
          side === "out" ? step.next.length > 0 : inputs.has(step.id);
        return `<span class="port wire-${index % 4}${connected ? " connected" : ""}" title="${esc(step.name)}"><span>${esc(step.name)}</span></span>`;
      })
      .join("");

  for (const [from, step] of steps.entries()) {
    for (const id of step.next) {
      const to = position.get(id);
      if (to === undefined) continue;
      const y1 = (from + 0.5) * pitch;
      const y2 = (to + 0.5) * pitch;
      const path = `M0 ${y1} C73 ${y1}, 92 ${y2}, 160 ${y2}`;
      const label = esc(step.name + " to " + steps[to].name);
      routes.push(label);
      cables.push(
        `<g class="cable wire-${from % 4}"><title>${label}</title><path class="cable-shadow" d="${path}"/><path d="${path}"/></g>`,
      );
    }
  }
  return `<figure class="patch-matrix">
    <figcaption><b>Signal routing</b><span>${cables.length} ${cables.length === 1 ? "route" : "routes"}</span></figcaption>
    <div class="port-head" aria-hidden="true"><span>Out</span><span>In</span></div>
    <div class="matrix-scroll" id="workflow-handoffs" ${steps.length > 4 ? 'tabindex="0"' : ""} role="region" aria-label="Workflow handoffs">
      <div class="matrix-wiring">
        <div class="port-bank out" aria-hidden="true">${names("out")}</div>
        <svg class="patch-cables" width="160" height="${height}" viewBox="0 0 160 ${height}" preserveAspectRatio="none" fill="none" role="img" aria-label="${routes.join(", ") || "No handoff routes configured"}">${cables.join("")}</svg>
        <div class="port-bank in" aria-hidden="true">${names("in")}</div>
      </div>
    </div>
  </figure>`;
}
export function createWorkspaceViews({
  ui,
  project,
  person,
  portrait,
  stepOf,
  filterIssues,
}) {
  const onlineLabel = () =>
    '<span class="live ' +
    (ui.online ? "" : "offline") +
    '"><i></i>' +
    (ui.online ? "Live" : "Offline") +
    "</span>";
  function sidebar() {
    return (
      '<aside class="sidebar ' +
      (ui.sidebar ? "shown" : "") +
      '"><div class="brand">' +
      logo +
      '<span class="brand-word">bitbay</span></div>' +
      '<button class="workspace-switch" data-a="workspace-menu" aria-label="Open workspace menu"><span class="workspace-tile">' +
      icon("layers", 19) +
      "</span><span><strong>" +
      esc(ui.s.workspace) +
      "</strong><small>Team workspace</small></span>" +
      icon("switcher", 15) +
      "</button>" +
      '<button class="nav-search" data-a="search">' +
      icon("search", 17) +
      "<span>Search</span><kbd>⌘ K</kbd></button>" +
      '<div class="nav-heading">Workspace</div><nav aria-label="Workspace">' +
      navItems
        .map(
          ([page, ico, label]) =>
            '<button class="nav-item ' +
            (ui.page === page ? "selected" : "") +
            '" data-a="nav" data-page="' +
            page +
            '">' +
            icon(ico, 18) +
            "<span>" +
            label +
            "</span></button>",
        )
        .join("") +
      "</nav>" +
      '<div class="nav-heading project-heading"><span>Projects</span>' +
      ib("New project", "new-project", "plus") +
      '</div><nav aria-label="Projects">' +
      ui.s.projects
        .map(
          (p) =>
            '<button class="nav-item project-item ' +
            (ui.projectId === p.id ? "current" : "") +
            '" data-a="project" data-id="' +
            esc(p.id) +
            '">' +
            projectMark(p) +
            "<span>" +
            esc(p.name) +
            "</span>" +
            (ui.projectId === p.id ? '<i class="current-point"></i>' : "") +
            "</button>",
        )
        .join("") +
      "</nav>" +
      '<div class="side-bottom"><button class="nav-item" data-a="chief">' +
      icon("sparkle", 18) +
      '<span>Chief of Staff</span></button><button class="nav-item" data-a="settings">' +
      icon("settings", 18) +
      '<span>Workspace settings</span></button><div class="side-account"><button data-a="members">' +
      avatar(ui.user || { name: "Workspace member", avatar: "lavender" }, 31) +
      "<span><strong>" +
      esc(ui.user?.name || "My account") +
      "</strong><small>Workspace member</small></span>" +
      icon("chevron", 15) +
      "</button></div></div></aside>"
    );
  }
  function topbar() {
    return (
      '<header class="topbar"><button class="mobile-menu icon-button" data-a="mobile-menu" aria-label="Open navigation">' +
      icon("menu", 19) +
      '</button><div class="breadcrumbs">' +
      icon("panel", 16) +
      '<span class="breadcrumb-workspace">' +
      esc(ui.s.workspace) +
      '</span><span class="mobile-brand">' +
      logo +
      'bitbay</span><b>/</b><button data-a="projects-menu">' +
      projectMark(project()) +
      esc(project().name) +
      icon("chevron", 13) +
      '</button></div><div class="top-actions"><button class="avatar-group" data-a="members" aria-label="View workspace members">' +
      ui.s.members
        .slice(0, 3)
        .map((m) => avatar(m, 27))
        .join("") +
      '</button><span class="top-divider"></span>' +
      button("Share", "share", "userPlus", "btn share-button") +
      "</div></header>"
    );
  }
  function heading(title, actions, live = false) {
    return (
      '<div class="page-heading"><div class="title-line"><h1>' +
      title +
      "</h1>" +
      (live ? onlineLabel() : "") +
      '</div><div class="heading-actions">' +
      actions +
      "</div></div>"
    );
  }
  function waiting() {
    return ui.s.issues.filter(
      (i) =>
        i.projectId === ui.projectId &&
        !i.done &&
        stepOf(i).agents.length === 0,
    );
  }
  function briefBanner() {
    const w = waiting(),
      count = w.length;
    const title =
      count === 0
        ? "Your review queue is clear."
        : count + (count === 1 ? " issue" : " issues") + " ready for review.";
    return (
      '<section class="brief-banner" aria-label="Chief of Staff briefing"><div class="brief-copy"><div class="brief-kicker">' +
      icon("terminal", 17) +
      "Chief of Staff</div><h2>" +
      title +
      '</h2><button data-a="chief" class="brief-button">' +
      icon("message", 14) +
      "Open briefing</button></div>" +
      patchMatrix(project().steps) +
      "</section>"
    );
  }
  function viewControls(board, issueCount) {
    const n = Object.values(ui.filters).filter(Boolean).length;
    return (
      '<div class="board-toolbar"><div class="toolbar-left">' +
      (board
        ? '<div class="segmented" role="group" aria-label="Board layout"><button class="' +
          (ui.mode === "board" ? "active" : "") +
          '" data-a="mode" data-id="board">' +
          icon("board", 15) +
          'Board</button><button class="' +
          (ui.mode === "list" ? "active" : "") +
          '" data-a="mode" data-id="list">' +
          icon("list", 15) +
          'List</button></div><span class="view-count">' +
          issueCount +
          (issueCount === 1 ? " issue" : " issues") +
          "</span>"
        : '<div class="inline-search">' +
          icon("search", 16) +
          '<input id="issue-search" placeholder="Search issues…" value="' +
          esc(ui.search) +
          '" aria-label="Search issues"></div>') +
      '</div><div class="toolbar-right">' +
      (ui.search && board
        ? '<button class="filter-chip" data-a="clear-search">' +
          esc(ui.search) +
          " ×</button>"
        : "") +
      button(
        "Filter" + (n ? " · " + n : ""),
        "filter",
        "filter",
        "btn small subtle " + (n ? "has-filter" : ""),
      ) +
      button("Display", "display", "sliders", "btn small subtle") +
      "</div></div>"
    );
  }
  function issueCard(i) {
    const pic = ui.display.artifacts
      ? i.artifacts.find(
          (a) => a.type === "mockup" || a.mime?.startsWith("image/"),
        )
      : null;
    const attachment = ui.display.artifacts && !pic && i.artifacts[0];
    return (
      '<article class="issue-card ' +
      (i.done ? "is-done" : "") +
      '" tabindex="0" role="button" draggable="true" aria-label="' +
      esc(i.key + " " + i.title) +
      '" data-a="detail" data-id="' +
      esc(i.id) +
      '"><div class="card-meta"><span class="issue-key">' +
      esc(i.key) +
      "</span>" +
      priorityIcon(i.priority) +
      "</div><h3>" +
      esc(i.title) +
      "</h3>" +
      (ui.display.labels ? labelView(i.label) : "") +
      (pic
        ? '<div class="card-preview"><img src="' +
          (pic.type === "mockup"
            ? "/onboarding.svg"
            : "/api/artifacts/" + esc(pic.fileKey)) +
          '" alt="' +
          esc(pic.name) +
          '" draggable="false"></div>'
        : "") +
      (attachment
        ? '<div class="card-file">' +
          icon(attachment.name.endsWith(".json") ? "code" : "doc", 13) +
          "<span>" +
          esc(attachment.name) +
          "</span></div>"
        : "") +
      '<div class="card-bottom"><span class="card-assignee">' +
      portrait(i.assignee, 17) +
      "<span>" +
      esc(person(i.assignee).name) +
      '</span></span><span class="card-indicators">' +
      (i.artifacts.length
        ? "<span>" + icon("clip", 13) + i.artifacts.length + "</span>"
        : "") +
      (i.notes.length
        ? "<span>" + icon("message", 13) + i.notes.length + "</span>"
        : "") +
      (i.done ? icon("circleCheck", 14) : "") +
      "</span></div></article>"
    );
  }
  function boardView(items) {
    return (
      '<div class="board-scroll"><div class="kanban" style="--step-count:' +
      project().steps.length +
      '">' +
      project()
        .steps.map((step) => {
          const list = items.filter((i) => i.stepId === step.id),
            num = step.agents.length;
          return (
            '<section class="column" data-drop="' +
            esc(step.id) +
            '"><div class="column-head"><div class="column-title">' +
            statusIcon(step, 17) +
            "<h2>" +
            esc(step.name) +
            '</h2><span class="column-count">' +
            list.length +
            '</span><span class="grow"></span>' +
            ib(
              "Options for " + step.name,
              "step-menu",
              "ellipsis",
              attr("id", step.id),
            ) +
            '</div><div class="column-staff">' +
            icon(num ? "bot" : "user", 13) +
            "<span>" +
            (num === 0
              ? "Human only"
              : num + " " + (num === 1 ? "agent" : "agents")) +
            '</span></div></div><div class="card-stack">' +
            list.map(issueCard).join("") +
            '</div><button class="add-in-column" data-a="new-issue" data-step="' +
            esc(step.id) +
            '">' +
            icon("plus", 14) +
            "Add issue</button></section>"
          );
        })
        .join("") +
      "</div></div>"
    );
  }
  function listView(items) {
    if (!items.length)
      return (
        '<div class="empty-state">' +
        icon("inbox", 32) +
        "<h3>No matching issues</h3>" +
        button("New issue", "new-issue", "plus") +
        "</div>"
      );
    return (
      '<div class="issue-table"><div class="issue-row table-head"><span>Issue</span><span>Step</span><span>Assignee</span><span>Priority</span></div>' +
      items
        .map(
          (i) =>
            '<button class="issue-row" data-a="detail" data-id="' +
            esc(i.id) +
            '"><span class="row-title"><small>' +
            esc(i.key) +
            "</small><b>" +
            esc(i.title) +
            "</b></span><span>" +
            statusIcon(stepOf(i), 15) +
            esc(stepOf(i).name) +
            "</span><span>" +
            portrait(i.assignee, 17) +
            esc(person(i.assignee).name) +
            "</span><span>" +
            priorityIcon(i.priority) +
            esc(i.priority) +
            "</span></button>",
        )
        .join("") +
      "</div>"
    );
  }
  function boardPage() {
    const items = filterIssues(),
      board = ui.page === "board";
    return (
      heading(
        board ? "Patchboard" : "All issues",
        button("Workflow", "workflow", "workflow") +
          button("New issue", "new-issue", "plus", "btn primary"),
        board,
      ) +
      (board ? briefBanner() : "") +
      viewControls(board, items.length) +
      (board && ui.mode === "board" ? boardView(items) : listView(items))
    );
  }
  function agentPage() {
    return (
      heading(
        "Agent roster",
        button("New profile", "profile", "plus", "btn primary"),
      ) +
      '<div class="page-summary">' +
      ui.s.profiles.length +
      " profiles in " +
      esc(ui.s.workspace) +
      '</div><div class="agent-grid">' +
      ui.s.profiles
        .map((p) => {
          const slots = project().steps.filter((st) =>
              st.agents.includes(p.id),
            ),
            linked = ui.s.connections.filter(
              (c) => c.profileId === p.id,
            ).length;
          return (
            '<article class="agent-card"><div class="agent-top"><span class="agent-glyph">' +
            providerLogo(p.provider, 29) +
            "</span>" +
            ib("Edit " + p.name, "profile", "pencil", attr("id", p.id)) +
            "</div><h2>" +
            esc(p.name) +
            "</h2><p>" +
            esc(p.role) +
            "</p><dl><dt>Default model</dt><dd>" +
            esc(p.model) +
            "</dd><dt>Thinking level</dt><dd>" +
            esc(p.thinking) +
            "</dd><dt>Workflow steps</dt><dd>" +
            esc(slots.map((st) => st.name).join(", ") || "Unassigned") +
            '</dd></dl><div class="agent-card-foot">' +
            (p.provider === "Built-in"
              ? button("Open briefing", "chief", "message", "btn small")
              : button(
                  linked
                    ? linked +
                        " paired " +
                        (linked === 1 ? "runner" : "runners")
                    : "Connect runner",
                  "connect",
                  "terminal",
                  "btn small",
                  attr("id", p.id),
                )) +
            "</div></article>"
          );
        })
        .join("") +
      "</div>"
    );
  }
  function activityPage() {
    const items = ui.s.events.filter(
      (e) =>
        (e.projectId === ui.projectId || !e.projectId) &&
        (ui.group === "Everything" ||
          (ui.group === "Agents"
            ? ui.s.profiles.some((p) => p.id === e.author)
            : !ui.s.profiles.some((p) => p.id === e.author))),
    );
    return (
      heading("Activity", "") +
      '<div class="activity-toolbar">' +
      ["Everything", "Agents", "People"]
        .map((l) =>
          button(
            l,
            "activity-filter",
            "",
            "tab-btn " + (ui.group === l ? "active" : ""),
            attr("id", l),
          ),
        )
        .join("") +
      '</div><div class="timeline-page">' +
      (items.length
        ? items
            .map(
              (e) =>
                '<div class="timeline-event"><span class="event-avatar">' +
                portrait(e.author, 25) +
                "</span><div><p><b>" +
                esc(person(e.author).name) +
                "</b> " +
                esc(e.text) +
                "</p>" +
                (e.issueId && ui.s.issues.find((i) => i.id === e.issueId)
                  ? '<button class="inline-link" data-a="detail" data-id="' +
                    esc(e.issueId) +
                    '">' +
                    esc(ui.s.issues.find((i) => i.id === e.issueId).title) +
                    "</button>"
                  : "") +
                "</div><time>" +
                relativeTime(e.at) +
                "</time></div>",
            )
            .join("")
        : '<div class="empty-state">' +
          icon("activity", 28) +
          "<h3>No activity yet</h3></div>") +
      "</div>"
    );
  }
  function shell() {
    if (!ui.s)
      return (
        '<div class="boot"><img src="/favicon.svg" width="36" height="36" alt=""><strong>bitbay</strong><span>' +
        esc(ui.initialError || "Opening workspace…") +
        "</span>" +
        (ui.initialError ? button("Retry", "retry") : "") +
        "</div>"
      );
    const page =
      ui.page === "agents"
        ? agentPage()
        : ui.page === "activity"
          ? activityPage()
          : boardPage();
    return (
      '<div class="app-shell">' +
      sidebar() +
      (ui.sidebar
        ? '<button class="mobile-scrim" data-a="mobile-menu" aria-label="Close navigation"></button>'
        : "") +
      '<div class="workspace-main">' +
      topbar() +
      "<main>" +
      page +
      "</main></div></div>"
    );
  }

  return { shell, waiting };
}
