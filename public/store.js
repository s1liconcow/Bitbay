import { workspacePath } from "./permissions.js";
import { providerOnline } from "./capabilities.js";
import { icon, esc } from "./icons.js";
import { boardModel, defaultView, runActive } from "./model.js";
import { createWorkspaceViews } from "./views.js";
export { button, ib, option, LABELS, PRIORITIES, COLORS } from "./model.js";
const stored = (k, f) => {
  try {
    const value =
      localStorage.getItem("bitbay." + k) ??
      localStorage.getItem("foundry." + k);
    return JSON.parse(value) ?? f;
  } catch {
    return f;
  }
};
export const save = (k, v) => {
  try {
    localStorage.setItem("bitbay." + k, JSON.stringify(v));
  } catch {}
};
const initial = new URLSearchParams(location.hash.slice(1));
const memberKey = stored("device", null) || crypto.randomUUID();
save("device", memberKey);
const boot = document.getElementById("bitbay-state");
const snapshot = boot ? JSON.parse(boot.textContent) : {};
const initialView = defaultView(snapshot.state || null, snapshot.user || null);
export function issueRoute(params, state) {
  const id = params.get("issue");
  if (!id) return null;
  const tab = params.get("tab");
  return {
    type: "detail",
    id,
    tab: ["activity", "lifecycle", "artifacts", "related"].includes(tab)
      ? tab
      : state?.issues.find((i) => i.id === id)?.done
        ? "lifecycle"
        : "activity",
  };
}
const projectKey =
  "project" +
  (snapshot.user?.workspaceId ? "." + snapshot.user.workspaceId : "");
export const ui = {
  ...initialView,
  projectId:
    initial.get("project") || stored(projectKey, initialView.projectId),
  page: initial.get("view") || "board",
  queueStep: initial.get("step") || "",
  mode: stored("board-mode", "board"),
  dialog: issueRoute(initial, snapshot.state),
  menu: null,
  sidebar: false,
  search: "",
  display: {
    ...initialView.display,
    ...stored("display", {}),
  },
  pending: 0,
  handlers: {},
  drafts: {},
};
if (ui.s && !ui.s.projects.some((p) => p.id === ui.projectId))
  ui.projectId = ui.s.projects[0]?.id || "";
const model = boardModel(ui);
export const {
  project,
  issue,
  person,
  portrait,
  stepsFor,
  stepOf,
  filterIssues,
  whoOptions,
  projectRoles,
} = model;
export const { shell, waiting } = createWorkspaceViews(model);
export function toast(msg, error = false) {
  const box = document.getElementById("notifications"),
    el = document.createElement("div");
  el.className = "toast" + (error ? " error" : "");
  el.innerHTML =
    icon(error ? "help" : "circleCheck", 16) + "<span>" + esc(msg) + "</span>";
  box.append(el);
  setTimeout(() => el.remove(), 4400);
}
export function route(replace = false) {
  const q = new URLSearchParams({ project: ui.projectId, view: ui.page });
  if (ui.page === "runs" && ui.queueStep) q.set("step", ui.queueStep);
  if (ui.dialog?.type === "detail") {
    q.set("issue", ui.dialog.id);
    q.set("tab", ui.dialog.tab);
  }
  const path =
    workspacePath(location.pathname + location.search, ui.user?.workspaceId) +
    "#" +
    q;
  if (path !== location.pathname + location.search + location.hash)
    history[replace ? "replaceState" : "pushState"](null, "", path);
}
export function navigate(page, projectId = ui.projectId, queueStep = "") {
  ui.queueStep = queueStep;
  ui.page = page;
  ui.projectId = projectId;
  save(projectKey, projectId);
  ui.dialog = null;
  ui.menu = null;
  ui.sidebar = false;
  ui.search = "";
  ui.filters = { label: "", priority: "", agent: "" };
  route();
  ui.handlers.render();
}
export function open(type, data = {}) {
  ui.menu = null;
  ui.sidebar = false;
  const anchor = document.activeElement;
  if (!ui.dialog)
    ui.returnFocus = anchor?.dataset?.a
      ? { a: anchor.dataset.a, id: anchor.dataset.id }
      : null;
  ui.dialog = { type, ...data };
  if (type === "detail") {
    ui.dialog.tab = data.tab || "activity";
    ui.projectId = issue(data.id)?.projectId || ui.projectId;
  }
  route();
  ui.handlers.layers();
  ui.handlers.focus?.();
}
export function close() {
  if (ui.dialog?.type === "tour") {
    ui.handlers.finishTour().catch(notifyError);
    return;
  }
  const prev = ui.dialog?.back;
  if (prev) {
    ui.dialog = prev;
    route();
    ui.handlers.layers();
    ui.handlers.focus?.();
    return;
  }
  ui.dialog = null;
  ui.menu = null;
  route();
  ui.handlers.render();
  if (ui.returnFocus) {
    const target = [...document.querySelectorAll("[data-a]")].find(
      (e) =>
        e.dataset.a === ui.returnFocus.a && e.dataset.id === ui.returnFocus.id,
    );
    target?.focus({ preventScroll: true });
  }
}
const headers = () => ({
  "x-bitbay-member": memberKey,
  "x-bitbay-name": encodeURIComponent(stored("name", "Alex Morgan")).slice(
    0,
    120,
  ),
});
export async function call(path, body, form = false) {
  const res = await fetch(workspacePath(path, ui.user?.workspaceId), {
    method: body ? "POST" : "GET",
    headers: {
      ...headers(),
      ...(body ? { "X-Bitbay-Request": "1" } : {}),
      ...(body && !form ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? (form ? body : JSON.stringify(body)) : undefined,
    cache: "no-store",
  });
  const data = await res
    .json()
    .catch(() => ({ error: "The workspace did not return a response." }));
  if (res.status === 401)
    location.replace(
      workspacePath("/login", ui.user?.workspaceId) + location.hash,
    );
  if (
    res.status === 403 &&
    data.error === "You do not have access to this workspace."
  ) {
    ui.dialog = null;
    ui.s = null;
    ui.handlers.render();
    location.replace("/");
  }
  if (!res.ok)
    throw new Error(data.error || "The request could not be completed.");
  return data;
}
export function adopt(data) {
  if (data.state && (!ui.s || data.state.version >= ui.s.version))
    ui.s = data.state;
  if (
    ui.s &&
    !ui.s.projects.some((p) => p.id === ui.projectId) &&
    (ui.projectId || ui.s.projects.length)
  ) {
    ui.projectId = ui.s.projects[0]?.id || "";
    ui.dialog = null;
    ui.menu = null;
  }
  if (data.user) ui.user = data.user;
  ui.online = true;
}
export async function act(cmd, opts = {}) {
  const operationId = cmd.operationId || crypto.randomUUID();
  ui.pending++;
  try {
    const data = await call("/api/actions", { ...cmd, operationId });
    adopt(data);
    if (opts.msg) toast(opts.msg);
    if (opts.render !== false) ui.handlers.render();
    return data.result;
  } finally {
    ui.pending--;
  }
}
export function notifyError(e) {
  const err = document.querySelector("#overlay .form-error, #app .form-error");
  if (err) {
    err.hidden = false;
    err.textContent = e.message || String(e);
  } else toast(e.message || String(e), true);
}
let lastPresence = "";
export async function sync(initial = false) {
  try {
    const data = await call(
      "/api/workspace" + (ui.s ? "?after=" + ui.s.version : ""),
    );
    const before = ui.s?.version,
      previousRole = ui.user?.role,
      wasOnline = ui.online;
    adopt(data);
    if (!["board", "issues", "agents", "runs", "activity"].includes(ui.page))
      ui.page = "board";
    if (ui.dialog?.type === "detail" && !issue(ui.dialog.id)) ui.dialog = null;
    const presence =
      ui.s?.providers
        .filter(providerOnline)
        .map((p) => p.id)
        .join() +
      "/" +
      ui.s?.jobs
        .filter(runActive)
        .map((j) => j.id)
        .join();
    if (
      initial ||
      before !== ui.s?.version ||
      previousRole !== ui.user?.role ||
      !wasOnline ||
      presence !== lastPresence
    )
      ui.handlers.render(!initial);
    lastPresence = presence;
    if (initial) route(true);
  } catch (e) {
    ui.online = false;
    ui.initialError = e.message;
    if (initial || !ui.s) ui.handlers.render();
    else ui.handlers.render(true);
  }
}
