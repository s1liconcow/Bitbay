import {
  ui,
  waiting,
  project,
  issue,
  person,
  portrait,
  stepOf,
  stepsFor,
  button,
  ib,
  option,
  whoOptions,
  projectRoles,
  COLORS,
  LABELS,
  PRIORITIES,
} from "./store.js";
import {
  icon,
  esc,
  avatar,
  priorityIcon,
  statusIcon,
  labelView,
  relativeTime,
} from "./icons.js";
import {
  defaultSelection,
  harnessLabels,
  isPlanner,
  localHarnesses,
  matchingCapability,
  modelChoices,
  providerOnline,
} from "./capabilities.js";
import { hasRole, roleLabels, workspacePath } from "./permissions.js";
import { retainedStages, topologies } from "./topologies.js";
import { runActive } from "./model.js";
import { lifecycleView } from "./lifecycle.js";
import { projectMark } from "./views.js";
const err = '<div class="form-error" role="alert" hidden></div>';
const dataId = (id) => 'data-id="' + esc(id) + '"';
const input = (name, value, ph = "", props = "") =>
  '<input name="' +
  name +
  '" value="' +
  esc(value) +
  '" placeholder="' +
  esc(ph) +
  '" ' +
  props +
  ">";
const field = (label, control) =>
  '<label class="field"><span>' + esc(label) + "</span>" + control + "</label>";
const area = (name, value, ph = "", rows = 3, props = "") =>
  '<textarea name="' +
  name +
  '" rows="' +
  rows +
  '" placeholder="' +
  esc(ph) +
  '" ' +
  props +
  ">" +
  esc(value) +
  "</textarea>";
const select = (name, ops, props = "") =>
  '<select name="' + name + '" ' + props + ">" + ops + "</select>";
const choices = (values, chosen) =>
  values.map((v) => option(v, v, chosen)).join("");
const controls = (label, extra = "") =>
  '<div class="form-actions">' +
  button("Cancel", "close", "", "btn ghost") +
  '<button class="btn primary" type="submit" ' +
  extra +
  ">" +
  esc(label) +
  "</button></div>";
const frm = (name, body) =>
  '<form data-form="' + name + '">' + err + body + "</form>";
function frame(title, body, opts = {}) {
  const head =
    '<div class="' +
    (opts.drawer ? "panel" : "modal") +
    '-head"><div class="dialog-title">' +
    (opts.glyph ? icon(opts.glyph, 18) : "") +
    '<h2 id="dialog-title">' +
    esc(title) +
    "</h2></div>" +
    ib("Close", "close", "close") +
    "</div>";
  return (
    '<div class="scrim ' +
    (opts.drawer ? "drawer" : "") +
    '" data-scrim><section class="' +
    (opts.drawer ? "panel" : "modal") +
    (opts.wide ? " wide" : "") +
    '" role="dialog" aria-modal="true" aria-labelledby="dialog-title">' +
    head +
    '<div class="' +
    (opts.drawer ? "panel-scroll" : "modal-body") +
    '" data-scroll="dialog">' +
    body +
    "</div>" +
    (opts.footer || "") +
    "</section></div>"
  );
}
function issueEditor(d) {
  const existing = d.id ? issue(d.id) : null,
    parent = d.parentId ? issue(d.parentId) : null,
    p = project();
  const v = {
    title: "",
    description: "",
    stepId: d.step || p.steps[0].id,
    priority: "Medium",
    label: "Feature",
    assignee:
      p.steps.find((st) => st.id === d.step)?.agents[0] ||
      p.steps[0].agents[0] ||
      "",
    ...(existing || {}),
    ...d.form,
  };
  const body =
    (parent
      ? '<div class="inline-info">' +
        icon("workflow", 14) +
        "Follow-up to " +
        esc(parent.key + " · " + parent.title) +
        "</div>"
      : "") +
    field(
      "Title",
      input(
        "title",
        v.title,
        "What needs to happen?",
        'required maxlength="180" data-autofocus',
      ),
    ) +
    field(
      "Description",
      area(
        "description",
        v.description,
        "Add context, requirements, or acceptance criteria…",
        4,
        'maxlength="16000"',
      ),
    ) +
    '<div class="field-row">' +
    field(
      "Workflow step",
      select(
        "stepId",
        p.steps.map((st) => option(st.id, st.name, v.stepId)).join(""),
      ),
    ) +
    field("Assignee", select("assignee", whoOptions(v.assignee))) +
    "</div>" +
    '<div class="field-row">' +
    field("Label", select("label", choices(LABELS, v.label))) +
    field("Priority", select("priority", choices(PRIORITIES, v.priority))) +
    "</div>" +
    controls(
      existing ? "Save changes" : parent ? "Create follow-up" : "Create issue",
    );
  return frame(
    existing ? "Edit " + existing.key : parent ? "New follow-up" : "New issue",
    frm("issue", body),
    { glyph: "issues" },
  );
}
function entry(note) {
  return (
    '<div class="update-entry"><span class="entry-glyph">' +
    portrait(note.author, 20) +
    '</span><div class="entry-body"><div class="entry-by"><b>' +
    esc(person(note.author).name) +
    '</b><span class="entry-kind">' +
    (note.type === "handoff"
      ? "Handoff"
      : note.type === "update"
        ? "Agent update"
        : "Note") +
    "</span><time>" +
    relativeTime(note.at) +
    "</time></div><p>" +
    esc(note.body) +
    "</p></div></div>"
  );
}
function refRow(i) {
  return i
    ? '<button class="related-row" data-a="detail" data-id="' +
        esc(i.id) +
        '">' +
        statusIcon(stepOf(i), 15) +
        "<small>" +
        esc(i.key) +
        "</small><b>" +
        esc(i.title) +
        "</b>" +
        icon("chevronRight", 14) +
        "</button>"
    : "";
}
function detail(d) {
  const i = issue(d.id);
  if (!i)
    return frame("Issue unavailable", "<p>This issue could not be found.</p>");
  const step = stepOf(i),
    run = ui.s.jobs.find(
      (j) =>
        j.issueId === i.id &&
        ["running", "queued"].includes(j.status) &&
        (j.kind !== "brief" || j.stepId),
    );
  const relations = ui.s.issues.filter(
    (it) => it.parentId === i.id || it.id === i.parentId,
  );
  const tabs = [
    ["activity", "Activity", i.notes.length],
    ["lifecycle", "Lifecycle"],
    ["artifacts", "Artifacts", i.artifacts.length],
    ["related", "Related", relations.length],
  ];
  let section = "";
  if (d.tab === "lifecycle") section = lifecycleView(d, issue(i.parentId));
  else if (d.tab === "artifacts")
    section =
      '<div class="section-label"><h3>Attached artifacts</h3>' +
      button("Attach", "attach", "clip", "btn small") +
      "</div>" +
      (!i.artifacts.length
        ? '<p class="panel-empty">No artifacts attached yet.</p>'
        : "") +
      i.artifacts
        .map(
          (a) =>
            '<button class="artifact-block" data-a="artifact" ' +
            dataId(a.id) +
            ">" +
            (a.type === "mockup" || a.mime?.startsWith("image/")
              ? '<img src="' +
                (a.type === "mockup"
                  ? "/onboarding.svg"
                  : esc(
                      workspacePath(
                        "/api/artifacts/" + a.fileKey,
                        ui.user?.workspaceId,
                      ),
                    )) +
                '" alt="' +
                esc(a.name) +
                '">'
              : "") +
            "<span>" +
            icon(
              a.type === "mockup" || a.mime?.startsWith("image/")
                ? "image"
                : "doc",
              16,
            ) +
            esc(a.name) +
            "</span></button>",
        )
        .join("");
  else if (d.tab === "related")
    section =
      '<div class="section-label"><h3>Related issues</h3>' +
      button("Follow-up", "followup", "plus", "btn small") +
      "</div>" +
      (relations.map(refRow).join("") ||
        '<p class="panel-empty">No linked issues yet.</p>');
  else
    section =
      (i.notes.map(entry).join("") ||
        '<p class="panel-empty">The first update will appear here.</p>') +
      '<form data-form="note" class="composer">' +
      err +
      area(
        "body",
        ui.drafts["note-" + i.id] || "",
        "Leave a note for the team…",
        2,
        'required maxlength="12000"',
      ) +
      '<div class="composer-foot">' +
      button("Attach artifact", "attach", "clip", "btn small ghost") +
      '<button type="submit" class="btn small primary">Post note</button></div></form>';
  const upper =
    '<div class="detail-identity">' +
    labelView(i.label) +
    (i.done
      ? '<span class="accepted">' + icon("check", 13) + "Completed</span>"
      : "") +
    "</div><h1>" +
    esc(i.title) +
    '</h1><p class="detail-desc">' +
    esc(i.description || "No description yet.") +
    "</p>" +
    '<div class="detail-props"><div class="property"><span>Step</span><button data-a="move-menu">' +
    statusIcon(step, 15) +
    esc(step.name) +
    icon("chevron", 13) +
    '</button></div><div class="property"><span>Priority</span><button data-a="edit-issue">' +
    priorityIcon(i.priority) +
    esc(i.priority) +
    '</button></div><div class="property"><span>Assignee</span><button data-a="edit-issue">' +
    portrait(i.assignee, 17) +
    esc(person(i.assignee).name) +
    '</button></div><div class="property"><span>Project</span><b>' +
    projectMark(project()) +
    esc(project().name) +
    "</b></div></div>" +
    '<div class="detail-actions">' +
    button("Edit issue", "edit-issue", "pencil", "btn small") +
    (step.agents.length && !i.done && !run
      ? button("Run agent", "run", "play", "btn small")
      : "") +
    button("Follow-up", "followup", "workflow", "btn small") +
    button("Ask Chief", "chief", "chief", "btn small") +
    button(
      i.done ? "Reopen" : "Complete",
      "complete",
      "circleCheck",
      "btn small",
    ) +
    "</div>" +
    (run
      ? '<div class="inline-info">' +
        icon(runActive(run) ? "activity" : "clock", 15) +
        esc(
          (runActive(run) ? "Running with " : "Queued for ") +
            person(run.roleId).name,
        ) +
        '<span class="grow"></span>' +
        button(
          "Cancel run",
          "cancel-job",
          "",
          "btn small ghost",
          dataId(run.id),
        ) +
        "</div>"
      : "") +
    '<div class="tabs">' +
    tabs
      .map(
        ([id, name, n]) =>
          '<button class="' +
          (d.tab === id ? "active" : "") +
          '" data-a="detail-tab" data-id="' +
          id +
          '">' +
          name +
          (n ? " · " + n : "") +
          "</button>",
      )
      .join("") +
    "</div>" +
    section;
  return frame(i.key, upper, { drawer: true, glyph: "issues" });
}
function attachDialog(d) {
  const text = d.attachMode === "text",
    v = d.form || {};
  return frame(
    "Attach an artifact",
    frm(
      "attach",
      '<div class="segmented" style="width:max-content"><button type="button" class="' +
        (!text ? "active" : "") +
        '" data-a="attach-mode" data-id="file">' +
        icon("clip", 14) +
        'File</button><button type="button" class="' +
        (text ? "active" : "") +
        '" data-a="attach-mode" data-id="text">' +
        icon("doc", 14) +
        "Text</button></div>" +
        (text
          ? field(
              "Name",
              input(
                "name",
                v.name,
                "Design notes.md",
                'required maxlength="110"',
              ),
            ) +
            field(
              "Content",
              area(
                "body",
                v.body,
                "Write or paste the artifact…",
                8,
                'required maxlength="50000"',
              ),
            )
          : field(
              "File",
              '<input type="file" name="file" accept="image/png,image/jpeg,image/webp,image/gif,text/plain,text/markdown,.md,application/json,application/pdf" required><small class="field-note">Images, PDF, Markdown, JSON, or text. Up to 5 MB.</small>',
            )) +
        controls("Attach artifact"),
    ),
    { glyph: "clip" },
  );
}
function artifactDialog(d) {
  const a = issue(d.issueId)?.artifacts.find((a) => a.id === d.id);
  if (!a) return frame("Artifact unavailable", "");
  const body =
    a.type === "mockup" || a.mime?.startsWith("image/")
      ? '<img class="artifact-image" src="' +
        (a.type === "mockup"
          ? "/onboarding.svg"
          : esc(
              workspacePath(
                "/api/artifacts/" + a.fileKey,
                ui.user?.workspaceId,
              ),
            )) +
        '" alt="' +
        esc(a.name) +
        '">'
      : a.type === "file"
        ? '<a class="btn" href="' +
          esc(
            workspacePath("/api/artifacts/" + a.fileKey, ui.user?.workspaceId),
          ) +
          '" download>' +
          icon("download", 15) +
          "Download " +
          esc(a.name) +
          "</a>"
        : '<pre class="code-block">' + esc(a.body) + "</pre>";
  return frame(
    a.name,
    body +
      '<p class="help-text section-spacer">Attached by ' +
      esc(person(a.author).name) +
      " · " +
      relativeTime(a.at) +
      "</p>",
    { wide: true, glyph: "image" },
  );
}
function workflow(d) {
  const p = project(),
    steps = d.steps;
  const content =
    '<p class="dialog-intro">Assign roles, choose when work starts, and set the handoff routes for each step.</p>' +
    button(
      "Ask the Chief of Staff for a workflow",
      "ask-setup",
      "chief",
      "btn small",
    ) +
    err +
    steps
      .map((st, index) => {
        const locked = ui.s.issues.some(
          (i) => i.projectId === p.id && i.stepId === st.id,
        );
        return (
          '<section class="wf-step" data-step-section="' +
          esc(st.id) +
          '"><div class="wf-heading">' +
          statusIcon(st, 16) +
          '<input class="wf-name" aria-label="Step name" maxlength="48" value="' +
          esc(st.name) +
          '" data-wf="name" data-step="' +
          esc(st.id) +
          '"><div class="wf-controls">' +
          ib(
            "Move step earlier",
            "step-up",
            "chevronUp",
            dataId(st.id) + (index === 0 ? " disabled" : ""),
          ) +
          ib(
            "Move step later",
            "step-down",
            "chevronDown",
            dataId(st.id) + (index === steps.length - 1 ? " disabled" : ""),
          ) +
          ib(
            locked
              ? "Move issues out of this step before removing it"
              : "Remove step",
            "step-remove",
            "trash",
            dataId(st.id) + (locked || steps.length === 1 ? " disabled" : ""),
          ) +
          '</div></div><div class="wf-body">' +
          '<div class="wf-section"><span>' +
          esc(
            st.agents.length
              ? st.agents.length +
                  " agent " +
                  (st.agents.length === 1 ? "slot" : "slots")
              : "Human only",
          ) +
          "</span>" +
          button(
            "Add agent",
            "slot-add",
            "plus",
            "btn small ghost",
            dataId(st.id),
          ) +
          "</div>" +
          (st.agents.length
            ? '<div class="agent-slots">' +
              st.agents
                .map(
                  (id, n) =>
                    '<span class="slot">' +
                    portrait(id, 14) +
                    '<select aria-label="Agent role for ' +
                    esc(st.name) +
                    " slot " +
                    (n + 1) +
                    '" data-wf="slot" data-step="' +
                    esc(st.id) +
                    '" data-index="' +
                    n +
                    '">' +
                    projectRoles()
                      .map((pr) => option(pr.id, pr.name, id))
                      .join("") +
                    "</select>" +
                    ib(
                      "Remove agent slot",
                      "slot-remove",
                      "close",
                      'data-id="' + esc(st.id) + '" data-index="' + n + '"',
                    ) +
                    "</span>",
                )
                .join("") +
              "</div>"
            : "") +
          (st.agents.length
            ? field(
                "Start runs",
                select(
                  "run-policy",
                  [
                    ["arrival", "When an issue enters"],
                    ["handoff", "On agent handoff"],
                    ["manual", "Manually"],
                  ]
                    .map(([id, label]) => option(id, label, st.runPolicy))
                    .join(""),
                  'data-wf="policy" data-step="' + esc(st.id) + '"',
                ),
              )
            : "") +
          '<div class="wf-section"><span>Handoff routes</span></div><div class="route-options">' +
          steps
            .map(
              (dest) =>
                '<label class="check-row"><input type="checkbox" data-wf="route" data-step="' +
                esc(st.id) +
                '" value="' +
                esc(dest.id) +
                '" ' +
                (st.next.includes(dest.id) ? "checked" : "") +
                ">" +
                esc(st.id === dest.id ? "Repeat this step" : dest.name) +
                "</label>",
            )
            .join("") +
          "</div>" +
          '<div class="color-options">' +
          COLORS.map(
            (c) =>
              '<button class="swatch tone-' +
              c +
              (c === st.color ? " chosen" : "") +
              '" data-a="step-color" data-id="' +
              esc(st.id) +
              '" data-color="' +
              c +
              '" aria-label="' +
              esc(st.name + " color " + c) +
              '"><i></i></button>',
          ).join("") +
          "</div></div></section>"
        );
      })
      .join("") +
    button("Add workflow step", "step-add", "plus", "btn add-step");
  return frame("Workflow editor", content, {
    drawer: true,
    glyph: "workflow",
    footer:
      '<div class="wf-footer"><small class="muted">' +
      steps.length +
      " steps</small>" +
      button("Save workflow", "workflow-save", "", "btn primary") +
      "</div>",
  });
}
function roleDialog(d) {
  const old = ui.s.roles.find((r) => r.id === d.id);
  const role = {
    name: "",
    description: "",
    prompt: "",
    useProviderDefaults: true,
    ...old,
    ...d.form,
  };
  const validChoice = modelChoices(ui.s.providers, d.id, role.harness)
    .get(role.model)
    ?.has(role.thinking);
  const replacing = old && !role.useProviderDefaults && !validChoice;
  if (role.useProviderDefaults || !validChoice)
    Object.assign(
      role,
      defaultSelection(
        role.harness,
        ui.s.providers,
        d.id,
        role.useProviderDefaults ? undefined : role,
      ),
    );
  const harnesses =
    d.id === "chief" ? ["builtin", ...localHarnesses] : localHarnesses;
  const models = modelChoices(ui.s.providers, d.id, role.harness);
  const efforts = [...(models.get(role.model) || [])];
  const available = ui.s.providers.filter(
    (p) => providerOnline(p) && matchingCapability(p, role),
  );
  const modelOptions = [...models.keys()]
    .map((model) => option(model, model, role.model))
    .join("");
  return frame(
    old ? "Edit agent role" : "New agent role",
    frm(
      "role",
      field(
        "Role name",
        input(
          "name",
          role.name,
          "e.g. Release engineer",
          'required maxlength="50" data-autofocus',
        ),
      ) +
        field(
          "Responsibilities",
          input(
            "description",
            role.description,
            "e.g. Release validation",
            'maxlength="80"',
          ),
        ) +
        field(
          "Harness",
          select(
            "harness",
            harnesses
              .map((h) => option(h, harnessLabels[h], role.harness))
              .join(""),
            "required",
          ),
        ) +
        (role.harness !== "builtin"
          ? '<label class="check-row"><input type="checkbox" name="useProviderDefaults"' +
            (role.useProviderDefaults ? " checked" : "") +
            ">Use provider defaults</label>"
          : "") +
        '<div class="field-row">' +
        field("Model", select("model", modelOptions, "required")) +
        field(
          "Thinking effort",
          select("thinking", choices(efforts, role.thinking), "required"),
        ) +
        "</div>" +
        (replacing
          ? '<p class="help-text">The saved selection is unavailable. Save this role to apply the selection shown.</p>'
          : "") +
        (role.harness !== "builtin"
          ? '<p class="help-text">' +
            (available.length
              ? "Available on " +
                esc(available.map((p) => p.label).join(", ")) +
                "."
              : role.useProviderDefaults
                ? "This role will use a matching provider’s defaults when it connects."
                : "You can save this role now. Its tasks will wait for a provider that offers this selection.") +
            "</p>"
          : "") +
        field(
          "System prompt",
          area(
            "prompt",
            role.prompt,
            "Describe how this role should work and hand tasks off…",
            5,
            'required maxlength="10000"',
          ),
        ) +
        controls("Save role"),
    ),
    { glyph: "bot" },
  );
}
function proposalView(msg) {
  if (!msg.proposals?.length) return "";
  return (
    msg.proposals
      .map((p) => {
        if (p.status === "accepted")
          return (
            '<div class="accepted">' +
            icon("circleCheck", 14) +
            esc(
              p.kind === "move"
                ? "Handoff applied"
                : p.kind === "edit"
                  ? "Update applied"
                  : "Added to board",
            ) +
            "</div>" +
            refRow(issue(p.issueId))
          );
        const step = project().steps.find((st) => st.id === p.stepId),
          edit = ui.drafts["proposal-" + p.id] || {};
        const currentStep = project().steps.find(
          (st) => st.id === (edit.stepId || p.stepId),
        );
        return (
          '<div class="draft-card"><label class="draft-title"><input type="checkbox" data-draft="' +
          esc(p.id) +
          '" ' +
          (ui.drafts["checked-" + p.id] !== false ? "checked" : "") +
          "><span>" +
          esc(edit.title || p.title) +
          "</span></label><small>" +
          (step ? statusIcon(currentStep || step, 13) : "") +
          esc(
            (p.kind === "move" ? "Move to " : "") +
              (currentStep?.name || "Choose a step"),
          ) +
          (p.kind === "create"
            ? '<button class="inline-link" data-a="edit-draft" data-id="' +
              esc(p.id) +
              '" data-message="' +
              esc(msg.id) +
              '">Edit draft</button>'
            : "") +
          "</small></div>"
        );
      })
      .join("") +
    (msg.proposals.some((p) => p.status === "draft")
      ? '<div class="proposal-actions">' +
        button(
          "Approve selected",
          "approve",
          "check",
          "btn small primary",
          dataId(msg.id),
        ) +
        "</div>"
      : "")
  );
}
function chiefDialog(d) {
  const p = project(),
    w = waiting(),
    messages = ui.s.chats.filter((m) => m.projectId === p.id),
    chief = person("chief"),
    parent = d.parentId ? issue(d.parentId) : null;
  const intro =
    '<div class="chief-intro"><h3>' +
    esc(p.name) +
    " briefing</h3><p>" +
    (w.length
      ? w.length +
        " " +
        (w.length === 1 ? "issue needs" : "issues need") +
        " a human review."
      : "Your human review queue is clear.") +
    "</p>" +
    w.map(refRow).join("") +
    "</div>";
  const body =
    intro +
    messages
      .map(
        (m) =>
          '<div data-message-id="' +
          esc(m.id) +
          '" class="chat-entry ' +
          (m.author === "chief" ? "" : "human") +
          '"><div class="entry-by">' +
          portrait(m.author, 18) +
          "<b>" +
          esc(person(m.author).name) +
          "</b><time>" +
          relativeTime(m.at) +
          "</time></div><p>" +
          esc(m.body) +
          "</p>" +
          (m.refs || []).map((id) => refRow(issue(id))).join("") +
          setupOptions(m) +
          proposalView(m) +
          "</div>",
      )
      .join("");
  const footer =
    '<div class="chief-bottom">' +
    (parent
      ? '<div class="inline-info">' +
        icon("link", 13) +
        "Discussing " +
        esc(parent.key) +
        "</div>"
      : "") +
    '<div class="quick-prompts"><button data-a="prompt" data-id="Summarize the board">Summarize board</button><button data-a="prompt" data-id="What needs review?">Review queue</button>' +
    (!parent && hasRole(ui.user, "admin")
      ? '<button data-a="ask-setup">Set up workflow</button>'
      : "") +
    '</div><form class="composer" data-form="chat">' +
    err +
    area(
      "body",
      ui.drafts["chat-" + p.id] || "",
      "Describe an intent or ask about this board…",
      2,
      'required maxlength="4000" data-autofocus',
    ) +
    '<div class="composer-foot"><small>' +
    esc(
      isPlanner(chief)
        ? "Built-in planner"
        : chief.model + " · " + chief.thinking,
    ) +
    '</small><button class="btn small primary" type="submit">' +
    icon("send", 14) +
    "Send</button></div></form></div>";
  return frame("Chief of Staff", body, {
    drawer: true,
    glyph: "chief",
    footer,
  });
}
function editDraft(d) {
  const msg = ui.s.chats.find((m) => m.id === d.messageId),
    orig = msg.proposals.find((p) => p.id === d.id),
    v = { ...orig, ...ui.drafts["proposal-" + orig.id], ...d.form };
  return frame(
    "Edit issue draft",
    frm(
      "draft",
      field(
        "Title",
        input(
          "title",
          v.title,
          "Issue title",
          'required maxlength="180" data-autofocus',
        ),
      ) +
        field("Description", area("description", v.description, "", 5)) +
        field(
          "Workflow step",
          select(
            "stepId",
            project()
              .steps.map((st) => option(st.id, st.name, v.stepId))
              .join(""),
          ),
        ) +
        controls("Save draft"),
    ),
    { glyph: "pencil" },
  );
}
function connect(d) {
  const linked = ui.s.providers,
    token = d.token;
  const body =
    '<p class="dialog-intro">Start a provider in your repository to run queued tasks with your local Codex, Claude or agy CLI. It reports the models and thinking efforts it can run.</p>' +
    (linked.length
      ? '<div class="section-label"><h3>Paired providers</h3></div>' +
        linked
          .map(
            (c) =>
              '<div class="member-line">' +
              icon("terminal", 16) +
              "<span>" +
              esc(c.label) +
              '</span><span class="grow"></span>' +
              ib("Revoke provider token", "revoke", "trash", dataId(c.id)) +
              "</div>",
          )
          .join("")
      : "") +
    (d.setupCommand
      ? '<hr class="section-rule"><h3 class="section-title">Start the local provider</h3>' +
        '<p class="help-text">Download the provider into your repository. Copy the command before closing this dialog, then run it in that directory.</p>' +
        button("Copy setup command", "copy-setup", "copy", "btn primary") +
        '<details class="setup-command"><summary>Show command and credentials</summary><pre class="code-block">' +
        esc(d.setupCommand) +
        "</pre></details>"
      : token
        ? '<div class="inline-info">' +
          icon("lock", 15) +
          'Copy this provider token before closing.</div><div class="share-field"><input class="control secret-token" readonly value="' +
          esc(token) +
          '" aria-label="Provider token">' +
          ib("Copy provider token", "copy-token", "copy") +
          "</div>"
        : frm(
            "connect",
            field(
              "Provider name",
              input(
                "label",
                d.form?.label || "",
                "e.g. Development laptop",
                'required maxlength="70"',
              ),
            ) +
              '<button class="btn primary" type="submit">' +
              icon("link", 15) +
              "Create provider token</button>",
          )) +
    '<hr class="section-rule"><a class="btn small" href="/bitbay-runner.mjs" download="bitbay-runner.mjs">' +
    icon("download", 14) +
    "Download local provider</a>";
  return frame("Connect local provider", body, {
    wide: true,
    glyph: "terminal",
  });
}
function runDialog(d) {
  const i = issue(d.issueId),
    step = stepOf(i),
    slots = [...new Set(step.agents)],
    selected =
      d.form?.roleId || (slots.includes(i.assignee) ? i.assignee : slots[0]);
  return frame(
    "Run an agent",
    frm(
      "run",
      '<p class="help-text">' +
        esc(i.key + " · " + i.title) +
        "</p>" +
        field(
          "Agent role",
          select(
            "roleId",
            slots.map((id) => option(id, person(id).name, selected)).join(""),
          ),
        ) +
        '<p class="help-text">' +
        (isPlanner(person(selected))
          ? "The Chief of Staff will draft follow-up work in the project thread."
          : ui.s.providers.some(
                (p) =>
                  providerOnline(p) && matchingCapability(p, person(selected)),
              )
            ? "An online provider can run this role."
            : "The task will wait for a provider that supports this role’s model and effort.") +
        "</p>" +
        controls(isPlanner(person(selected)) ? "Plan follow-up" : "Queue run"),
    ),
    { glyph: "play" },
  );
}
function peopleList() {
  const people = [...ui.s.members];
  if (ui.user && !people.some((p) => p.id === ui.user.id)) people.push(ui.user);
  return people
    .map(
      (m) =>
        '<div class="member-line">' +
        avatar(m, 28) +
        "<span>" +
        esc(m.name) +
        "</span><small>" +
        (m.id === ui.user?.id ? "You" : "Member") +
        "</small></div>",
    )
    .join("");
}
function shareDialog() {
  const link =
    location.origin +
    workspacePath(location.pathname, ui.user?.workspaceId) +
    "#" +
    new URLSearchParams({ project: ui.projectId, view: "board" });
  return frame(
    "Share this board",
    '<p>Send this board link to teammates with a bitbay account.</p><label class="field"><span>Board link</span></label><div class="share-field"><input aria-label="Board link" readonly class="control" value="' +
      esc(link) +
      '">' +
      button("Copy", "copy-share", "copy", "btn") +
      '</div><hr class="section-rule">' +
      (ui.user?.verified
        ? '<a class="btn" href="' +
          esc(workspacePath("/settings/access", ui.user.workspaceId)) +
          '">Members and invitations</a>'
        : '<h3 class="section-title">Workspace members</h3>' + peopleList()),
    { glyph: "userPlus" },
  );
}
function settingsDialog(d) {
  return frame(
    "Workspace settings",
    frm(
      "settings",
      field(
        "Workspace name",
        input(
          "name",
          d.form?.name ?? ui.s.workspace,
          "Workspace name",
          'required maxlength="55" data-autofocus',
        ),
      ) +
        '<div class="section-label"><h3>Members</h3>' +
        (ui.user?.verified
          ? '<a class="btn small" href="' +
            esc(workspacePath("/settings/access", ui.user.workspaceId)) +
            '">Manage access</a>'
          : button("Share board", "share", "userPlus", "btn small")) +
        "</div><div>" +
        (ui.user?.verified ? "" : peopleList()) +
        "</div>" +
        controls("Save changes"),
    ),
    { glyph: "settings" },
  );
}
function newProject(d) {
  const v = d.form || {};
  return frame(
    "New project",
    frm(
      "new-project",
      field(
        "Project name",
        input(
          "name",
          v.name,
          "e.g. Mobile release",
          'required maxlength="55" data-autofocus',
        ),
      ) +
        '<div class="field-row">' +
        field(
          "Issue prefix",
          input(
            "prefix",
            v.prefix,
            "MOB",
            'required maxlength="6" pattern="[A-Za-z]{1,6}"',
          ),
        ) +
        field(
          "Project color",
          select("color", choices(COLORS, v.color || "violet")),
        ) +
        "</div>" +
        '<label class="choice-row"><span>Ask the Chief of Staff to suggest a workflow</span><input type="checkbox" name="setup" ' +
        (v.setup ? "checked" : "") +
        "></label>" +
        controls("Create project"),
    ),
    { glyph: "folder" },
  );
}
function setupOptions(message) {
  if (!message.setup) return "";
  return (
    '<div class="setup-options">' +
    message.setup.options
      .map((id) => {
        const preset = topologies.find((item) => item.id === id);
        if (!preset) return "";
        if (message.setup.applied)
          return message.setup.applied === id
            ? '<div class="accepted">' +
                icon("check", 15) +
                esc(preset.name) +
                " applied</div>"
            : "";
        return (
          '<section class="setup-option"><h4>' +
          esc(preset.name) +
          "</h4><p>" +
          esc(preset.description) +
          "</p>" +
          button(
            "Preview workflow",
            "preview-setup",
            "workflow",
            "btn small",
            dataId(id) + ' data-message="' + esc(message.id) + '"',
          ) +
          "</section>"
        );
      })
      .join("") +
    "</div>"
  );
}

function setupPreview(d) {
  const preset = topologies.find((item) => item.id === d.id);
  const retained = retainedStages(project(), ui.s.issues, preset);
  const stages = preset.stages
    .map((stage) => {
      const role = preset.roles.find((item) => item.key === stage.role);
      const next = stage.next.map(
        (id) => preset.stages.find((item) => item.id === id).name,
      );
      return (
        "<li><strong>" +
        esc(stage.name) +
        "</strong><span>" +
        esc(role?.name || "Human") +
        (stage.slots ? " · " + stage.slots + " slots" : "") +
        (stage.manual ? " · queue manually" : "") +
        (next.length ? " → " + esc(next.join(" or ")) : "") +
        "</span></li>"
      );
    })
    .join("");
  const roles = preset.roles
    .map((role) => {
      const existing = ui.s.roles.find(
        (r) =>
          r.projectId === project().id &&
          r.templateKey === preset.id + "-" + role.key,
      );
      const chosen = d.form?.[role.key] ?? existing?.harness ?? role.harness;
      return (
        '<div class="setup-role">' +
        field(
          role.name,
          select(
            role.key,
            localHarnesses
              .map((id) => option(id, harnessLabels[id], chosen))
              .join(""),
          ),
        ) +
        '<p class="help-text">' +
        esc(existing?.prompt || role.prompt) +
        "</p></div>"
      );
    })
    .join("");
  return frame(
    preset.name,
    frm(
      "apply-setup",
      "<p>" +
        esc(preset.handoff) +
        '</p><h3 class="section-title">Stages and handoffs</h3><ol class="setup-stages">' +
        stages +
        "</ol>" +
        (retained.length
          ? '<p class="inline-info">Existing issues stay in ' +
            esc(retained.map((st) => st.name).join(", ")) +
            ".</p>"
          : "") +
        '<h3 class="section-title">Roles and harnesses</h3>' +
        roles +
        '<p class="help-text">Based on <a target="_blank" rel="noreferrer" href="' +
        esc(preset.url) +
        '">' +
        esc(preset.source) +
        "</a>.</p>" +
        (hasRole(ui.user, "admin")
          ? controls("Apply workflow")
          : '<p class="help-text">An admin can apply this workflow.</p>'),
    ),
    { glyph: "workflow", wide: true },
  );
}

function projectManager() {
  const row = (p, archived) =>
    '<div class="manage-project">' +
    projectMark(p) +
    "<strong>" +
    esc(p.name) +
    "</strong><div>" +
    (archived
      ? button("Restore", "restore-project", "", "btn small", dataId(p.id))
      : button("Archive", "archive-project", "", "btn small", dataId(p.id))) +
    ib("Delete " + p.name, "delete-project", "trash", dataId(p.id)) +
    "</div></div>";
  const archived = ui.s.archivedProjects || [];
  return frame(
    "Manage projects",
    '<h3 class="section-title">Active projects</h3>' +
      (ui.s.projects.map((p) => row(p, false)).join("") ||
        '<p class="help-text">No active projects.</p>') +
      '<h3 class="section-title section-spacer">Archived projects</h3>' +
      (archived.map((p) => row(p, true)).join("") ||
        '<p class="help-text">No archived projects.</p>'),
    { glyph: "folder" },
  );
}

function projectConfirmation(d) {
  const removing = d.action === "delete";
  const label = removing ? "Delete project" : "Archive project";
  return frame(
    label,
    frm(
      "manage-project",
      "<p>" +
        (removing
          ? "Permanently delete <strong>" +
            esc(d.name) +
            "</strong>, including its issues, files, run history and briefings?"
          : "Archive <strong>" +
            esc(d.name) +
            "</strong> and cancel its pending runs? You can restore the project and its history later.") +
        "</p>" +
        (removing
          ? field(
              "Type the project name to confirm",
              input(
                "name",
                d.form?.name,
                d.name,
                'required autocomplete="off" data-autofocus',
              ),
            )
          : "") +
        '<div class="form-actions">' +
        button("Cancel", "close", "", "btn ghost") +
        '<button class="btn ' +
        (removing ? "danger" : "primary") +
        '" type="submit">' +
        label +
        "</button></div>",
    ),
    { glyph: removing ? "trash" : "folder" },
  );
}

export const tourStops = [
  {
    page: "board",
    title: "Follow an issue",
    icon: "board",
    text: "Each column is a stage. Open an issue to see its original request, notes, artifacts and handoffs. Drag a card when it is ready for the next stage.",
  },
  {
    page: "board",
    title: "Plan with the Chief of Staff",
    icon: "chief",
    text: "Open a briefing to turn an idea into issue drafts. An admin can also ask for a workflow, preview its stages and assign a harness to each agent role.",
  },
  {
    page: "agents",
    title: "Give each role a job",
    icon: "bot",
    text: "The agent roster holds role instructions and model choices. Connect a local provider to let its installed harnesses pick up matching work.",
  },
  {
    page: "runs",
    title: "Track runs with your team",
    icon: "list",
    text: "The run queue shows what is waiting, who picked it up and how it finished. Use Share to invite teammates or send them a board link.",
  },
];

function tourDialog(d) {
  const stop = tourStops[d.step];
  return frame(
    stop.title,
    '<div class="tour-progress" aria-label="Step ' +
      (d.step + 1) +
      " of " +
      tourStops.length +
      '">' +
      tourStops
        .map(
          (_, index) =>
            '<i class="' + (index <= d.step ? "filled" : "") + '"></i>',
        )
        .join("") +
      '</div><p class="tour-text">' +
      esc(stop.text) +
      '</p><div class="tour-actions">' +
      button("Skip tour", "finish-tour", "", "btn ghost") +
      '<span class="grow"></span>' +
      (d.step ? button("Back", "tour-back", "", "btn") : "") +
      (d.step === tourStops.length - 1
        ? button("Finish tour", "finish-tour", "check", "btn primary")
        : button("Next", "tour-next", "", "btn primary")) +
      "</div>",
    { glyph: stop.icon },
  );
}

export function searchResults(q = "") {
  const match = q.toLowerCase().trim(),
    items = ui.s.issues
      .filter((i) =>
        (i.key + " " + i.title + " " + i.description)
          .toLowerCase()
          .includes(match),
      )
      .slice(0, 14);
  return (
    '<div class="search-sect">' +
    (match ? "Matching issues" : "Recent issues") +
    "</div>" +
    items
      .map(
        (i) =>
          '<button class="search-result" data-a="detail" data-id="' +
          esc(i.id) +
          '">' +
          statusIcon(stepOf(i), 15) +
          "<small>" +
          esc(i.key) +
          "</small><b>" +
          esc(i.title) +
          "</b></button>",
      )
      .join("") +
    (!items.length ? '<p class="panel-empty">No matching issues.</p>' : "")
  );
}
export function renderDialog() {
  const d = ui.dialog;
  if (!d || !ui.s) return "";
  switch (d.type) {
    case "detail":
      return detail(d);
    case "issue":
      return issueEditor(d);
    case "attach":
      return attachDialog(d);
    case "artifact":
      return artifactDialog(d);
    case "workflow":
      return workflow(d);
    case "role":
      return roleDialog(d);
    case "chief":
      return chiefDialog(d);
    case "draft":
      return editDraft(d);
    case "connect":
      return connect(d);
    case "run":
      return runDialog(d);
    case "members":
      return frame("Workspace members", peopleList(), { glyph: "users" });
    case "share":
      return shareDialog();
    case "settings":
      return settingsDialog(d);
    case "new-project":
      return newProject(d);
    case "tour":
      return tourDialog(d);
    case "setup-preview":
      return setupPreview(d);
    case "manage-projects":
      return projectManager();
    case "confirm-project":
      return projectConfirmation(d);
    case "workspaces":
      return frame(
        "Switch workspace",
        d.error
          ? '<p class="form-error">' + esc(d.error) + "</p>"
          : d.workspaces
            ? d.workspaces
                .map(
                  (w) =>
                    '<a class="workspace-choice" data-a="switch-workspace" ' +
                    dataId(w.id) +
                    ' href="' +
                    esc(workspacePath("/", w.id)) +
                    '">' +
                    icon("layers", 17) +
                    "<strong>" +
                    esc(w.name || "Name your workspace") +
                    "</strong><small>" +
                    esc(roleLabels[w.role]) +
                    "</small>" +
                    (w.id === ui.user.workspaceId ? icon("check", 15) : "") +
                    "</a>",
                )
                .join("") +
              button(
                "Create a workspace",
                "create-workspace",
                "plus",
                "btn section-spacer",
              )
            : "<p>Loading workspaces…</p>",
        { glyph: "layers" },
      );
    case "search":
      return (
        '<div class="scrim" data-scrim><section class="modal wide" role="dialog" aria-modal="true" aria-label="Search workspace"><div class="search-box">' +
        icon("search", 19) +
        '<input id="global-search" placeholder="Search issues across projects…" aria-label="Search issues" data-autofocus autocomplete="off" value="' +
        esc(d.query || "") +
        '"><kbd>Esc</kbd></div><div class="search-results">' +
        searchResults(d.query || "") +
        "</div></section></div>"
      );
    default:
      return "";
  }
}
export function renderMenu() {
  const m = ui.menu;
  if (!m || !ui.s) return "";
  const row = (l, a, ic, id) =>
    '<button class="menu-row" data-a="' +
    a +
    '" ' +
    (id ? dataId(id) : "") +
    ">" +
    icon(ic, 15) +
    esc(l) +
    "</button>";
  let html = "",
    wide = false;
  if (m.type === "filter") {
    wide = true;
    html =
      '<div class="pop-title">Filter issues</div>' +
      field(
        "Label",
        select(
          "label",
          option("", "Any label", ui.filters.label) +
            choices(LABELS, ui.filters.label),
          'data-filter="label"',
        ),
      ) +
      field(
        "Priority",
        select(
          "priority",
          option("", "Any priority", ui.filters.priority) +
            choices(PRIORITIES, ui.filters.priority),
          'data-filter="priority"',
        ),
      ) +
      field(
        "Assignee",
        select(
          "agent",
          option("", "Anyone", ui.filters.agent) +
            [...projectRoles(), ...ui.s.members]
              .map((a) => option(a.id, a.name, ui.filters.agent))
              .join(""),
          'data-filter="agent"',
        ),
      ) +
      button("Clear filters", "clear-filters", "", "btn small ghost");
  } else if (m.type === "display") {
    wide = true;
    html =
      '<div class="pop-title">Display options</div>' +
      field(
        "Sort issues",
        select(
          "sort",
          choices(
            ["Board order", "Priority", "Recently updated"],
            ui.display.sort,
          ),
          'data-display="sort"',
        ),
      ) +
      ["artifacts", "labels", "complete"]
        .map(
          (v, i) =>
            '<label class="choice-row">' +
            ["Artifact previews", "Issue labels", "Completed issues"][i] +
            '<input type="checkbox" data-display="' +
            v +
            '" ' +
            (ui.display[v] ? "checked" : "") +
            "></label>",
        )
        .join("");
  } else if (m.type === "step-menu")
    html =
      row("Add issue", "new-at-step", "plus", m.id) +
      row("Run queue and providers", "queue", "list", m.id) +
      row("Configure step", "workflow", "workflow", m.id);
  else if (m.type === "move-menu")
    html = project()
      .steps.map(
        (st) =>
          '<button class="menu-row" data-a="move" ' +
          dataId(st.id) +
          ">" +
          statusIcon(st, 15) +
          esc(st.name) +
          (stepOf(issue(ui.dialog.id)).id === st.id
            ? '<span class="grow"></span>' + icon("check", 14)
            : "") +
          "</button>",
      )
      .join("");
  else if (m.type === "workspace-menu")
    html =
      (ui.user?.verified
        ? row("Switch workspace", "workspaces", "layers")
        : "") +
      row("Workspace tour", "tour", "help") +
      (hasRole(ui.user, "admin")
        ? row("Manage projects", "manage-projects", "folder")
        : "") +
      row("Workspace settings", "settings", "settings") +
      row("Workspace members", "members", "users") +
      row("Share board", "share", "link");
  else if (m.type === "projects-menu")
    html =
      ui.s.projects
        .map(
          (p) =>
            '<button class="menu-row" data-a="project" ' +
            dataId(p.id) +
            ">" +
            projectMark(p) +
            esc(p.name) +
            "</button>",
        )
        .join("") +
      '<hr class="menu-rule">' +
      (hasRole(ui.user, "admin")
        ? row("Manage projects", "manage-projects", "folder") +
          row("New project", "new-project", "plus")
        : "");
  return (
    '<div class="pop ' +
    (wide ? "wide" : "") +
    '" role="group" aria-label="' +
    esc(m.type) +
    '">' +
    html +
    "</div>"
  );
}
