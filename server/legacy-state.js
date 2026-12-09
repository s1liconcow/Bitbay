import { legacyTemplateId, restoreLegacyTemplates } from "./legacy-templates.js";
import { defaultLanes } from "../public/workflow.js";
import { blankState } from "./seed.js";

export async function readLegacyState(storage) {
  const object = await storage.get("factory/workspace-v1.json");
  if (!object) return null;

  const legacy = await new Response(object.body).json();
  const state = blankState();
  state.workspace = legacy.workspace;
  state.members = legacy.members ?? [];
  state.roles = legacy.roles ?? legacy.profiles ?? [];
  restoreLegacyTemplates(state);

  const names = new Map(
    [...state.members, ...state.roles, ...(legacy.demoPeople ?? [])].map(
      ({ id, name }) => [id, name],
    ),
  );
  const displayName = (id) => names.get(id) ?? id ?? "";
  const projects = new Map(legacy.projects.map((project) => [project.id, project]));
  for (const project of projects.values()) {
    state.channels.push({ id: "project-" + project.id, name: project.name });
  }
  // Carry shared project suggestions onto the new workspace-wide board.
  // Projects with different assignments keep the workspace stage's default.
  const workers = new Set(
    (state.agentTemplates || [])
      .filter((t) => t.kind !== "chief")
      .map((t) => t.id),
  );
  const steps = [...projects.values()].flatMap(
    (project) => project.steps || [],
  );
  if (workers.size && steps.some((step) => Array.isArray(step.agents))) {
    state.lanes = defaultLanes.map((lane) => {
      const matches = steps.filter(
        (step) =>
          (defaultLanes.some((l) => l.id === step.id)
            ? step.id
            : step.glyph) === lane.id && Array.isArray(step.agents),
      );
      const sets = matches.map((step) =>
        [
          ...new Set(
            step.agents.map(legacyTemplateId).filter((id) => workers.has(id)),
          ),
        ].slice(0, 6),
      );
      return sets.length &&
        sets.every(
          (ids) =>
            ids.length === sets[0].length &&
            ids.every((id) => sets[0].includes(id)),
        )
        ? { ...lane, templates: sets[0] }
        : { ...lane };
    });
  }
  const projectChannel = (id) => projects.has(id) ? "project-" + id : "engineering";
  const issueKeys = new Map(legacy.issues.map(({ id, key }) => [id, key]));

  for (const issue of legacy.issues) {
    const step = projects.get(issue.projectId)?.steps?.find(({ id }) => id === issue.stepId);
    const lane = defaultLanes.find(({ id }) => id === issue.stepId)
      ?? defaultLanes.find(({ id }) => id === step?.glyph)
      ?? defaultLanes[0];
    const source = "legacy-issue-" + issue.id;
    const channel = projectChannel(issue.projectId);
    const parent = issueKeys.get(issue.parentId);
    state.issues.push({
      id: issue.key,
      title: issue.title,
      description: issue.description,
      priority: issue.priority,
      label: issue.label,
      assignee: displayName(issue.assignee),
      stage: issue.done ? "Done" : lane.stage,
      lane: lane.id,
      created: issue.createdAt,
      source,
    });
    const number = /^ENG-(\d+)$/.exec(issue.key);
    if (number) state.seq = Math.max(state.seq, Number(number[1]));
    state.messages.push({
      id: source,
      channel,
      author: "Bitbay",
      authorId: "legacy-import",
      body: `${issue.key} · ${issue.title}${parent ? "\nParent issue: " + parent : ""}`,
      at: issue.createdAt,
      parent: null,
    });
    for (const note of issue.notes ?? []) {
      state.messages.push({
        id: "legacy-note-" + note.id,
        channel,
        author: displayName(note.author),
        authorId: note.author,
        body: note.body,
        at: note.at,
        parent: source,
      });
    }
    for (const artifact of issue.artifacts ?? []) {
      state.messages.push({
        id: `legacy-artifact-${issue.id}-${artifact.id}`,
        channel,
        author: displayName(artifact.author),
        authorId: artifact.author,
        body: [artifact.name, artifact.body || artifact.url].filter(Boolean).join("\n\n"),
        at: artifact.at,
        parent: source,
      });
    }
  }

  for (const chat of legacy.chats ?? []) {
    state.messages.push({
      id: "legacy-chat-" + chat.id,
      channel: projectChannel(chat.projectId),
      author: chat.author,
      authorId: chat.actor?.id,
      body: chat.body,
      at: chat.at,
      parent: null,
    });
  }
  state.messages.sort((a, b) => b.at - a.at);
  state.events = (legacy.events ?? []).map((entry) => ({
    id: entry.id,
    at: entry.at,
    type: entry.issueId ? "issue" : "chat",
    actor: displayName(entry.author),
    action: entry.text,
    ref: issueKeys.get(entry.issueId),
  }));
  return state;
}
