import {
  harnessLabels,
  isPlanner,
  matchingCapability,
  modelChoices,
  providerOnline,
} from "./capabilities.js";
import { button, ib, option, runActive } from "./model.js";
import { hasRole, roleLabels, workspacePath } from "./permissions.js";
import {
  esc,
  icon,
  logo,
  avatar,
  harnessLogo,
  priorityIcon,
  labelView,
  statusIcon,
  relativeTime,
} from "./icons.js";
const attr = (key, val) => "data-" + key + '="' + esc(val) + '"';
const navItems = [
  ["board", "board", "Issue board"],
  ["issues", "issues", "All issues"],
  ["agents", "bot", "Agent roster"],
  ["runs", "list", "Run queue"],
  ["activity", "activity", "Activity"],
];
export const projectMark = (p) =>
  '<span class="project-mark tone-' + esc(p.color) + '"><i></i></span>';

export function createWorkspaceViews({
  ui,
  project,
  person,
  portrait,
  stepOf,
  filterIssues,
  projectRoles,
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
      "</div>" +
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
      '<div class="side-bottom"><button class="nav-item" data-a="chief" ' +
      (project() ? "" : "disabled") +
      ">" +
      icon("chief", 18) +
      '<span>Chief of Staff</span></button><button class="nav-item" data-a="settings">' +
      icon("settings", 18) +
      '<span>Workspace settings</span></button><div class="side-account"><button data-a="' +
      (ui.user?.verified ? "account" : "members") +
      '">' +
      avatar(ui.user || { name: "Workspace member", avatar: "lavender" }, 31) +
      "<span><strong>" +
      esc(ui.user?.name || "My account") +
      "</strong><small>" +
      esc(roleLabels[ui.user?.role] || "Workspace member") +
      "</small></span>" +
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
      '</span><b>/</b><button data-a="projects-menu">' +
      (project() ? projectMark(project()) + esc(project().name) : "Projects") +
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
    const count = waiting().length;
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
      "Open briefing</button></div></section>"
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
      '" tabindex="0" role="button" draggable="' +
      (ui.user?.verified ? hasRole(ui.user, "operator") : true) +
      '" aria-label="' +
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
            : esc(
                workspacePath(
                  "/api/artifacts/" + pic.fileKey,
                  ui.user?.workspaceId,
                ),
              )) +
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
              : num +
                " " +
                (num === 1 ? "role" : "roles") +
                (step.runPolicy === "arrival" ? " · Auto-run" : "")) +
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
        board ? "Issue board" : "All issues",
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
        button("Connect local provider", "connect", "terminal") +
          button("New role", "role", "plus", "btn primary"),
      ) +
      '<div class="page-summary">' +
      projectRoles().length +
      " roles in " +
      esc(ui.s.workspace) +
      '</div><div class="agent-grid role-grid">' +
      projectRoles()
        .map((role) => {
          const slots = (project()?.steps || []).filter((st) =>
            st.agents.includes(role.id),
          );
          const matches = ui.s.providers.filter((p) =>
            matchingCapability(p, role),
          );
          const configured = modelChoices(ui.s.providers, role.id, role.harness)
            .get(role.model)
            ?.has(role.thinking);
          const availability = !configured
            ? "Review selection"
            : matches.some(providerOnline)
              ? "Provider online"
              : !ui.s.providers.length
                ? "No provider connected"
                : ui.s.providers.some(providerOnline)
                  ? "No matching provider"
                  : "No provider online";
          return (
            '<article class="agent-card"><div class="agent-top"><span class="agent-glyph">' +
            portrait(role.id, 25) +
            "</span>" +
            ib("Edit " + role.name, "role", "pencil", attr("id", role.id)) +
            "</div><h2>" +
            esc(role.name) +
            "</h2><p>" +
            esc(role.description) +
            "</p><dl><dt>Harness</dt><dd>" +
            esc(harnessLabels[role.harness] || "Choose a harness") +
            "</dd><dt>Model</dt><dd>" +
            esc(role.model || "Unconfigured") +
            "</dd><dt>Thinking effort</dt><dd>" +
            esc(role.thinking || "—") +
            "</dd><dt>Workflow steps</dt><dd>" +
            esc(slots.map((st) => st.name).join(", ") || "Unassigned") +
            '</dd></dl><div class="agent-card-foot">' +
            (isPlanner(role)
              ? button("Open briefing", "chief", "message", "btn small")
              : button(
                  availability,
                  configured ? "queue" : "role",
                  configured ? "list" : "pencil",
                  "btn small",
                  configured ? "" : attr("id", role.id),
                )) +
            "</div></article>"
          );
        })
        .join("") +
      "</div>"
    );
  }
  function runQueue() {
    const step = project().steps.find((st) => st.id === ui.queueStep);
    const jobs = ui.s.jobs
      .filter(
        (j) =>
          j.projectId === project().id &&
          (!step || j.stepId === step.id) &&
          ["running", "queued"].includes(j.status),
      )
      .reverse();
    const rows = jobs.map((j) => {
      const role = person(j.roleId);
      const current = ui.s.issues.find((i) => i.id === j.issueId);
      const stage =
        project().steps.find((st) => st.id === j.stepId)?.name || "Briefing";
      const provider = ui.s.providers.find((p) => p.id === j.providerId);
      const running = runActive(j);
      const ready = ui.s.providers.some(
        (p) => providerOnline(p) && matchingCapability(p, role),
      );
      const status = running ? "Running" : "Queued";
      const detail = running
        ? [provider?.label || "Local provider", j.harness]
            .filter(Boolean)
            .join(" · ")
        : !role.harness || !role.model
          ? "Role needs configuration"
          : ready
            ? "Awaiting pickup"
            : "Waiting for a matching provider";
      const title =
        j.kind === "brief" ? j.intent || "Project briefing" : current?.title;
      return (
        '<article class="queue-row"><div><small>' +
        esc([current?.key, stage, role.name].filter(Boolean).join(" · ")) +
        '</small><button class="queue-title" data-a="' +
        (j.kind === "brief" ? "chief" : "detail") +
        '" ' +
        attr("id", j.issueId || "") +
        ">" +
        esc(title) +
        '</button></div><div class="queue-status"><b>' +
        esc(status) +
        "</b><small>" +
        esc(detail) +
        "</small></div>" +
        ib("Cancel run", "cancel-job", "close", attr("id", j.id)) +
        "</article>"
      );
    });
    const eligibleProviders = step
      ? ui.s.providers.filter((p) =>
          ui.s.roles.some(
            (role) =>
              step.agents.includes(role.id) && matchingCapability(p, role),
          ),
        )
      : ui.s.providers;
    const providers = eligibleProviders.map((p) => {
      const busy = ui.s.jobs.some((j) => j.providerId === p.id && runActive(j));
      const status = !p.lastSeen
        ? "Awaiting connection"
        : !providerOnline(p)
          ? "Offline"
          : busy
            ? "Busy"
            : p.capabilities.length
              ? "Available"
              : "No models reported";
      const roles = projectRoles().filter(
        (r) =>
          (!step || step.agents.includes(r.id)) && matchingCapability(p, r),
      );
      const harnesses = [...new Set(p.capabilities.map((c) => c.harness))];
      const catalog = harnesses
        .map(
          (h) =>
            '<div class="provider-harness"><b>' +
            harnessLogo(h, 16) +
            " " +
            esc(h) +
            "</b><ul>" +
            p.capabilities
              .filter((c) => c.harness === h)
              .map(
                (c) =>
                  "<li>" +
                  esc(c.model) +
                  " · " +
                  esc(c.efforts.join(", ")) +
                  "</li>",
              )
              .join("") +
            "</ul></div>",
        )
        .join("");
      return (
        '<article class="agent-card provider-card"><div class="agent-top">' +
        icon("terminal", 20) +
        '<span class="provider-status">' +
        esc(status) +
        "</span></div><h3>" +
        esc(p.label) +
        "</h3><p>" +
        esc(
          p.roleId ? "Scoped to " + person(p.roleId).name : "Local provider",
        ) +
        "</p><p>" +
        esc(
          roles.length
            ? roles.map((r) => r.name).join(", ")
            : step
              ? "No matching roles in this step"
              : "No matching roles",
        ) +
        "</p>" +
        (catalog
          ? "<details><summary>" +
            esc(harnesses.join(", ")) +
            " models</summary>" +
            catalog +
            "</details>"
          : "") +
        "</article>"
      );
    });
    return (
      heading(
        "Run queue",
        button("Connect local provider", "connect", "terminal", "btn primary"),
      ) +
      '<div class="queue-toolbar"><label>Workflow step <select class="control" name="queue-step">' +
      option("", "All steps", step?.id || "") +
      project()
        .steps.map((st) => option(st.id, st.name, step?.id))
        .join("") +
      '</select></label></div><div class="queue-list">' +
      (rows.join("") ||
        '<p class="queue-empty">No queued or running tasks' +
          (step ? " in " + esc(step.name) : "") +
          ".</p>") +
      '</div><h2 class="providers-heading">Providers</h2>' +
      (providers.length
        ? '<div class="agent-grid">' + providers.join("") + "</div>"
        : '<p class="queue-empty">' +
          (step
            ? step.agents.length
              ? "No provider matches the roles in this step."
              : "This step is human-only."
            : "Connect a local provider to see its harnesses, models, and availability.") +
          "</p>")
    );
  }
  function activityPage() {
    const items = ui.s.events.filter(
      (e) =>
        (e.projectId === ui.projectId || !e.projectId) &&
        (ui.group === "Everything" ||
          (ui.group === "Agents"
            ? ui.s.roles.some((p) => p.id === e.author)
            : !ui.s.roles.some((p) => p.id === e.author))),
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
        '<div class="boot">' +
        logo +
        "<span>" +
        esc(ui.initialError || "Opening workspace…") +
        "</span>" +
        (ui.initialError ? button("Retry", "retry") : "") +
        "</div>"
      );
    if (!ui.s.workspace)
      return (
        '<main class="workspace-welcome"><section>' +
        logo +
        "<h1>Name your workspace</h1><p>This is where your team shares projects, issues and agent runs. A demo project is ready to explore.</p>" +
        '<form data-form="welcome"><label class="field"><span>Workspace name</span><input name="name" autocomplete="organization" maxlength="55" required placeholder="e.g. Orbit Studio" value="' +
        esc(ui.workspaceDraft || "") +
        '"></label><div class="form-error" role="alert" hidden></div><button class="btn primary" type="submit">Open workspace</button></form></section></main>'
      );
    const page =
      ui.page === "agents"
        ? agentPage()
        : !project()
          ? '<div class="empty-state project-empty">' +
            icon("folder", 32) +
            "<h1>No active projects</h1>" +
            (hasRole(ui.user, "admin")
              ? button("New project", "new-project", "plus", "btn primary") +
                (ui.s.archivedProjects?.length
                  ? button("Archived projects", "manage-projects", "folder")
                  : "")
              : "<p>Your team can create or restore a project here.</p>") +
            "</div>"
          : ui.page === "runs"
            ? runQueue()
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
