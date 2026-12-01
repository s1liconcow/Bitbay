import { icon, esc, avatar } from "./icons.js";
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
export const runActive = (job) =>
  job.status === "running" && job.expires > Date.now();

export function defaultView(state, user) {
  return {
    s: state,
    user,
    projectId: state?.projects[0]?.id || "",
    page: "board",
    queueStep: "",
    mode: "board",
    sidebar: false,
    search: "",
    filters: { label: "", priority: "", agent: "" },
    display: {
      artifacts: true,
      labels: true,
      complete: false,
      sort: "Board order",
    },
    online: true,
    initialError: "",
    group: "Everything",
  };
}
export function boardModel(ui) {
  const project = () =>
    ui.s?.projects.find((p) => p.id === ui.projectId) || ui.s?.projects[0];
  const issue = (id) => ui.s?.issues.find((i) => i.id === id);
  const person = (id) =>
    ui.s?.roles.find((p) => p.id === id) ||
    ui.s?.members.find((m) => m.id === id) ||
    ui.s?.demoPeople?.find((m) => m.id === id) ||
    (id === ui.user?.id ? ui.user : null) || { id: "", name: "Unassigned" };
  const portrait = (id, size = 22) => {
    const p = person(id);
    return p.prompt
      ? icon(p.id === "chief" ? "chief" : "bot", size)
      : p.id
        ? avatar(p, size)
        : icon("user", size);
  };
  const stepsFor = (i) => ui.s.projects.find((p) => p.id === i.projectId).steps;
  const stepOf = (i) => stepsFor(i).find((s) => s.id === i.stepId);
  function filterIssues() {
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
        (a, b) =>
          PRIORITIES.indexOf(b.priority) - PRIORITIES.indexOf(a.priority),
      );
    if (ui.display.sort === "Recently updated")
      items.sort((a, b) => b.updatedAt - a.updatedAt);
    return items;
  }
  const projectRoles = () =>
    ui.s.roles.filter(
      (role) => !role.projectId || role.projectId === ui.projectId,
    );
  const whoOptions = (selected) =>
    option("", "Unassigned", selected) +
    [
      ...projectRoles(),
      ...ui.s.members,
      ...(ui.user && !ui.s.members.some((p) => p.id === ui.user.id)
        ? [ui.user]
        : []),
    ]
      .map((p) => option(p.id, p.name, selected))
      .join("");

  return {
    ui,
    project,
    issue,
    person,
    portrait,
    stepsFor,
    stepOf,
    filterIssues,
    whoOptions,
    projectRoles,
  };
}
