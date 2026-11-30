import { icon, esc, providerLogo, avatar } from "./icons.js";
const stored = (k, f) => {
  try {
    return JSON.parse(localStorage.getItem("foundry." + k)) ?? f;
  } catch {
    return f;
  }
};
export const save = (k, v) => {
  try {
    localStorage.setItem("foundry." + k, JSON.stringify(v));
  } catch {}
};
const initial = new URLSearchParams(location.hash.slice(1));
const memberKey = stored("device", null) || crypto.randomUUID();
save("device", memberKey);
export const ui = {
  s: null,
  user: null,
  projectId: initial.get("project") || stored("project", "platform"),
  page: initial.get("view") || "board",
  mode: stored("board-mode", "board"),
  dialog: initial.get("issue")
    ? { type: "detail", id: initial.get("issue"), tab: "activity" }
    : null,
  menu: null,
  sidebar: false,
  search: "",
  filters: { label: "", priority: "", agent: "" },
  display: {
    artifacts: true,
    labels: true,
    complete: false,
    sort: "Board order",
    ...stored("display", {}),
  },
  online: true,
  initialError: "",
  remoteDirty: false,
  pending: 0,
  handlers: {},
  drafts: {},
  group: "Everything",
};
export const project = () =>
  ui.s?.projects.find((p) => p.id === ui.projectId) || ui.s?.projects[0];
export const issue = (id) => ui.s?.issues.find((i) => i.id === id);
export const person = (id) =>
  ui.s?.profiles.find((p) => p.id === id) ||
  ui.s?.members.find((m) => m.id === id) ||
  (id === ui.user?.id ? ui.user : null) || { id: "", name: "Unassigned" };
export const portrait = (id, size = 22) => {
  const p = person(id);
  return p.provider
    ? providerLogo(p.provider, size)
    : p.id
      ? avatar(p, size)
      : icon("user", size);
};
export const stepsFor = (i) =>
  ui.s.projects.find((p) => p.id === i.projectId).steps;
export const stepOf = (i) => stepsFor(i).find((s) => s.id === i.stepId);
export const LABELS = [
  "Feature",
  "Design",
  "Infrastructure",
  "Bug",
  "Research",
  "Improvement",
];
export const PRIORITIES = ["Low", "Medium", "High", "Urgent"];
export const COLORS = ["slate", "violet", "blue", "amber", "mint", "rose"];
export const PROVIDERS = ["Codex", "Claude", "Antigravity"];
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
  if (ui.dialog?.type === "detail") q.set("issue", ui.dialog.id);
  const path = location.pathname + location.search + "#" + q;
  if (location.hash !== "#" + q)
    history[replace ? "replaceState" : "pushState"](null, "", path);
}
export function navigate(page, projectId = ui.projectId) {
  ui.page = page;
  ui.projectId = projectId;
  save("project", projectId);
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
  "x-foundry-member": memberKey,
  "x-foundry-name": encodeURIComponent(stored("name", "Alex Morgan")).slice(
    0,
    120,
  ),
});
export async function call(path, body, form = false) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: {
      ...headers(),
      ...(body && !form ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? (form ? body : JSON.stringify(body)) : undefined,
    cache: "no-store",
  });
  const data = await res
    .json()
    .catch(() => ({ error: "The workspace did not return a response." }));
  if (!res.ok)
    throw new Error(data.error || "The request could not be completed.");
  return data;
}
export function adopt(data) {
  if (data.state && (!ui.s || data.state.version >= ui.s.version))
    ui.s = data.state;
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
  const err = document.querySelector("#overlay .form-error");
  if (err) {
    err.hidden = false;
    err.textContent = e.message || String(e);
  } else toast(e.message || String(e), true);
}
export async function sync(initial = false) {
  try {
    const data = await call(
      "/api/workspace" + (ui.s ? "?after=" + ui.s.version : ""),
    );
    const before = ui.s?.version,
      wasOnline = ui.online;
    adopt(data);
    if (ui.s && !ui.s.projects.some((p) => p.id === ui.projectId))
      ui.projectId = ui.s.projects[0].id;
    if (!["board", "issues", "agents", "activity"].includes(ui.page))
      ui.page = "board";
    if (ui.dialog?.type === "detail" && !issue(ui.dialog.id)) ui.dialog = null;
    if (initial || before !== ui.s?.version || !wasOnline)
      ui.handlers.render(!initial);
    if (initial) route(true);
  } catch (e) {
    ui.online = false;
    ui.initialError = e.message;
    if (initial || !ui.s) ui.handlers.render();
    else ui.handlers.render(true);
  }
}
export function filterIssues() {
  let items = ui.s.issues.filter(
    (i) => i.projectId === ui.projectId && (!i.done || ui.display.complete),
  );
  const f = ui.filters,
    q = ui.search.trim().toLowerCase();
  if (f.label) items = items.filter((i) => i.label === f.label);
  if (f.priority) items = items.filter((i) => i.priority === f.priority);
  if (f.agent) items = items.filter((i) => i.assignee === f.agent);
  if (q)
    items = items.filter((i) =>
      [i.key, i.title, i.description, i.label, person(i.assignee).name]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  if (ui.display.sort === "Priority")
    items.sort(
      (a, b) => PRIORITIES.indexOf(b.priority) - PRIORITIES.indexOf(a.priority),
    );
  if (ui.display.sort === "Recently updated")
    items.sort((a, b) => b.updatedAt - a.updatedAt);
  return items;
}
export const button = (label, action, ico = "", cls = "btn", extra = "") =>
  '<button type="button" class="' +
  cls +
  '" data-a="' +
  action +
  '" ' +
  extra +
  ">" +
  (ico ? icon(ico, 16) : "") +
  esc(label) +
  "</button>";
export const ib = (label, action, ico, extra = "") =>
  '<button type="button" class="icon-button" title="' +
  esc(label) +
  '" aria-label="' +
  esc(label) +
  '" data-a="' +
  action +
  '" ' +
  extra +
  ">" +
  icon(ico, 16) +
  "</button>";
export const option = (v, txt, sel) =>
  '<option value="' +
  esc(v) +
  '" ' +
  (sel === v ? "selected" : "") +
  ">" +
  esc(txt) +
  "</option>";
export const whoOptions = (selected) =>
  option("", "Unassigned", selected) +
  [
    ...ui.s.profiles,
    ...ui.s.members,
    ...(ui.user && !ui.s.members.some((p) => p.id === ui.user.id)
      ? [ui.user]
      : []),
  ]
    .map((p) => option(p.id, p.name, selected))
    .join("");
