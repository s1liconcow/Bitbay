import {
  ui,
  shell,
  save,
  project,
  issue,
  person,
  stepOf,
  navigate,
  open,
  close,
  route,
  issueRoute,
  act,
  call,
  adopt,
  sync,
  notifyError,
  toast,
  COLORS,
} from "./store.js";

import { defaultSelection, isPlanner, modelChoices } from "./capabilities.js";
import {
  renderDialog,
  renderMenu,
  searchResults,
  tourStops,
} from "./dialogs.js";
import { hasRole, workspacePath } from "./permissions.js";

const root = document.getElementById("app"),
  overlay = document.getElementById("overlay"),
  pop = document.getElementById("popover");
function preserve(node, fn) {
  const active = node.contains(document.activeElement)
    ? document.activeElement
    : null;
  const selector = active?.id
    ? "#" + CSS.escape(active.id)
    : active?.name
      ? '[name="' + CSS.escape(active.name) + '"]'
      : null;
  const range =
    selector &&
    ["INPUT", "TEXTAREA"].includes(active?.tagName) &&
    typeof active.selectionStart === "number"
      ? [active.selectionStart, active.selectionEnd]
      : null;
  const scroll = node.querySelector("[data-scroll]")?.scrollTop;
  const board = node.querySelector(".board-scroll")?.scrollLeft;
  const expanded = new Set(
    Array.from(
      node.querySelectorAll("details[data-disclosure][open]"),
      (el) => el.dataset.disclosure,
    ),
  );
  fn();
  for (const el of node.querySelectorAll("details[data-disclosure]"))
    if (expanded.has(el.dataset.disclosure)) el.open = true;
  if (scroll !== undefined && node.querySelector("[data-scroll]"))
    node.querySelector("[data-scroll]").scrollTop = scroll;
  if (board !== undefined && node.querySelector(".board-scroll"))
    node.querySelector(".board-scroll").scrollLeft = board;
  if (selector) {
    const el = node.querySelector(selector);
    el?.focus({ preventScroll: true });
    if (range && el?.setSelectionRange) el.setSelectionRange(...range);
  }
}
function menuRender() {
  pop.innerHTML = renderMenu();
  const el = pop.firstElementChild,
    m = ui.menu;
  if (el && m) {
    const w = el.offsetWidth,
      h = el.offsetHeight;
    el.style.left =
      Math.max(
        8,
        Math.min(innerWidth - w - 8, m.align === "left" ? m.x : m.right - w),
      ) + "px";
    el.style.top =
      Math.max(6, Math.min(innerHeight - h - 8, m.bottom + 5)) + "px";
  }
}
function layers(preserveInputs = false) {
  root.inert = !!ui.dialog;
  document.body.style.overflow = ui.dialog ? "hidden" : "";
  if (preserveInputs)
    preserve(overlay, () => {
      overlay.innerHTML = renderDialog();
    });
  else overlay.innerHTML = renderDialog();
  menuRender();
  const d = ui.dialog;
  if (
    d?.type === "detail" &&
    d.tab === "lifecycle" &&
    ui.s &&
    !d.lifePending &&
    d.lifeVersion !== ui.s.version
  )
    loadLifecycle(d);
}
async function loadLifecycle(d) {
  d.lifePending = true;
  d.lifeVersion = ui.s.version;
  try {
    d.lifecycle = await call(
      "/api/issues/" + encodeURIComponent(d.id) + "/lifecycle",
    );
    d.lifeError = "";
  } catch (error) {
    d.lifeError = error.message;
  } finally {
    d.lifePending = false;
    if (ui.dialog === d && d.tab === "lifecycle") layers(true);
  }
}
async function loadTrace(d, id, page) {
  const trace = { id, page, tools: d.trace?.id === id && d.trace.tools };
  d.trace = trace;
  layers(true);
  try {
    trace.data = await call(
      "/api/issues/" +
        encodeURIComponent(d.id) +
        "/sessions/" +
        encodeURIComponent(id) +
        "/trace?page=" +
        page,
    );
  } catch (error) {
    trace.error = error.message;
  }
  if (ui.dialog === d && d.trace === trace) layers(true);
}
function render(remote = false) {
  if (!ui.s?.workspace) ui.dialog = null;
  else if (ui.user?.needsTour && !ui.tourStarted && !ui.dialog) {
    ui.tourStarted = true;
    ui.dialog = { type: "tour", step: 0, returnPage: ui.page };
    ui.page = "board";
    focusDialog();
  }
  if (ui.user?.verified) document.body.dataset.access = ui.user.role;
  preserve(root, () => {
    root.innerHTML = shell();
  });
  if (ui.s)
    document.title =
      ({
        board: "Issue board",
        issues: "All issues",
        agents: "Agent roster",
        runs: "Run queue",
        activity: "Activity",
      }[ui.page] || "Issue board") + " · bitbay";
  if (
    remote &&
    ui.dialog &&
    !["detail", "chief", "members", "share", "role", "connect", "run"].includes(
      ui.dialog.type,
    )
  ) {
    menuRender();
    return;
  }
  layers(true);
}
function focusDialog() {
  requestAnimationFrame(() => {
    const el =
      overlay.querySelector("[data-autofocus]") ||
      overlay.querySelector(".modal-head button,.panel-head button");
    el?.focus({ preventScroll: true });
  });
}
async function finishTour() {
  const tour = ui.dialog;
  if (tour?.type !== "tour") return;
  if (ui.user?.needsTour) {
    await call("/api/workspace/tour", {});
    ui.user.needsTour = false;
  }
  navigate(tour.returnPage || "board");
}
ui.handlers = { render, layers, focus: focusDialog, finishTour };
function showMenu(type, element, id) {
  if (ui.menu?.type === type && ui.menu.id === id) {
    ui.menu = null;
    menuRender();
    return;
  }
  const r = element.getBoundingClientRect();
  ui.menu = {
    type,
    id,
    x: r.x,
    right: r.right,
    bottom: r.bottom,
    align: ["workspace-menu", "projects-menu", "move-menu"].includes(type)
      ? "left"
      : "right",
  };
  menuRender();
}
function showDetail(id, tab) {
  if (!issue(id)) return;
  const projectChanged = ui.projectId !== issue(id).projectId;
  open("detail", {
    id,
    tab: tab || (issue(id).done ? "lifecycle" : "activity"),
  });
  if (projectChanged) render();
}
function workflow(focusId) {
  open("workflow", {
    steps: structuredClone(project().steps),
    base: JSON.stringify(project().steps),
  });
  if (focusId)
    requestAnimationFrame(() =>
      overlay
        .querySelector('[data-step-section="' + CSS.escape(focusId) + '"]')
        ?.scrollIntoView({ block: "center" }),
    );
}
const returnData = () => (ui.dialog ? { back: ui.dialog } : {});
const stashField = (target) => {
  const form = target.closest("form")?.dataset.form,
    d = ui.dialog;
  if (!form || !d || !target.name || target.type === "file") return;
  if (form === "note") ui.drafts["note-" + d.id] = target.value;
  else if (form === "chat") ui.drafts["chat-" + project().id] = target.value;
  else {
    d.form = d.form || {};
    d.form[target.name] =
      target.type === "checkbox" ? target.checked : target.value;
  }
};
async function clipboard(value) {
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const t = document.createElement("textarea");
    t.value = value;
    t.style.position = "fixed";
    t.style.opacity = "0";
    document.body.append(t);
    t.select();
    const ok = document.execCommand("copy");
    t.remove();
    if (!ok) throw Error("Select and copy the text from the field.");
  }
  toast("Copied to clipboard");
}
function newIssue(step, parentId = null, back = null) {
  if (
    !project() ||
    !ui.s?.workspace ||
    (ui.user?.verified && !hasRole(ui.user, "operator"))
  )
    return;
  const dest =
    project().steps.find((st) => st.id === step) || project().steps[0];
  open("issue", {
    step: dest.id,
    parentId,
    back,
    form: { assignee: dest.agents[0] || "" },
  });
}
async function handleAction(el) {
  const a = el.dataset.a,
    id = el.dataset.id,
    d = ui.dialog;
  if (ui.user?.verified && ["members", "account"].includes(a)) {
    location.assign(
      workspacePath(
        a === "members" ? "/settings/access" : "/account",
        ui.user.workspaceId,
      ),
    );
    return;
  }
  if (
    [
      "filter",
      "display",
      "step-menu",
      "move-menu",
      "workspace-menu",
      "projects-menu",
    ].includes(a)
  ) {
    showMenu(a, el, id);
    return;
  }
  ui.menu = null;
  menuRender();
  if (a === "workspaces") {
    open("workspaces");
    const dialog = ui.dialog;
    try {
      dialog.workspaces = (await call("/api/workspaces")).workspaces;
    } catch (error) {
      dialog.error = error.message;
    }
    if (ui.dialog === dialog) layers();
    return;
  }
  if (a === "create-workspace" || a === "switch-workspace") {
    const created = a === "create-workspace";
    const data = await call(
      created ? "/api/workspaces" : "/api/workspaces/select",
      created
        ? { operationId: (d.creationId ??= crypto.randomUUID()) }
        : { id },
    );
    location.assign(workspacePath("/", data.workspaceId));
    return;
  }
  if (a === "tour") {
    open("tour", { step: 0, returnPage: ui.page });
    ui.page = "board";
    render();
    return;
  }
  if (a === "tour-next" || a === "tour-back") {
    d.step += a === "tour-next" ? 1 : -1;
    ui.page = tourStops[d.step].page;
    render();
    focusDialog();
    return;
  }
  if (a === "finish-tour") return finishTour();
  if (a === "manage-projects") return open("manage-projects");
  if (a === "archive-project" || a === "delete-project") {
    const target = [...ui.s.projects, ...ui.s.archivedProjects].find(
      (p) => p.id === id,
    );
    if (target)
      open("confirm-project", {
        id,
        name: target.name,
        action: a === "delete-project" ? "delete" : "archive",
        back: d,
      });
    return;
  }
  if (a === "restore-project") {
    await act(
      { type: "project.restore", projectId: id },
      { render: false, msg: "Project restored" },
    );
    navigate("board", id);
    return;
  }
  if (a === "ask-setup") {
    if (d?.type !== "chief") open("chief");
    await postChat(
      "Help me set up the stages and agent roles for this project.",
    );
    return;
  }
  if (a === "preview-setup") {
    open("setup-preview", { id, messageId: el.dataset.message, back: d });
    return;
  }
  if (a === "retry") {
    await sync(true);
    return;
  }
  if (a === "nav") {
    navigate(el.dataset.page);
    return;
  }
  if (a === "project") {
    navigate("board", id);
    return;
  }
  if (a === "mobile-menu") {
    ui.sidebar = !ui.sidebar;
    render();
    return;
  }
  if (a === "mode") {
    ui.mode = id;
    save("board-mode", id);
    render();
    return;
  }
  if (a === "new-issue" || a === "new-at-step") {
    newIssue(el.dataset.step || id);
    return;
  }
  if (a === "detail") {
    showDetail(id);
    return;
  }
  if (a === "detail-tab") {
    d.tab = id;
    route(true);
    layers();
    return;
  }
  if (a === "source-issue") {
    showDetail(id, "lifecycle");
    return;
  }
  if (a === "run-artifact") {
    open("artifact", { id, issueId: el.dataset.issue, back: d });
    return;
  }
  if (a === "source-brief") {
    open("chief", { back: d });
    requestAnimationFrame(() =>
      overlay
        .querySelector('[data-message-id="' + CSS.escape(id) + '"]')
        ?.scrollIntoView({ block: "center" }),
    );
    return;
  }
  if (a === "life-retry") {
    d.lifeVersion = null;
    layers(true);
    return;
  }
  if (a === "trace-open") {
    await loadTrace(d, id, 0);
    return;
  }
  if (a === "trace-page") {
    await loadTrace(d, d.trace.id, Number(id));
    return;
  }
  if (a === "trace-close") {
    d.trace = null;
    layers(true);
    return;
  }
  if (a === "edit-issue") {
    const i = issue(d.id);
    open("issue", { id: i.id, base: structuredClone(i), ...returnData() });
    return;
  }
  if (a === "followup") {
    newIssue(project().steps[0].id, d.id, d);
    return;
  }
  if (a === "move") {
    const i = issue(d.id);
    await act(
      { type: "issue.move", issueId: i.id, stepId: id, from: i.stepId },
      { msg: "Issue moved" },
    );
    return;
  }
  if (a === "complete") {
    const i = issue(d.id);
    await act(
      { type: "issue.done", issueId: i.id, done: !i.done },
      { msg: i.done ? "Issue reopened" : "Issue completed", render: false },
    );
    if (!i.done && ui.dialog === d) {
      d.tab = "lifecycle";
      route(true);
    }
    render();
    return;
  }
  if (a === "attach") {
    open("attach", { issueId: d.id, attachMode: "file", ...returnData() });
    return;
  }
  if (a === "attach-mode") {
    d.attachMode = id;
    layers();
    return;
  }
  if (a === "artifact") {
    open("artifact", { id, issueId: d.id, ...returnData() });
    return;
  }
  if (a === "close") {
    close();
    return;
  }
  if (
    ["chief", "members", "share", "settings", "new-project", "search"].includes(
      a,
    )
  ) {
    if (a === "chief" && !project()) return;
    open(
      a,
      a === "chief" && d?.type === "detail" ? { parentId: d.id, back: d } : {},
    );
    if (a === "chief")
      requestAnimationFrame(() => {
        const scroll = overlay.querySelector(".panel-scroll");
        if (scroll && ui.s.chats.some((c) => c.projectId === ui.projectId))
          scroll.scrollTop = scroll.scrollHeight;
      });
    return;
  }
  if (a === "workflow") {
    if (!project()) return;
    workflow(id);
    return;
  }
  if (a === "clear-filters") {
    ui.filters = { label: "", priority: "", agent: "" };
    render();
    return;
  }
  if (a === "clear-search") {
    ui.search = "";
    render();
    return;
  }
  if (a === "queue") {
    navigate("runs", ui.projectId, id || "");
    return;
  }
  if (a === "role") {
    const p = ui.s.roles.find((x) => x.id === id);
    open("role", { id, base: p ? JSON.stringify(p) : null });
    return;
  }
  if (a === "connect") {
    open("connect", returnData());
    return;
  }
  if (a === "copy-share") {
    await clipboard(overlay.querySelector('[aria-label="Board link"]').value);
    return;
  }
  if (a === "copy-token") {
    await clipboard(d.token);
    return;
  }
  if (a === "copy-setup") {
    await clipboard(d.setupCommand);
    return;
  }
  if (a === "revoke") {
    if (!d.confirmRevoke || d.confirmRevoke !== id) {
      d.confirmRevoke = id;
      el.title = "Click again to revoke";
      el.setAttribute("aria-label", "Confirm token revocation");
      el.style.color = "#a44349";
      toast("Click the trash icon again to revoke this token");
      return;
    }
    const data = await call("/api/connections", {
      action: "revoke",
      id,
      operationId: crypto.randomUUID(),
    });
    adopt(data);
    d.confirmRevoke = null;
    if (d.providerId === id) {
      d.token = null;
      d.setupCommand = null;
    }
    render();
    toast("Provider token revoked");
    return;
  }
  if (a === "activity-filter") {
    ui.group = id;
    render();
    return;
  }
  if (a === "run") {
    open("run", { issueId: d.id, ...returnData() });
    return;
  }
  if (a === "cancel-job") {
    await act({ type: "job.cancel", id }, { msg: "Run cancelled" });
    return;
  }
  if (a === "prompt") {
    await postChat(id);
    return;
  }
  if (a === "approve") {
    const m = ui.s.chats.find((c) => c.id === id),
      ids = m.proposals
        .filter(
          (p) => p.status === "draft" && ui.drafts["checked-" + p.id] !== false,
        )
        .map((p) => p.id);
    if (!ids.length) {
      toast("Select at least one draft", true);
      return;
    }
    const edits = Object.fromEntries(
      ids.map((i) => [i, ui.drafts["proposal-" + i] || {}]),
    );
    await act(
      { type: "chief.approve", messageId: id, ids, edits },
      {
        msg:
          ids.length === 1
            ? "Draft applied to the board"
            : ids.length + " drafts applied to the board",
      },
    );
    return;
  }
  if (a === "edit-draft") {
    open("draft", { id, messageId: el.dataset.message, ...returnData() });
    return;
  }
  if (a === "step-add") {
    const step = {
      id: crypto.randomUUID(),
      name: "New step",
      glyph: "custom",
      color: COLORS[(d.steps.length + 1) % COLORS.length],
      agents: [],
      runPolicy: "manual",
      next: [],
    };
    d.steps.push(step);
    layers(true);
    const input = overlay.querySelector(
      '[data-step-section="' + step.id + '"] .wf-name',
    );
    input?.focus();
    input?.select();
    return;
  }
  if (a === "workflow-save") {
    await act(
      {
        type: "workflow.save",
        projectId: ui.projectId,
        base: d.base,
        steps: d.steps,
      },
      { render: false, msg: "Workflow saved" },
    );
    close();
    return;
  }
  if (
    [
      "step-remove",
      "step-up",
      "step-down",
      "step-color",
      "slot-add",
      "slot-remove",
    ].includes(a)
  ) {
    const index = d.steps.findIndex((s) => s.id === id),
      s = d.steps[index];
    if (!s) return;
    if (a === "step-remove") {
      d.steps.splice(index, 1);
      for (const st of d.steps) st.next = st.next.filter((v) => v !== id);
    }
    if (a === "step-up" && index > 0)
      [d.steps[index], d.steps[index - 1]] = [d.steps[index - 1], s];
    if (a === "step-down" && index < d.steps.length - 1)
      [d.steps[index], d.steps[index + 1]] = [d.steps[index + 1], s];
    if (a === "step-color") s.color = el.dataset.color;
    if (a === "slot-add")
      s.agents.push(
        ui.s.roles.find((p) => p.id === "codex")?.id || ui.s.roles[0].id,
      );
    if (a === "slot-remove") s.agents.splice(Number(el.dataset.index), 1);
    layers(true);
    return;
  }
}
async function postChat(body) {
  if (!body.trim()) return;
  const d = ui.dialog;
  await act(
    {
      type: "chief.chat",
      projectId: ui.projectId,
      body,
      parentId: d?.parentId,
    },
    { render: false },
  );
  ui.drafts["chat-" + ui.projectId] = "";
  render();
  requestAnimationFrame(() => {
    const panel = overlay.querySelector(".panel-scroll");
    if (panel) panel.scrollTop = panel.scrollHeight;
    overlay.querySelector("textarea")?.focus();
  });
}
async function submit(form) {
  const d = ui.dialog,
    values = Object.fromEntries(new FormData(form));
  switch (form.dataset.form) {
    case "welcome":
      await act(
        { type: "workspace.rename", name: values.name },
        { render: false },
      );
      ui.workspaceDraft = "";
      render();
      break;
    case "manage-project": {
      const action = d.action;
      await act(
        {
          type: "project." + action,
          projectId: d.id,
          confirmName: action === "archive" ? d.name : values.name,
        },
        { render: false },
      );
      navigate("board", ui.projectId);
      toast(action === "archive" ? "Project archived" : "Project deleted");
      break;
    }
    case "apply-setup":
      await act(
        {
          type: "chief.applySetup",
          messageId: d.messageId,
          topology: d.id,
          harnesses: values,
        },
        { render: false, msg: "Workflow and roles applied" },
      );
      ui.dialog = null;
      workflow();
      render();
      break;
    case "issue": {
      const id = await act(
        d.id
          ? { type: "issue.edit", issueId: d.id, base: d.base, ...values }
          : {
              type: "issue.create",
              projectId: ui.projectId,
              parentId: d.parentId,
              ...values,
            },
        {
          render: false,
          msg: d.id
            ? "Issue updated"
            : d.parentId
              ? "Follow-up created"
              : "Issue created",
        },
      );
      if (d.id || d.parentId) {
        showDetail(id);
        render();
      } else close();
      break;
    }
    case "note":
      await act(
        { type: "note.add", issueId: d.id, body: values.body },
        { render: false },
      );
      ui.drafts["note-" + d.id] = "";
      render();
      toast("Note posted");
      break;
    case "attach": {
      if (d.attachMode === "text")
        await act(
          {
            type: "artifact.add",
            issueId: d.issueId,
            name: values.name,
            body: values.body,
          },
          { render: false },
        );
      else {
        const file = values.file;
        if (!file?.size || file.size > 5 * 1024 * 1024)
          throw Error("Choose a file up to 5 MB.");
        const fd = new FormData();
        fd.set("issueId", d.issueId);
        fd.set("operationId", crypto.randomUUID());
        fd.set("file", file);
        adopt(await call("/api/upload", fd, true));
      }
      showDetail(d.issueId, "artifacts");
      render();
      toast("Artifact attached");
      break;
    }
    case "role": {
      const useProviderDefaults =
        form.elements.useProviderDefaults?.checked === true;
      if (useProviderDefaults) {
        delete values.model;
        delete values.thinking;
      }
      await act(
        {
          type: "role.save",
          id: d.id,
          base: d.base,
          ...values,
          useProviderDefaults,
        },
        { render: false, msg: "Agent role saved" },
      );
      close();
      break;
    }
    case "run":
      await act(
        { type: "job.queue", issueId: d.issueId, roleId: values.roleId },
        {
          render: false,
          msg: isPlanner(person(values.roleId))
            ? "Follow-up drafted"
            : "Run queued",
        },
      );
      if (values.roleId === "chief") {
        open("chief");
        render();
      } else {
        showDetail(d.issueId);
        render();
      }
      break;
    case "connect": {
      const response = await call("/api/connections", {
        kind: "local",
        label: values.label,
        operationId: crypto.randomUUID(),
      });
      adopt(response);
      d.providerId = response.id;
      d.token = response.token;
      d.setupCommand = response.setupCommand;
      render();
      break;
    }
    case "chat":
      await postChat(values.body);
      break;
    case "draft":
      ui.drafts["proposal-" + d.id] = values;
      close();
      toast("Draft updated");
      break;
    case "settings":
      await act(
        { type: "workspace.rename", name: values.name },
        { render: false, msg: "Workspace updated" },
      );
      close();
      break;
    case "new-project": {
      const id = await act(
        { type: "project.create", ...values },
        { render: false, msg: "Project created" },
      );
      navigate("board", id);
      if (values.setup) {
        open("chief");
        await postChat(
          "Help me set up the stages and agent roles for this project.",
        );
      }
      break;
    }
  }
}
document.addEventListener("click", (event) => {
  const el = event.target.closest("[data-a]");
  if (el) {
    if (el.disabled || el.dataset.busy) return;
    event.preventDefault();
    el.dataset.busy = "true";
    handleAction(el)
      .catch(notifyError)
      .finally(() => delete el.dataset.busy);
    return;
  }
  if (event.target.hasAttribute("data-scrim")) {
    close();
    return;
  }
  if (ui.menu && !pop.contains(event.target)) {
    ui.menu = null;
    menuRender();
  }
});
document.addEventListener("submit", (event) => {
  const form = event.target.closest("form[data-form]");
  if (!form) return;
  event.preventDefault();
  if (form.dataset.busy) return;
  form.dataset.busy = "true";
  const button = form.querySelector('[type="submit"]');
  if (button) button.disabled = true;
  submit(form)
    .catch(notifyError)
    .finally(() => {
      delete form.dataset.busy;
      if (button) button.disabled = false;
    });
});
document.addEventListener("input", (event) => {
  const t = event.target;
  if (t.closest('[data-form="welcome"]') && t.name === "name")
    ui.workspaceDraft = t.value;
  if (t.id === "global-search") {
    ui.dialog.query = t.value;
    overlay.querySelector(".search-results").innerHTML = searchResults(t.value);
    return;
  }
  if (t.id === "issue-search") {
    ui.search = t.value;
    render();
    return;
  }
  if (t.dataset.wf === "name") {
    const st = ui.dialog.steps.find((s) => s.id === t.dataset.step);
    st.name = t.value;
    return;
  }
  stashField(t);
});
document.addEventListener("change", (event) => {
  const t = event.target,
    d = ui.dialog;
  if (t.hasAttribute("data-life-filter")) {
    d.lifeFilter = t.value;
    layers(true);
    return;
  }
  if (t.hasAttribute("data-trace-tools") && d?.trace) {
    d.trace.tools = t.checked;
    const session = d.lifecycle.jobs
      .flatMap((j) => j.sessions)
      .find((s) => s.id === d.trace.id);
    if (
      t.checked &&
      session?.toolPages?.length &&
      !session.toolPages.includes(d.trace.page)
    ) {
      loadTrace(
        d,
        session.id,
        session.toolPages.find((p) => p > d.trace.page) ?? session.toolPages[0],
      );
    } else layers(true);
    return;
  }
  if (t.dataset.filter) {
    ui.filters[t.dataset.filter] = t.value;
    render();
    return;
  }
  if (t.dataset.display) {
    ui.display[t.dataset.display] = t.type === "checkbox" ? t.checked : t.value;
    save("display", ui.display);
    render();
    return;
  }
  if (t.name === "queue-step") {
    navigate("runs", ui.projectId, t.value);
    return;
  }
  if (t.dataset.wf) {
    const st = d.steps.find((s) => s.id === t.dataset.step);
    if (t.dataset.wf === "slot") st.agents[Number(t.dataset.index)] = t.value;
    else if (t.dataset.wf === "policy") st.runPolicy = t.value;
    else if (t.dataset.wf === "route")
      st.next = t.checked
        ? [...new Set([...st.next, t.value])]
        : st.next.filter((v) => v !== t.value);
    else if (t.dataset.wf === "name") {
      st.name = t.value;
      return;
    }
    layers(true);
    return;
  }
  if (t.dataset.draft) {
    ui.drafts["checked-" + t.dataset.draft] = t.checked;
    return;
  }
  stashField(t);
  if (d?.type === "run" && t.name === "roleId") layers(true);
  if (d?.type === "issue" && t.name === "stepId" && !d.id) {
    d.form.assignee =
      project().steps.find((s) => s.id === t.value)?.agents[0] || "";
    layers(true);
  }
  if (
    d?.type === "role" &&
    ["harness", "model", "thinking", "useProviderDefaults"].includes(t.name)
  ) {
    const fields = t.form.elements;
    const harness = fields.harness.value;
    const followDefaults =
      t.name === "harness" || (t.name === "useProviderDefaults" && t.checked);
    if (followDefaults)
      Object.assign(d.form, defaultSelection(harness, ui.s.providers, d.id));
    else {
      const model = fields.model.value;
      const efforts = modelChoices(ui.s.providers, d.id, harness).get(model);
      if (efforts) {
        const thinking =
          [fields.thinking.value, "medium"].find((v) => efforts.has(v)) ??
          efforts.values().next().value;
        Object.assign(d.form, { harness, model, thinking });
      } else
        Object.assign(d.form, defaultSelection(harness, ui.s.providers, d.id));
    }
    d.form.useProviderDefaults = followDefaults && harness !== "builtin";
    layers(true);
  }
});
let dragged = null;
document.addEventListener("dragstart", (e) => {
  const el = e.target.closest(".issue-card");
  if (!el || !el.draggable) return;
  dragged = { id: el.dataset.id, from: issue(el.dataset.id).stepId };
  el.classList.add("dragging");
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", el.dataset.id);
});
document.addEventListener("dragover", (e) => {
  const col = e.target.closest("[data-drop]");
  if (dragged && col) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    document
      .querySelectorAll(".drag-over")
      .forEach((c) => c.classList.remove("drag-over"));
    col.classList.add("drag-over");
  }
});
document.addEventListener("drop", (e) => {
  const col = e.target.closest("[data-drop]");
  if (!dragged || !col) return;
  e.preventDefault();
  if (col.dataset.drop !== dragged.from)
    act(
      {
        type: "issue.move",
        issueId: dragged.id,
        from: dragged.from,
        stepId: col.dataset.drop,
      },
      { msg: "Issue moved" },
    ).catch(notifyError);
});
document.addEventListener("dragend", () => {
  dragged = null;
  document
    .querySelectorAll(".dragging,.drag-over")
    .forEach((c) => c.classList.remove("dragging", "drag-over"));
});
document.addEventListener("keydown", (event) => {
  if (!ui.s?.workspace) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (ui.s) open("search");
    return;
  }
  if (event.key === "Escape") {
    if (ui.menu) {
      ui.menu = null;
      menuRender();
    } else if (ui.dialog) close();
    else if (ui.sidebar) {
      ui.sidebar = false;
      render();
    }
    return;
  }
  if (ui.dialog && event.key === "Tab" && !ui.menu) {
    const list = [
      ...overlay.querySelectorAll(
        "button:not([disabled]),input:not([disabled]),textarea,select,a[href]",
      ),
    ].filter((el) => el.getClientRects().length);
    const first = list[0],
      last = list.at(-1);
    if (
      event.shiftKey &&
      (document.activeElement === first ||
        !overlay.contains(document.activeElement))
    ) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
    return;
  }
  if (
    (event.metaKey || event.ctrlKey) &&
    event.key === "Enter" &&
    document.activeElement?.tagName === "TEXTAREA"
  ) {
    document.activeElement.form?.requestSubmit();
    event.preventDefault();
    return;
  }
  if (
    ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName) ||
    event.target.isContentEditable ||
    !ui.s
  )
    return;
  if (event.key === "Enter" || event.key === " ") {
    const card = event.target.closest('article[data-a="detail"]');
    if (card) {
      event.preventDefault();
      showDetail(card.dataset.id);
    }
    return;
  }
  if (!ui.dialog && !event.ctrlKey && !event.metaKey && !event.altKey) {
    if (event.key.toLowerCase() === "n") {
      event.preventDefault();
      newIssue();
    }
    if (event.key.toLowerCase() === "c" && project() && ui.s.workspace)
      open("chief");
    if (event.key === "/") {
      event.preventDefault();
      open("search");
    }
  }
});
window.addEventListener("popstate", () => {
  const q = new URLSearchParams(location.hash.slice(1));
  ui.projectId =
    ui.s?.projects.find((p) => p.id === q.get("project"))?.id ||
    ui.s?.projects[0]?.id ||
    "";
  ui.page = q.get("view") || "board";
  ui.queueStep = q.get("step") || "";
  ui.dialog =
    q.get("issue") && issue(q.get("issue")) ? issueRoute(q, ui.s) : null;
  ui.menu = null;
  render();
});
window.addEventListener("resize", () => {
  if (ui.menu) {
    ui.menu = null;
    menuRender();
  }
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) sync();
});
if (ui.s) render();
await sync(true);
setInterval(() => {
  if (!document.hidden && !ui.pending && !dragged) sync();
}, 3500);
