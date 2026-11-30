import { COLORS, LABELS, PRIORITIES, PROVIDERS, defaultSteps } from "./seed.js";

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
const actorExists = (s, id) =>
  s.profiles.some((p) => p.id === id) || s.members.some((m) => m.id === id);

export function publicState(state) {
  const { receipts, credentials, ...rest } = state;
  return {
    ...rest,
    jobs: rest.jobs.map(({ lease, ...job }) => job),
    connections: credentials.map(({ id, profileId, label, at }) => ({
      id,
      profileId,
      label,
      at,
    })),
  };
}
export function ensureMember(s, user) {
  if (!user || s.profiles.some((p) => p.id === user.id)) return;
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
  s.events.unshift({ id: uid(), at: now(), author, text, projectId, issueId });
  if (s.events.length > 900) s.events.length = 900;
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
}
function issueFor(s, id) {
  return getItem(s.issues, id, "Issue");
}
function projectFor(s, id) {
  return getItem(s.projects, id, "Project");
}
function stepFor(p, id) {
  return getItem(p.steps, id, "Step");
}
function createIssue(s, project, data, actor) {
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
    assignee: actorExists(s, data.assignee)
      ? data.assignee
      : step.agents[0] || null,
    parentId: parent?.id || null,
    done: false,
    createdAt: now(),
    updatedAt: now(),
    notes: [],
    artifacts: [],
  };
  s.issues.unshift(issue);
  if (parent)
    addNote(
      parent,
      actor,
      "Created follow-up " + issue.key + " · " + title,
      "update",
    );
  event(
    s,
    actor,
    "created " + issue.key + (parent ? " as a follow-up to " + parent.key : ""),
    project.id,
    issue.id,
  );
  return issue;
}
function cancelJobs(s, issueId, except) {
  for (const job of s.jobs)
    if (
      job.issueId === issueId &&
      job.id !== except &&
      ["queued", "running"].includes(job.status)
    )
      job.status = "cancelled";
}
function moveIssue(s, issue, stepId, actor, except) {
  const p = projectFor(s, issue.projectId),
    dest = stepFor(p, stepId);
  if (issue.stepId === stepId && !issue.done) return;
  const prev = stepFor(p, issue.stepId);
  cancelJobs(s, issue.id, except);
  issue.stepId = dest.id;
  issue.done = false;
  if (!dest.agents.includes(issue.assignee))
    issue.assignee = dest.agents[0] || null;
  addNote(
    issue,
    actor,
    "Moved from " + prev.name + " to " + dest.name + ".",
    "handoff",
  );
  event(s, actor, "moved " + issue.key + " to " + dest.name, p.id, issue.id);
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
        step.agents.every((id) => s.profiles.some((p) => p.id === id)),
      "Choose a valid profile for each agent slot.",
    );
    requireValue(
      Array.isArray(step.next) && step.next.every((id) => ids.has(id)),
      "Choose a valid destination for every route.",
    );
    return {
      id: step.id,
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
      j.kind !== "brief" &&
      j.projectId === project.id &&
      ["queued", "running"].includes(j.status),
  )) {
    if (
      !steps.find((st) => st.id === job.stepId)?.agents.includes(job.profileId)
    )
      job.status = "cancelled";
  }
  project.steps = steps;
  event(s, actor, "updated the workflow", project.id);
}
function saveProfile(s, cmd, actor) {
  const old = cmd.id ? s.profiles.find((p) => p.id === cmd.id) : null;
  if (old && cmd.base && cmd.base !== JSON.stringify(old))
    throw new Problem(
      "This profile changed. Reopen it to edit the latest settings.",
      409,
    );
  const chief = old?.id === "chief";
  const p = {
    id: old?.id || uid(),
    name: mustText(cmd.name, "Profile name", 50),
    provider: oneOf(
      cmd.provider,
      chief ? ["Built-in", ...PROVIDERS] : PROVIDERS,
      chief ? "Built-in" : "Codex",
    ),
    model: mustText(cmd.model, "Model", 90),
    thinking: oneOf(
      cmd.thinking,
      ["Low", "Medium", "High", "Standard"],
      "Medium",
    ),
    prompt: mustText(cmd.prompt, "System prompt", 10000),
    role: clean(cmd.role, 80) || "Workspace agent",
  };
  if (old) Object.assign(old, p);
  else s.profiles.push(p);
  event(s, actor, "updated the " + p.name + " profile");
  return p.id;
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
function chat(s, cmd, actor) {
  const project = projectFor(s, cmd.projectId),
    message = mustText(cmd.body, "Intent", 4000);
  const parent = cmd.parentId ? issueFor(s, cmd.parentId) : null;
  if (parent)
    requireValue(
      parent.projectId === project.id,
      "Choose an issue in this project.",
    );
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
    lower = message.toLowerCase(),
    response = {
      id: uid(),
      projectId: project.id,
      author: "chief",
      at: now(),
      body: "",
      proposals: [],
      refs: [],
    };
  const planner = getItem(s.profiles, "chief", "Chief of Staff");
  if (planner.provider !== "Built-in") {
    response.body = "Queued for the " + planner.provider + " planning runner.";
    s.jobs.unshift({
      id: uid(),
      kind: "brief",
      messageId: response.id,
      intent: message,
      issueId: parent?.id || null,
      projectId: project.id,
      stepId: null,
      profileId: "chief",
      status: "queued",
      at: now(),
      lease: null,
      expires: 0,
    });
  } else if (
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
  s.chats.push(
    {
      id: uid(),
      projectId: project.id,
      author: actor,
      at: now(),
      body: message,
      refs: parent ? [parent.id] : [],
    },
    response,
  );
  return response.id;
}
function acceptProposals(s, cmd, actor) {
  const msg = getItem(s.chats, cmd.messageId, "Briefing");
  const project = projectFor(s, msg.projectId);
  const selected = msg.proposals.filter(
    (p) => p.status === "draft" && cmd.ids?.includes(p.id),
  );
  requireValue(selected.length, "Choose a pending draft.");
  for (const p of selected) {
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
      event(
        s,
        actor,
        "updated " + issue.key + " from the project briefing",
        project.id,
        issue.id,
      );
    } else if (p.kind === "move") {
      const issue = issueFor(s, p.issueId);
      requireValue(
        issue.stepId === p.sourceStep,
        "The issue has already moved. Ask for a new handoff.",
      );
      moveIssue(s, issue, p.stepId, actor);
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
      ).id;
    }
    p.status = "accepted";
  }
  return selected.map((p) => p.issueId);
}
function queueJob(s, cmd, actor) {
  const issue = issueFor(s, cmd.issueId),
    project = projectFor(s, issue.projectId),
    step = stepFor(project, issue.stepId);
  requireValue(!issue.done, "Reopen this issue before starting work.");
  requireValue(
    step.agents.includes(cmd.profileId),
    "Choose an agent assigned to this step.",
  );
  const profile = getItem(s.profiles, cmd.profileId, "Profile");
  requireValue(
    !s.jobs.some(
      (j) => j.issueId === issue.id && ["queued", "running"].includes(j.status),
    ),
    "This issue already has a pending run.",
  );
  if (profile.id === "chief") {
    chat(
      s,
      {
        projectId: project.id,
        parentId: issue.id,
        body: "Create a follow-up for " + issue.key + ": " + issue.title,
      },
      actor,
    );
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
    profileId: profile.id,
    status: "queued",
    at: now(),
    lease: null,
    expires: 0,
  };
  s.jobs.unshift(job);
  event(
    s,
    actor,
    "queued " + issue.key + " for " + profile.name,
    project.id,
    issue.id,
  );
  return job.id;
}
export function claimJob(s, profileId) {
  for (const j of s.jobs)
    if (j.status === "running" && j.expires <= now()) {
      j.status = "queued";
      j.lease = null;
    }
  const job = s.jobs.find((j) => {
    if (j.status !== "queued" || j.profileId !== profileId) return false;
    if (j.kind === "brief")
      return !s.jobs.some(
        (r) =>
          r.kind === "brief" &&
          r.projectId === j.projectId &&
          r.status === "running",
      );
    const step = stepFor(projectFor(s, j.projectId), j.stepId);
    const capacity = step.agents.filter((id) => id === profileId).length;
    return (
      s.jobs.filter(
        (r) =>
          r.projectId === j.projectId &&
          r.stepId === j.stepId &&
          r.profileId === profileId &&
          r.status === "running",
      ).length < capacity
    );
  });
  if (!job) return null;
  job.status = "running";
  job.lease = uid();
  job.expires = now() + 120000;
  if (job.kind === "brief") {
    const project = projectFor(s, job.projectId);
    return {
      id: job.id,
      kind: "brief",
      lease: job.lease,
      profile: getItem(s.profiles, profileId, "Profile"),
      intent: job.intent,
      issue: job.issueId ? issueFor(s, job.issueId) : null,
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
  event(s, profileId, "started work on " + issue.key, project.id, issue.id);
  return {
    id: job.id,
    lease: job.lease,
    issue,
    profile: getItem(s.profiles, profileId, "Profile"),
    routes: stepFor(project, job.stepId).next.map((id) => stepFor(project, id)),
    coordination: s.chats.filter((m) => m.projectId === project.id).slice(-10),
    siblings: s.issues
      .filter((i) => i.projectId === project.id && !i.done && i.id !== issue.id)
      .map(({ id, key, title, stepId }) => ({ id, key, title, stepId }))
      .slice(0, 50),
  };
}
export function requireRunLease(s, profileId, cmd) {
  const job = getItem(s.jobs, cmd.id, "Run");
  requireValue(
    job.profileId === profileId &&
      job.status === "running" &&
      job.lease === cmd.lease &&
      job.expires > now(),
    "This run no longer holds the issue.",
  );
  return job;
}

export function reportJob(s, profileId, cmd) {
  const job = requireRunLease(s, profileId, cmd);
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
    job.lease = null;
    event(
      s,
      profileId,
      "updated the project briefing",
      project.id,
      job.issueId,
    );
    return true;
  }
  const issue = issueFor(s, job.issueId),
    project = projectFor(s, job.projectId);
  if (cmd.type === "consult")
    return chat(
      s,
      { projectId: project.id, body: cmd.body, parentId: issue.id },
      profileId,
    );
  if (cmd.type === "update") {
    addNote(issue, profileId, cmd.body, "update");
    event(
      s,
      profileId,
      "posted an update on " + issue.key,
      project.id,
      issue.id,
    );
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
      createIssue(s, project, { ...f, parentId: issue.id }, profileId);
    for (const a of (Array.isArray(cmd.artifacts) ? cmd.artifacts : []).slice(
      0,
      8,
    )) {
      issue.artifacts.push({
        id: uid(),
        name: mustText(a.name, "Artifact name", 110),
        type: "text",
        body: mustText(a.body, "Artifact content", 50000),
        author: profileId,
        at: now(),
      });
    }
  }
  addNote(issue, profileId, cmd.summary || "Run finished.", "update");
  job.status = cmd.type === "complete" ? "completed" : "failed";
  job.lease = null;
  job.finishedAt = now();
  if (cmd.nextStep && cmd.type === "complete") {
    moveIssue(s, issue, cmd.nextStep, profileId, job.id);
    const next = stepFor(project, cmd.nextStep);
    if (next.agents.length)
      queueJob(
        s,
        {
          issueId: issue.id,
          profileId: next.agents.includes(issue.assignee)
            ? issue.assignee
            : next.agents[0],
        },
        profileId,
      );
  }
  event(
    s,
    profileId,
    (job.status === "failed"
      ? "reported a failed run on "
      : "completed a run on ") + issue.key,
    project.id,
    issue.id,
  );
  return true;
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
      if (changed("stepId")) moveIssue(s, i, cmd.stepId, actor);
      if (changed("title")) i.title = mustText(cmd.title, "Issue title", 180);
      if (changed("description")) i.description = clean(cmd.description, 16000);
      if (changed("priority"))
        i.priority = oneOf(cmd.priority, PRIORITIES, i.priority);
      if (changed("label")) i.label = oneOf(cmd.label, LABELS, i.label);
      if (changed("assignee"))
        i.assignee = actorExists(s, cmd.assignee) ? cmd.assignee : null;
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
      i.done = !!cmd.done;
      i.updatedAt = now();
      if (i.done) cancelJobs(s, i.id);
      event(
        s,
        actor,
        (i.done ? "completed " : "reopened ") + i.key,
        i.projectId,
        i.id,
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
      });
      i.updatedAt = now();
      event(s, actor, "attached an artifact to " + i.key, i.projectId, i.id);
      return i.id;
    }
    case "workflow.save":
      saveWorkflow(s, cmd, actor);
      return cmd.projectId;
    case "profile.save":
      return saveProfile(s, cmd, actor);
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
      j.status = "cancelled";
      event(s, actor, "cancelled a run", j.projectId, j.issueId);
      return true;
    }
    default:
      throw new Problem("Unknown workspace action.");
  }
}
