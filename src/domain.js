import {
  retainedStages,
  suggestedTopologies,
  topologies,
} from "../public/topologies.js";
import { COLORS, LABELS, PRIORITIES, defaultSteps } from "./seed.js";
import {
  actorStamp,
  briefingFacts,
  stageStamp,
  startSession,
  finishSession,
  stopJob,
  issueBrief,
  intentContext,
} from "./lifecycle.js";

import {
  PLANNER_MODEL,
  defaultSelection,
  inferHarness,
  isPlanner,
  localHarnesses,
  matchingCapability,
  modelChoices,
} from "../public/capabilities.js";

export class Problem extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
const requireValue = (value, message) => {
  if (!value) throw new Problem(message);
  return value;
};
export function clean(value, max = 4000) {
  return String(value ?? "")
    .trim()
    .slice(0, max);
}
const mustText = (value, title, max = 1000) =>
  requireValue(clean(value, max), title + " is required.");
const oneOf = (value, values, fallback) =>
  values.includes(value) ? value : fallback;
const getItem = (items, id, name) =>
  requireValue(
    items.find((item) => item.id === id),
    name + " could not be found.",
  );
const uid = () => crypto.randomUUID();
const now = () => Date.now();
const actorExists = (s, id, projectId) =>
  s.roles.some(
    (role) =>
      role.id === id && (!role.projectId || role.projectId === projectId),
  ) || s.members.some((m) => m.id === id);

export function publicState(state) {
  const { receipts, credentials, pendingDeletes, ...rest } = state;
  const archived = new Set(
    rest.projects.filter((p) => p.archivedAt).map((p) => p.id),
  );
  const active = (item) => !archived.has(item.projectId);
  return {
    ...rest,
    projects: rest.projects.filter((p) => !p.archivedAt),
    archivedProjects: rest.projects
      .filter((p) => p.archivedAt)
      .map(({ id, name, color, archivedAt }) => ({
        id,
        name,
        color,
        archivedAt,
      })),
    issues: rest.issues.filter(active).map(issueBrief),
    events: rest.events.filter(active),
    chats: rest.chats.filter(active),
    jobs: rest.jobs.filter(active).map(({ lease, sessions, ...job }) => job),
    providers: credentials.map(
      ({ id, kind, label, roleId, lastSeen, capabilities }) => ({
        id,
        kind,
        label,
        roleId,
        lastSeen,
        capabilities,
      }),
    ),
  };
}
export function ensureMember(s, user) {
  if (!user || s.roles.some((p) => p.id === user.id)) return;
  const entry = s.members.find((m) => m.id === user.id);
  if (!entry)
    s.members.push({
      id: user.id,
      name: clean(user.name, 70) || "Workspace member",
      avatar: "lavender",
    });
  else if (user.verified && user.name) entry.name = clean(user.name, 70);
}
function event(s, author, text, projectId = null, issueId = null) {
  const item = { id: uid(), at: now(), author, text, projectId, issueId };
  s.events.unshift(item);
  if (s.events.length > 900) s.events.length = 900;
  return item;
}
function stageEvent(s, issue, actor, label, text, extra = {}) {
  const item = event(s, actor, text, issue.projectId, issue.id);
  (issue.history ??= []).push({
    id: item.id,
    at: item.at,
    label,
    actor: actorStamp(s, actor),
    stage: stageStamp(projectFor(s, issue.projectId), issue.stepId),
    assignee: actorStamp(s, issue.assignee),
    ...extra,
  });
}
function addNote(issue, author, body, type = "note") {
  issue.notes.push({
    id: uid(),
    author,
    body: mustText(body, "Message", 12000),
    type,
    at: now(),
  });
  issue.updatedAt = now();
  return issue.notes.at(-1);
}
function issueFor(s, id) {
  const issue = getItem(s.issues, id, "Issue");
  projectFor(s, issue.projectId);
  return issue;
}
function projectFor(s, id) {
  const project = getItem(s.projects, id, "Project");
  if (project.archivedAt)
    throw new Problem("Restore this project before changing it.", 409);
  return project;
}
function stepFor(p, id) {
  return getItem(p.steps, id, "Step");
}
function createIssue(s, project, data, actor, source = {}) {
  const step = stepFor(project, data.stepId || project.steps[0].id);
  let parent = null;
  if (data.parentId) {
    parent = issueFor(s, data.parentId);
    requireValue(
      parent.projectId === project.id,
      "Follow-ups belong to the same project.",
    );
  }
  const title = mustText(data.title, "Issue title", 180);
  const issue = {
    id: uid(),
    key: project.prefix + "-" + String(project.nextNumber++).padStart(3, "0"),
    projectId: project.id,
    stepId: step.id,
    title,
    description: clean(data.description, 16000),
    label: oneOf(data.label, LABELS, "Feature"),
    priority: oneOf(data.priority, PRIORITIES, "Medium"),
    assignee: actorExists(s, data.assignee, project.id)
      ? data.assignee
      : step.agents[0] || null,
    parentId: parent?.id || null,
    done: false,
    createdAt: now(),
    updatedAt: now(),
    notes: [],
    artifacts: [],
  };
  issue.origin = {
    kind: parent ? "followup" : "manual",
    actor: actorStamp(s, actor),
    at: issue.createdAt,
    stage: stageStamp(project, step.id),
    title,
    description: issue.description,
    ...source,
  };
  s.issues.unshift(issue);
  if (parent)
    addNote(
      parent,
      actor,
      "Created follow-up " + issue.key + " · " + title,
      "update",
    );
  stageEvent(
    s,
    issue,
    actor,
    "Issue created",
    "created " + issue.key + (parent ? " as a follow-up to " + parent.key : ""),
  );
  queueOnEntry(s, issue, step, actor);
  return issue;
}
function cancelJobs(s, issueId, except, reason) {
  for (const job of s.jobs)
    if (
      job.issueId === issueId &&
      job.id !== except &&
      ["queued", "running"].includes(job.status)
    )
      stopJob(job, "cancelled", reason);
}
function moveIssue(s, issue, stepId, actor, fromRun, assignee) {
  const p = projectFor(s, issue.projectId),
    dest = stepFor(p, stepId);
  if (assignee !== undefined) issue.assignee = assignee;
  if (issue.stepId === stepId && !issue.done) {
    if (fromRun) queueOnEntry(s, issue, dest, actor, true);
    return;
  }
  const prev = stepFor(p, issue.stepId);
  const reopening = issue.done;
  cancelJobs(s, issue.id, fromRun, "The issue moved to " + dest.name + ".");
  issue.stepId = dest.id;
  issue.done = false;
  if (assignee === undefined && !dest.agents.includes(issue.assignee))
    issue.assignee = dest.agents[0] || null;
  const note = addNote(
    issue,
    actor,
    "Moved from " + prev.name + " to " + dest.name + ".",
    "handoff",
  );
  stageEvent(
    s,
    issue,
    actor,
    reopening ? "Issue reopened" : "Stage handoff",
    "moved " + issue.key + " to " + dest.name,
    { from: stageStamp(p, prev.id), noteId: note.id, runId: fromRun || null },
  );
  queueOnEntry(s, issue, dest, actor, !!fromRun);
}
function queueOnEntry(s, issue, step, actor, handoff = false) {
  if (!step.agents.length) return;
  if (
    step.runPolicy === "arrival" ||
    (handoff && step.runPolicy === "handoff")
  ) {
    const roleId = step.agents.includes(issue.assignee)
      ? issue.assignee
      : step.agents[0];
    queueJob(s, { issueId: issue.id, roleId }, actor);
  }
}
function saveWorkflow(s, cmd, actor) {
  const project = projectFor(s, cmd.projectId);
  if (cmd.base && cmd.base !== JSON.stringify(project.steps))
    throw new Problem(
      "The workflow changed in another session. Reopen it to apply your changes.",
      409,
    );
  requireValue(
    Array.isArray(cmd.steps) && cmd.steps.length >= 1 && cmd.steps.length <= 24,
    "Keep between 1 and 24 workflow steps.",
  );
  const ids = new Set(cmd.steps.map((v) => v.id));
  requireValue(
    ids.size === cmd.steps.length,
    "Each step needs a unique identifier.",
  );
  const steps = cmd.steps.map((step) => {
    requireValue(
      typeof step.id === "string" && /^[\w-]{1,80}$/.test(step.id),
      "Invalid step identifier.",
    );
    requireValue(
      Array.isArray(step.agents) &&
        step.agents.length <= 24 &&
        step.agents.every((id) =>
          s.roles.some(
            (role) =>
              role.id === id &&
              (!role.projectId || role.projectId === project.id),
          ),
        ),
      "Choose a valid role for each agent slot.",
    );
    requireValue(
      Array.isArray(step.next) && step.next.every((id) => ids.has(id)),
      "Choose a valid destination for every route.",
    );
    const policy = step.runPolicy ?? "handoff";
    requireValue(
      ["arrival", "handoff", "manual"].includes(policy),
      "Choose when this step should run.",
    );
    return {
      id: step.id,
      runPolicy: step.agents.length ? policy : "manual",
      name: mustText(step.name, "Step name", 48),
      color: oneOf(step.color, COLORS, "violet"),
      glyph: clean(step.glyph || "custom", 20),
      agents: [...step.agents],
      next: [...new Set(step.next)],
    };
  });
  for (const i of s.issues.filter((i) => i.projectId === project.id)) {
    requireValue(
      ids.has(i.stepId),
      "Move the issues out of a step before removing it.",
    );
  }
  for (const job of s.jobs.filter(
    (j) =>
      j.stepId &&
      j.projectId === project.id &&
      ["queued", "running"].includes(j.status),
  )) {
    if (!steps.find((st) => st.id === job.stepId)?.agents.includes(job.roleId))
      stopJob(
        job,
        "cancelled",
        "The role was removed from this workflow step.",
      );
  }
  project.steps = steps;
  event(s, actor, "updated the workflow", project.id);
}
function saveRole(s, cmd, actor, projectId) {
  const old = cmd.id ? getItem(s.roles, cmd.id, "Role") : null;
  if (old?.projectId) projectFor(s, old.projectId);
  if (old && cmd.base && cmd.base !== JSON.stringify(old))
    throw new Problem(
      "This role changed. Reopen it to edit the latest settings.",
      409,
    );
  let { harness, model, thinking } = cmd;
  // Explicit settings pin the role, including for older clients that echo a
  // whole role object. An automatic save delegates both values to the server.
  const automatic =
    (cmd.useProviderDefaults ?? !old) === true &&
    model === undefined &&
    thinking === undefined;
  if (
    automatic &&
    (harness === undefined ||
      localHarnesses.includes(harness) ||
      (old?.id === "chief" && harness === "builtin"))
  ) {
    ({ harness, model, thinking } = defaultSelection(
      harness ?? old?.harness,
      s.credentials,
      old?.id,
    ));
  } else if (harness === undefined) {
    harness = inferHarness(s.credentials, { id: old?.id, model, thinking });
  }
  requireValue(
    modelChoices(s.credentials, old?.id, harness).get(model)?.has(thinking),
    "Choose a model and thinking effort supported by the selected harness.",
  );
  const role = {
    id: old?.id || uid(),
    name: mustText(cmd.name, "Role name", 50),
    description: clean(cmd.description, 80),
    harness,
    useProviderDefaults: automatic && localHarnesses.includes(harness),
    model,
    thinking,
    prompt: mustText(cmd.prompt, "System prompt", 10000),
  };
  if (old) Object.assign(old, role);
  else s.roles.push(role);
  if (isPlanner(role)) {
    for (const job of s.jobs)
      if (
        job.kind === "brief" &&
        job.roleId === role.id &&
        job.status === "queued"
      )
        finishPlannerBrief(s, job);
  }
  event(
    s,
    actor,
    "saved the " + role.name + " role",
    old?.projectId || projectId,
  );
  return role.id;
}

// The provider reports only the model/effort combinations its local harnesses can run.
export function providerCapabilities(entries) {
  requireValue(
    Array.isArray(entries) && entries.length <= 300,
    "Download the current local provider and send its capability list.",
  );
  return entries.map((entry) => {
    requireValue(
      entry &&
        localHarnesses.includes(entry.harness) &&
        typeof entry.model === "string" &&
        entry.model.length <= 200 &&
        entry.model.trim() === entry.model &&
        entry.model.length &&
        entry.model !== PLANNER_MODEL &&
        Array.isArray(entry.efforts) &&
        entry.efforts.length > 0 &&
        entry.efforts.length <= 32 &&
        entry.efforts.every(
          (e) => typeof e === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(e),
        ),
      "Invalid harness, model or thinking efforts in the provider catalog.",
    );
    return {
      harness: entry.harness,
      model: entry.model,
      efforts: [...new Set(entry.efforts)],
      ...(entry.isDefault === true ? { isDefault: true } : {}),
      ...(entry.efforts.includes(entry.defaultEffort)
        ? { defaultEffort: entry.defaultEffort }
        : {}),
    };
  });
}
function readableTitle(value) {
  let t = clean(value, 175)
    .replace(
      /^\s*(?:please\s+)?(?:(?:we need|we want|i want|i need|help (?:me|us))(?:\s+to)?\s+|(?:create|make) (?:an? |new )?issue (?:for|to)\s+)/i,
      "",
    )
    .replace(/[.!;]+$/g, "")
    .trim();
  return (t[0]?.toUpperCase() || "") + t.slice(1);
}
function planIntent(project, text, parentId) {
  const initial = project.steps[0].id;
  const step = (name) =>
    project.steps.find((st) => st.name.toLowerCase().includes(name))?.id ||
    initial;
  let parts = text
    .split(
      /\n+|;|\s+and\s+(?=(?:add|build|fix|create|improve|implement|design|ship|test|update|support)\b)/i,
    )
    .map((v) => v.replace(/^\s*[-*\d.)]+\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 5);
  if (!parts.length) parts = [text];
  return parts.flatMap((part) => {
    const title = readableTitle(part).slice(0, 140),
      subject = title
        .replace(
          /^(?:build|ship|add|create|implement|launch|support|introduce|design)\s+(?:a |an |the )?/i,
          "",
        )
        .replace(/^./, (c) => c.toLowerCase());
    const bug = /\b(fix|bug|regression|crash|broken)\b/i.test(part);
    const priority = /\b(urgent|blocker|critical)\b/i.test(part)
      ? "Urgent"
      : bug
        ? "High"
        : "Medium";
    if (parts.length > 1 || parentId)
      return [
        {
          title,
          description:
            "Intent: " +
            part +
            "\n\nVerify the change against the requested behavior and record the handoff.",
          stepId: initial,
          priority,
          label: bug ? "Bug" : "Feature",
          parentId,
        },
      ];
    if (bug)
      return [
        {
          title: "Reproduce and diagnose " + subject,
          description:
            "Capture the observed behavior and the expected result for this report.\n\n" +
            part,
          stepId: initial,
          label: "Research",
          priority,
        },
        {
          title,
          description:
            "Address the cause identified during diagnosis. Include a regression check and a short handoff.\n\n" +
            part,
          stepId: step("build"),
          label: "Bug",
          priority,
        },
      ];
    return [
      {
        title: "Define the scope for " + subject,
        description:
          "Agree on the user flow, constraints, and acceptance criteria.\n\nTeam intent: " +
          part,
        stepId: initial,
        label: "Research",
        priority,
      },
      {
        title:
          /^(build|add|implement|ship|create|design|introduce|launch|support|update|improve)\b/i.test(
            title,
          )
            ? title
            : "Implement " + subject,
        description:
          "Deliver the agreed scope and attach the implementation handoff.\n\nTeam intent: " +
          part,
        stepId: step("build"),
        label: "Feature",
        priority,
      },
      {
        title: "Validate " + subject,
        description:
          "Exercise the primary path and edge cases, then record the result for review.\n\nTeam intent: " +
          part,
        stepId: step("valid") !== initial ? step("valid") : step("review"),
        label: "Improvement",
        priority,
      },
    ];
  });
}
export function briefing(s, project) {
  const open = s.issues.filter((i) => i.projectId === project.id && !i.done);
  const waiting = open.filter((i) => !stepFor(project, i.stepId).agents.length);
  return {
    open: open.length,
    waiting,
    automated: project.steps.filter((st) => st.agents.length).length,
  };
}
function chat(s, cmd, actor, runStepId = null, sourceJob = null) {
  const project = projectFor(s, cmd.projectId),
    message = mustText(cmd.body, "Intent", 4000);
  const parent = cmd.parentId ? issueFor(s, cmd.parentId) : null;
  if (parent)
    requireValue(
      parent.projectId === project.id,
      "Choose an issue in this project.",
    );
  const response = {
    id: uid(),
    requestId: uid(),
    sourceJobId: sourceJob?.id,
    sourceSessionId: sourceJob?.sessions?.at(-1)?.id,
    projectId: project.id,
    author: "chief",
    at: now(),
    body: "",
    proposals: [],
    refs: [],
  };
  const planner = getItem(s.roles, "chief", "Chief of Staff");
  response.planner = {
    name: planner.name,
    model: planner.model,
    harness: planner.harness,
  };
  const options = parent || sourceJob ? [] : suggestedTopologies(message);
  if (options.length) {
    response.body =
      options.length === 1
        ? "Here is a starting workflow for this project. Preview the stages and choose the harness for each role."
        : "Choose a pattern for the work your team does. Each preview shows the roles, harnesses and handoff routes.";
    response.setup = { options, base: JSON.stringify(project.steps) };
    response.planner = {
      name: "Chief of Staff",
      model: PLANNER_MODEL,
      harness: "builtin",
    };
  } else if (!isPlanner(planner)) {
    response.body =
      "Waiting for a provider to run the " + planner.name + " briefing.";
    s.jobs.unshift({
      id: uid(),
      kind: "brief",
      messageId: response.id,
      intent: message,
      issueId: parent?.id || null,
      projectId: project.id,
      stepId: runStepId,
      roleId: "chief",
      queuedRole: actorStamp(s, "chief"),
      queuedStage: stageStamp(project, runStepId),
      queuedBy: actorStamp(s, actor),
      status: "queued",
      at: now(),
      lease: null,
      expires: 0,
    });
  } else writePlannerReply(s, project, message, parent, response);
  s.chats.push(
    {
      id: response.requestId,
      actor: actorStamp(s, actor),
      projectId: project.id,
      author: actor,
      at: now(),
      body: message,
      refs: parent ? [parent.id] : [],
    },
    response,
  );
  if (parent && isPlanner(planner)) {
    stageEvent(
      s,
      parent,
      "chief",
      "Planning briefing",
      "answered a briefing for " + parent.key,
      { messageId: response.id, summary: response.body },
    );
  }
  return response.id;
}
function writePlannerReply(s, project, message, parent, response) {
  const keyRef = message.match(/\b([a-z]{2,6})-(\d+)\b/i);
  const match =
    keyRef &&
    s.issues.find(
      (i) =>
        i.projectId === project.id &&
        i.key.toLowerCase() ===
          keyRef[1].toLowerCase() + "-" + keyRef[2].padStart(3, "0"),
    );
  const b = briefing(s, project),
    lower = message.toLowerCase();
  if (
    match &&
    /^(?:please )?(?:rename|retitle|update|change|set)\b/i.test(message) &&
    /\s(?:to|as)\s/i.test(message)
  ) {
    const value = message.replace(/^.*?\s(?:to|as)\s+/i, "").trim();
    const field = /\bpriority\b/i.test(message)
      ? "priority"
      : /\bdescription\b/i.test(message)
        ? "description"
        : "title";
    const updated =
      field === "priority"
        ? PRIORITIES.find(
            (p) => p.toLowerCase() === value.toLowerCase().replace(/[.!]$/, ""),
          )
        : clean(value, field === "title" ? 180 : 16000);
    requireValue(
      updated,
      "Use a valid title, description, or priority for the update.",
    );
    response.body =
      "I drafted an update to the " +
      field +
      " of " +
      match.key +
      ". Review it before applying the change.";
    response.proposals = [
      {
        id: uid(),
        kind: "edit",
        issueId: match.id,
        title: match.key + " · " + field + " → " + updated,
        stepId: match.stepId,
        status: "draft",
        field,
        value: updated,
        original: match[field],
      },
    ];
  } else if (
    /\b(move|send|route|return)\b/i.test(message) &&
    match &&
    project.steps.some((st) => lower.includes(st.name.toLowerCase()))
  ) {
    const dest = project.steps
      .filter((st) => lower.includes(st.name.toLowerCase()))
      .at(-1);
    response.body =
      "I can move " +
      match.key +
      " to " +
      dest.name +
      ". Confirm the handoff below.";
    response.proposals = [
      {
        id: uid(),
        kind: "move",
        issueId: match.id,
        title: match.title,
        stepId: dest.id,
        status: "draft",
        sourceStep: match.stepId,
      },
    ];
  } else if (
    !parent &&
    /\b(summary|summarize|briefing|blocked|waiting|review queue|status|needs? (?:my |a )?review|needs? (?:my )?attention|how (?:is|are)|what(?:'s| is) (?:happening|ready))\b/i.test(
      message,
    )
  ) {
    if (match) {
      response.body =
        match.key +
        " is in " +
        stepFor(project, match.stepId).name +
        ". " +
        (match.notes.at(-1)?.body || match.description);
      response.refs = [match.id];
    } else {
      response.body =
        "There " +
        (b.open === 1 ? "is 1 open issue" : "are " + b.open + " open issues") +
        " across " +
        project.steps.length +
        " steps. " +
        (b.waiting.length
          ? b.waiting.length +
            " " +
            (b.waiting.length === 1 ? "is" : "are") +
            " waiting for a human handoff."
          : "The human review queue is clear.");
      response.refs = b.waiting.map((i) => i.id);
    }
  } else {
    const source = parent || (/follow.?up/i.test(message) ? match : null);
    const intent =
      message.replace(
        /^create (?:a )?follow[- ]?up(?: (?:for|on) [\w-]+)?[\s:,-]*/i,
        "",
      ) || message;
    const drafts = planIntent(project, intent, source?.id);
    response.body =
      (source
        ? "I drafted follow-up work for " + source.key + "."
        : "I broke this intent into " +
          drafts.length +
          " scoped " +
          (drafts.length === 1 ? "issue" : "issues") +
          ".") + " Review the drafts before adding them to your board.";
    response.proposals = drafts.map((p) => ({
      ...p,
      id: uid(),
      kind: "create",
      status: "draft",
    }));
  }
}
function finishPlannerBrief(s, job) {
  const response = getItem(s.chats, job.messageId, "Briefing");
  const project = projectFor(s, job.projectId);
  const planner = s.roles.find((r) => r.id === "chief");
  response.planner = {
    name: planner.name,
    model: planner.model,
    harness: planner.harness,
  };
  try {
    writePlannerReply(
      s,
      project,
      job.intent,
      job.issueId ? issueFor(s, job.issueId) : null,
      response,
    );
    job.status = "completed";
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    response.body = error.message;
    job.status = "failed";
  }
  response.at = job.finishedAt = now();
  job.summary = response.body;
  job.lease = null;
}
function acceptProposals(s, cmd, actor) {
  const msg = getItem(s.chats, cmd.messageId, "Briefing");
  const project = projectFor(s, msg.projectId);
  const selected = msg.proposals.filter(
    (p) => p.status === "draft" && cmd.ids?.includes(p.id),
  );
  requireValue(selected.length, "Choose a pending draft.");
  for (const p of selected) {
    const source = {
      messageId: msg.id,
      proposalId: p.id,
      sourceJobId: msg.sourceJobId,
      sourceSessionId: msg.sourceSessionId,
    };
    if (p.kind === "edit") {
      const issue = issueFor(s, p.issueId);
      requireValue(
        issue[p.field] === p.original,
        "A teammate changed this field. Ask for a new draft.",
      );
      issue[p.field] = p.value;
      issue.updatedAt = now();
      addNote(
        issue,
        actor,
        "Applied a Chief of Staff update to the " + p.field + ".",
        "handoff",
      );
      stageEvent(
        s,
        issue,
        actor,
        "Briefing update approved",
        "updated " + issue.key + " from the project briefing",
        source,
      );
    } else if (p.kind === "move") {
      const issue = issueFor(s, p.issueId);
      requireValue(
        issue.stepId === p.sourceStep,
        "The issue has already moved. Ask for a new handoff.",
      );
      moveIssue(s, issue, p.stepId, actor);
      stageEvent(
        s,
        issue,
        actor,
        "Briefing handoff approved",
        "approved a handoff for " + issue.key,
        source,
      );
    } else {
      const change = cmd.edits?.[p.id] || {};
      const stepId = change.stepId || p.stepId;
      p.issueId = createIssue(
        s,
        project,
        {
          ...p,
          title: change.title ?? p.title,
          description: change.description ?? p.description,
          stepId,
        },
        actor,
        {
          ...source,
          kind: "chief",
          ...briefingFacts(s, msg, p),
          planningJobId: s.jobs.find(
            (j) => j.kind === "brief" && j.messageId === msg.id,
          )?.id,
        },
      ).id;
    }
    p.status = "accepted";
    p.approvedBy = actorStamp(s, actor);
    p.approvedAt = now();
  }
  return selected.map((p) => p.issueId);
}
function queueJob(s, cmd, actor) {
  const issue = issueFor(s, cmd.issueId),
    project = projectFor(s, issue.projectId),
    step = stepFor(project, issue.stepId);
  requireValue(!issue.done, "Reopen this issue before starting work.");
  requireValue(
    step.agents.includes(cmd.roleId),
    "Choose an agent assigned to this step.",
  );
  const role = getItem(s.roles, cmd.roleId, "Role");
  requireValue(
    !s.jobs.some(
      (j) =>
        j.issueId === issue.id &&
        (j.kind !== "brief" || j.stepId) &&
        ["queued", "running"].includes(j.status),
    ),
    "This issue already has a pending run.",
  );
  if (role.id === "chief") {
    const messageId = chat(
      s,
      {
        projectId: project.id,
        parentId: issue.id,
        body: "Create a follow-up for " + issue.key + ": " + issue.title,
      },
      actor,
      step.id,
    );
    if (!isPlanner(role))
      return s.jobs.find((j) => j.messageId === messageId).id;
    addNote(
      issue,
      "chief",
      "Prepared a follow-up draft in the Chief of Staff thread.",
      "update",
    );
    event(
      s,
      "chief",
      "prepared a follow-up for " + issue.key,
      project.id,
      issue.id,
    );
    return null;
  }
  const job = {
    id: uid(),
    issueId: issue.id,
    projectId: project.id,
    stepId: step.id,
    roleId: role.id,
    queuedRole: actorStamp(s, role.id),
    queuedStage: stageStamp(project, step.id),
    queuedBy: actorStamp(s, actor),
    status: "queued",
    at: now(),
    lease: null,
    expires: 0,
  };
  s.jobs.unshift(job);
  event(
    s,
    actor,
    "queued " + issue.key + " for " + role.name,
    project.id,
    issue.id,
  );
  return job.id;
}
export function claimJob(s, provider) {
  for (const j of s.jobs)
    if (j.status === "running" && j.expires <= now()) {
      finishSession(j, "interrupted", "The provider lease expired.");
      j.status = "queued";
      j.lease = null;
      j.providerId = null;
      j.harness = null;
      if (
        j.kind === "brief" &&
        isPlanner(s.roles.find((r) => r.id === j.roleId))
      )
        finishPlannerBrief(s, j);
    }
  const running = s.jobs.filter((j) => j.status === "running");
  const job = s.jobs.findLast((j) => {
    if (j.status !== "queued") return false;
    const role = s.roles.find((r) => r.id === j.roleId);
    if (!matchingCapability(provider, role)) return false;
    if (
      j.kind === "brief" &&
      running.some((r) => r.kind === "brief" && r.projectId === j.projectId)
    )
      return false;
    if (!j.stepId) return j.kind === "brief";
    const step = stepFor(projectFor(s, j.projectId), j.stepId);
    const capacity = step.agents.filter((id) => id === j.roleId).length;
    return (
      running.filter(
        (r) =>
          r.projectId === j.projectId &&
          r.stepId === j.stepId &&
          r.roleId === j.roleId,
      ).length < capacity
    );
  });
  if (!job) return null;
  const role = getItem(s.roles, job.roleId, "Role");
  job.harness = matchingCapability(provider, role).harness;
  job.providerId = provider.id;
  job.model = role.model;
  job.thinking = role.thinking;
  job.status = "running";
  job.lease = uid();
  job.expires = now() + 120000;
  const session = startSession(s, job, provider, role);
  if (job.kind === "brief") {
    const project = projectFor(s, job.projectId);
    return {
      id: job.id,
      kind: "brief",
      sessionId: session.id,
      lease: job.lease,
      role: { ...role },
      harness: job.harness,
      intent: job.intent,
      issue: job.issueId ? issueBrief(issueFor(s, job.issueId)) : null,
      lineage: job.issueId ? intentContext(s, issueFor(s, job.issueId)) : [],
      project: { name: project.name, steps: project.steps },
      conversation: s.chats
        .filter((c) => c.projectId === project.id)
        .slice(-16),
      siblings: s.issues
        .filter((i) => i.projectId === project.id && !i.done)
        .map(({ id, key, title, stepId, description }) => ({
          id,
          key,
          title,
          stepId,
          description,
        }))
        .slice(0, 70),
    };
  }
  const issue = issueFor(s, job.issueId),
    project = projectFor(s, job.projectId);
  event(s, role.id, "started work on " + issue.key, project.id, issue.id);
  return {
    id: job.id,
    sessionId: session.id,
    lease: job.lease,
    issue: issueBrief(issue),
    lineage: intentContext(s, issue),
    followupStages: project.steps.map(({ id, name }) => ({ id, name })),
    followupFindings: s.issues
      .filter((child) => child.parentId === issue.id)
      .slice(0, 20)
      .map((child) => ({
        key: child.key,
        title: child.title,
        stepId: child.stepId,
        findings: child.notes.slice(-3).map((note) => clean(note.body, 2000)),
        artifacts: child.artifacts.slice(-3).map((item) => ({
          name: item.name,
          excerpt: clean(item.body, 2000),
        })),
      })),
    role: { ...role },
    harness: job.harness,
    routes: stepFor(project, job.stepId).next.map((id) => stepFor(project, id)),
    coordination: s.chats.filter((m) => m.projectId === project.id).slice(-10),
    siblings: s.issues
      .filter((i) => i.projectId === project.id && !i.done && i.id !== issue.id)
      .map(({ id, key, title, stepId }) => ({ id, key, title, stepId }))
      .slice(0, 50),
  };
}
export function requireRunLease(s, provider, cmd) {
  const job = getItem(s.jobs, cmd.id, "Run");
  requireValue(
    (job.providerId
      ? job.providerId === provider.id
      : !!provider.roleId && provider.roleId === job.roleId) &&
      job.status === "running" &&
      job.lease === cmd.lease &&
      job.expires > now(),
    "This run no longer holds the issue.",
  );
  return job;
}

export function reportJob(s, provider, cmd) {
  const job = requireRunLease(s, provider, cmd);
  const roleId = job.roleId;
  provider.lastSeen = now();
  job.expires = now() + 120000;
  if (cmd.type === "heartbeat") return true;
  if (job.kind === "brief") {
    requireValue(
      ["complete", "failed"].includes(cmd.type),
      "Unknown briefing action.",
    );
    const msg = getItem(s.chats, job.messageId, "Briefing"),
      project = projectFor(s, job.projectId);
    msg.body = mustText(cmd.summary, "Briefing", 10000);
    msg.at = now();
    if (cmd.type === "complete") {
      msg.refs = (Array.isArray(cmd.refs) ? cmd.refs : [])
        .filter((id) =>
          s.issues.some((i) => i.id === id && i.projectId === project.id),
        )
        .slice(0, 12);
      msg.proposals = (Array.isArray(cmd.proposals) ? cmd.proposals : [])
        .slice(0, 12)
        .map((p) => {
          const dest = stepFor(project, p.stepId || project.steps[0].id);
          if (p.kind === "move") {
            const i = issueFor(s, p.issueId);
            requireValue(
              i.projectId === project.id,
              "Choose an issue in this project.",
            );
            return {
              id: uid(),
              status: "draft",
              kind: "move",
              title: i.title,
              issueId: i.id,
              sourceStep: i.stepId,
              stepId: dest.id,
            };
          }
          if (p.kind === "edit") {
            const i = issueFor(s, p.issueId);
            requireValue(
              i.projectId === project.id,
              "Choose an issue in this project.",
            );
            requireValue(
              ["priority", "title", "description"].includes(p.field),
              "Choose an editable issue field.",
            );
            const value =
              p.field === "priority"
                ? requireValue(
                    PRIORITIES.includes(p.value) && p.value,
                    "Choose a valid priority.",
                  )
                : mustText(
                    p.value,
                    "New value",
                    p.field === "title" ? 180 : 16000,
                  );
            return {
              id: uid(),
              status: "draft",
              kind: "edit",
              title: i.key + " · " + p.field + " → " + value,
              field: p.field,
              value,
              original: i[p.field],
              issueId: i.id,
              stepId: i.stepId,
            };
          }
          return {
            id: uid(),
            kind: "create",
            status: "draft",
            title: mustText(p.title, "Proposal title", 180),
            description: clean(p.description, 16000),
            label: oneOf(p.label, LABELS, "Feature"),
            priority: oneOf(p.priority, PRIORITIES, "Medium"),
            parentId: job.issueId || null,
            stepId: dest.id,
          };
        });
    }
    job.status = cmd.type === "complete" ? "completed" : "failed";
    job.finishedAt = now();
    job.summary = msg.body;
    finishSession(job, job.status, job.summary, job.finishedAt);
    msg.planner = {
      name: job.sessions?.at(-1)?.role.name || job.queuedRole?.name,
      model: job.model,
      harness: job.harness,
    };
    job.lease = null;
    event(s, roleId, "updated the project briefing", project.id, job.issueId);
    return true;
  }
  const issue = issueFor(s, job.issueId),
    project = projectFor(s, job.projectId);
  if (cmd.type === "consult")
    return chat(
      s,
      { projectId: project.id, body: cmd.body, parentId: issue.id },
      roleId,
      null,
      job,
    );
  if (cmd.type === "update") {
    const note = addNote(issue, roleId, cmd.body, "update");
    note.sessionId = job.sessions?.at(-1)?.id;
    event(s, roleId, "posted an update on " + issue.key, project.id, issue.id);
    return true;
  }
  requireValue(
    ["complete", "failed"].includes(cmd.type),
    "Unknown run action.",
  );
  if (cmd.type === "complete") {
    if (cmd.nextStep)
      requireValue(
        stepFor(project, issue.stepId).next.includes(cmd.nextStep),
        "That handoff is outside the current routes.",
      );
    if (clean(cmd.description))
      issue.description = clean(cmd.description, 16000);
    for (const f of (Array.isArray(cmd.followups) ? cmd.followups : []).slice(
      0,
      8,
    ))
      createIssue(s, project, { ...f, parentId: issue.id }, roleId, {
        kind: "agent",
        sourceJobId: job.id,
        sourceSessionId: job.sessions?.at(-1)?.id,
      });
    for (const a of (Array.isArray(cmd.artifacts) ? cmd.artifacts : []).slice(
      0,
      8,
    )) {
      issue.artifacts.push({
        id: uid(),
        name: mustText(a.name, "Artifact name", 110),
        type: "text",
        sessionId: job.sessions?.at(-1)?.id,
        body: mustText(a.body, "Artifact content", 50000),
        author: roleId,
        at: now(),
      });
    }
  }
  const handoff = addNote(
    issue,
    roleId,
    cmd.summary || "Run finished.",
    "update",
  );
  handoff.sessionId = job.sessions?.at(-1)?.id;
  job.status = cmd.type === "complete" ? "completed" : "failed";
  job.lease = null;
  job.finishedAt = now();
  job.summary = clean(cmd.summary || "Run finished.", 12000);
  finishSession(job, job.status, job.summary, job.finishedAt);
  if (cmd.nextStep && cmd.type === "complete") {
    moveIssue(s, issue, cmd.nextStep, roleId, job.id);
  }
  event(
    s,
    roleId,
    (job.status === "failed"
      ? "reported a failed run on "
      : "completed a run on ") + issue.key,
    project.id,
    issue.id,
  );
  return true;
}

function applySetup(s, cmd, actor) {
  const message = getItem(s.chats, cmd.messageId, "Setup proposal");
  const project = projectFor(s, message.projectId);
  const preset = topologies.find((entry) => entry.id === cmd.topology);
  requireValue(
    preset && message.setup?.options.includes(preset.id),
    "Choose a proposed workflow.",
  );
  if (
    message.setup.applied ||
    message.setup.base !== JSON.stringify(project.steps)
  )
    throw new Problem(
      "The workflow changed. Ask the Chief of Staff for a fresh proposal.",
      409,
    );
  const ids = new Map();
  for (const role of preset.roles) {
    const templateKey = preset.id + "-" + role.key;
    const existing = s.roles.find(
      (entry) =>
        entry.projectId === project.id && entry.templateKey === templateKey,
    );
    const harness =
      cmd.harnesses?.[role.key] ?? existing?.harness ?? role.harness;
    requireValue(
      localHarnesses.includes(harness),
      "Choose a supported harness for each role.",
    );
    if (existing) {
      if (harness !== existing.harness)
        Object.assign(
          existing,
          defaultSelection(harness, s.credentials, existing.id),
          { useProviderDefaults: true },
        );
      ids.set(role.key, existing.id);
    } else {
      const id = saveRole(
        s,
        {
          name: role.name,
          description: preset.name,
          prompt: role.prompt,
          harness,
        },
        actor,
        project.id,
      );
      Object.assign(
        s.roles.find((entry) => entry.id === id),
        { projectId: project.id, templateKey },
      );
      ids.set(role.key, id);
    }
  }
  const steps = preset.stages.map((stage, index) => ({
    id: stage.id,
    name: stage.name,
    next: stage.next,
    agents: stage.role ? Array(stage.slots ?? 1).fill(ids.get(stage.role)) : [],
    runPolicy: stage.role && !stage.manual ? "arrival" : "manual",
    color: COLORS[index % COLORS.length],
    glyph: stage.role ? "custom" : "review",
  }));
  const retained = retainedStages(project, s.issues, preset);
  const valid = new Set([...steps, ...retained].map((step) => step.id));
  for (const step of retained)
    steps.push({
      ...step,
      next: [
        ...new Set([...step.next.filter((id) => valid.has(id)), steps[0].id]),
      ],
    });
  saveWorkflow(s, { projectId: project.id, steps }, actor);
  message.setup.applied = preset.id;
  event(s, actor, "applied the " + preset.name + " workflow", project.id);
  return project.id;
}

function projectObjects(issues, jobs) {
  return [
    ...issues.flatMap((issue) =>
      issue.artifacts.filter((a) => a.fileKey).map((a) => "files/" + a.fileKey),
    ),
    ...jobs.flatMap((job) =>
      (job.sessions || []).flatMap((session) => session.chunks || []),
    ),
  ];
}

function manageProject(s, cmd, actor) {
  const project = getItem(s.projects, cmd.projectId, "Project");
  if (cmd.type === "project.restore") {
    delete project.archivedAt;
    event(s, actor, "restored " + project.name, project.id);
    return project.id;
  }
  requireValue(
    cmd.confirmName === project.name,
    "Confirm the project name to continue.",
  );
  const belongs = (entry) => entry.projectId === project.id;
  const jobs = s.jobs.filter(belongs);
  const jobIds = new Set(jobs.map((job) => job.id));
  // A retried claim must never replay a cancelled lease or a deleted issue snapshot.
  for (const receipt of s.receipts)
    if (receipt.value?.lease && jobIds.has(receipt.value.id))
      receipt.value = null;
  if (cmd.type === "project.archive") {
    project.archivedAt = now();
    for (const job of jobs) {
      if (!["queued", "running"].includes(job.status)) continue;
      stopJob(job, "cancelled", "Project archived.");
      if (job.kind === "brief") {
        const message = s.chats.find((entry) => entry.id === job.messageId);
        if (message)
          message.body =
            "This briefing was cancelled when the project was archived.";
      }
    }
    event(s, actor, "archived " + project.name, project.id);
  } else {
    const objects = projectObjects(s.issues.filter(belongs), jobs);
    for (const field of ["issues", "jobs", "events", "chats", "roles"])
      s[field] = s[field].filter((entry) => !belongs(entry));
    s.projects = s.projects.filter((entry) => entry !== project);
    const retained = new Set(projectObjects(s.issues, s.jobs));
    s.pendingDeletes = [
      ...new Set([
        ...(s.pendingDeletes || []),
        ...objects.filter((key) => !retained.has(key)),
      ]),
    ];
    event(s, actor, "deleted " + project.name);
  }
  return project.id;
}

export function applyCommand(s, cmd, user) {
  ensureMember(s, user);
  const actor = user.id;
  switch (cmd.type) {
    case "issue.create":
      return createIssue(s, projectFor(s, cmd.projectId), cmd, actor).id;
    case "issue.edit": {
      const i = issueFor(s, cmd.issueId);
      if (
        cmd.base &&
        [
          "title",
          "description",
          "priority",
          "label",
          "assignee",
          "stepId",
        ].some(
          (k) =>
            cmd[k] !== undefined &&
            cmd[k] !== cmd.base[k] &&
            i[k] !== cmd.base[k],
        )
      )
        throw new Problem(
          "A teammate edited the same field. Reopen this issue to see their update.",
          409,
        );
      const changed = (k) =>
        cmd[k] !== undefined && (!cmd.base || cmd[k] !== cmd.base[k]);
      if (changed("title")) i.title = mustText(cmd.title, "Issue title", 180);
      if (changed("description")) i.description = clean(cmd.description, 16000);
      if (changed("priority"))
        i.priority = oneOf(cmd.priority, PRIORITIES, i.priority);
      if (changed("label")) i.label = oneOf(cmd.label, LABELS, i.label);
      const assignee = changed("assignee")
        ? actorExists(s, cmd.assignee, i.projectId)
          ? cmd.assignee
          : null
        : undefined;
      if (changed("stepId")) moveIssue(s, i, cmd.stepId, actor, null, assignee);
      else if (assignee !== undefined && assignee !== i.assignee) {
        i.assignee = assignee;
        stageEvent(
          s,
          i,
          actor,
          "Assignment changed",
          "changed the assignment on " + i.key,
        );
      }
      i.updatedAt = now();
      event(s, actor, "edited " + i.key, i.projectId, i.id);
      return i.id;
    }
    case "issue.move": {
      const i = issueFor(s, cmd.issueId);
      if (cmd.from && i.stepId !== cmd.from)
        throw new Problem("This issue moved in another session.", 409);
      moveIssue(s, i, cmd.stepId, actor);
      return i.id;
    }
    case "issue.done": {
      const i = issueFor(s, cmd.issueId);
      if (i.done === !!cmd.done) return i.id;
      const reopening = i.done && !cmd.done;
      i.done = !!cmd.done;
      i.updatedAt = now();
      if (i.done) cancelJobs(s, i.id, null, "The issue was completed.");
      if (reopening)
        queueOnEntry(
          s,
          i,
          stepFor(projectFor(s, i.projectId), i.stepId),
          actor,
        );
      stageEvent(
        s,
        i,
        actor,
        i.done ? "Issue completed" : "Issue reopened",
        (i.done ? "completed " : "reopened ") + i.key,
      );
      return i.id;
    }
    case "note.add": {
      const i = issueFor(s, cmd.issueId);
      addNote(i, actor, cmd.body);
      event(s, actor, "left a note on " + i.key, i.projectId, i.id);
      return i.id;
    }
    case "artifact.add": {
      const i = issueFor(s, cmd.issueId);
      i.artifacts.push({
        id: uid(),
        name: mustText(cmd.name, "Artifact name", 110),
        type: cmd.fileKey ? "file" : "text",
        fileKey: cmd.fileKey || null,
        mime: cmd.mime || null,
        body: cmd.fileKey
          ? null
          : mustText(cmd.body, "Artifact content", 50000),
        at: now(),
        author: actor,
        sessionId: user.sessionId,
      });
      i.updatedAt = now();
      event(s, actor, "attached an artifact to " + i.key, i.projectId, i.id);
      return i.id;
    }
    case "workflow.save":
      saveWorkflow(s, cmd, actor);
      return cmd.projectId;
    case "role.save":
      return saveRole(s, cmd, actor);
    case "project.archive":
    case "project.delete":
    case "project.restore":
      return manageProject(s, cmd, actor);
    case "project.create": {
      const name = mustText(cmd.name, "Project name", 55);
      let prefix = clean(cmd.prefix, 6)
        .toUpperCase()
        .replace(/[^A-Z]/g, "");
      if (!prefix) prefix = "PRJ";
      requireValue(
        !s.projects.some((p) => p.prefix === prefix),
        "That issue prefix is already in use.",
      );
      const project = {
        id: uid(),
        name,
        prefix,
        color: oneOf(cmd.color, COLORS, "violet"),
        steps: defaultSteps(),
        nextNumber: 1,
      };
      s.projects.push(project);
      event(s, actor, "created " + name, project.id);
      return project.id;
    }
    case "workspace.rename":
      s.workspace = mustText(cmd.name, "Workspace name", 55);
      event(s, actor, "renamed the workspace");
      return true;
    case "chief.chat":
      return chat(s, cmd, actor);
    case "chief.applySetup":
      return applySetup(s, cmd, actor);
    case "chief.approve":
      return acceptProposals(s, cmd, actor);
    case "job.queue":
      return queueJob(s, cmd, actor);
    case "job.cancel": {
      const j = getItem(s.jobs, cmd.id, "Run");
      requireValue(
        ["queued", "running"].includes(j.status),
        "This run has finished.",
      );
      stopJob(
        j,
        "cancelled",
        "Cancelled by " + actorStamp(s, actor).name + ".",
      );
      event(s, actor, "cancelled a run", j.projectId, j.issueId);
      return true;
    }
    default:
      throw new Problem("Unknown workspace action.");
  }
}
