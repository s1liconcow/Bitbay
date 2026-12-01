// Keep the historical labels that were in use when work happened.
export function actorStamp(state, id) {
  const actor =
    state.roles.find((r) => r.id === id) ||
    state.members.find((m) => m.id === id) ||
    state.demoPeople?.find((m) => m.id === id);
  return id ? { id, name: actor?.name || id } : null;
}
export function stageStamp(project, id) {
  const step = project.steps.find((s) => s.id === id);
  return id ? { id, name: step?.name || id } : null;
}
export function startSession(state, job, provider, role) {
  const session = {
    id: crypto.randomUUID(),
    role: actorStamp(state, role.id),
    stage: stageStamp(
      state.projects.find((p) => p.id === job.projectId),
      job.stepId,
    ),
    provider: { id: provider.id, name: provider.label || provider.id },
    harness: job.harness,
    model: role.model,
    thinking: role.thinking,
    startedAt: Date.now(),
    status: "running",
    chunks: [],
    toolPages: [],
    usage: null,
    toolCalls: null,
  };
  (job.sessions ??= []).push(session);
  return session;
}
export function finishSession(job, status, summary, at = Date.now()) {
  const session = job.sessions?.at(-1);
  if (session?.status === "running")
    Object.assign(session, { status, summary, finishedAt: at });
}
export function stopJob(job, status, reason) {
  job.status = status;
  job.finishedAt = Date.now();
  job.summary = reason;
  job.lease = null;
  finishSession(job, status, reason, job.finishedAt);
}
export function issueBrief(issue) {
  const { origin, history, ...rest } = issue;
  return rest;
}
function requestFor(state, reply) {
  if (reply.requestId) return state.chats.find((m) => m.id === reply.requestId);
  // Older versions appended each request and its reply together in one transaction.
  const request = state.chats[state.chats.indexOf(reply) - 1];
  return request?.projectId === reply.projectId && !request.proposals
    ? request
    : null;
}
function creationProposal(state, issue) {
  const reply = state.chats.find(
    (m) =>
      m.projectId === issue.projectId &&
      m.proposals?.some(
        (p) =>
          p.kind === "create" &&
          p.status === "accepted" &&
          p.issueId === issue.id,
      ),
  );
  if (!reply) return null;
  return {
    reply,
    proposal: reply.proposals.find(
      (p) => p.kind === "create" && p.issueId === issue.id,
    ),
  };
}
function originFor(state, issue) {
  const origin = issue.origin;
  const source = origin?.messageId
    ? { reply: state.chats.find((m) => m.id === origin.messageId) }
    : !origin
      ? creationProposal(state, issue)
      : null;
  const reply = source?.reply;
  const proposal =
    source?.proposal ||
    reply?.proposals?.find((p) => p.id === origin?.proposalId);
  const saved = origin || {
    kind: reply ? "chief" : "historical",
    at: issue.createdAt,
  };
  return {
    ...briefingFacts(state, reply, proposal),
    ...saved,
    parentId: issue.parentId,
    hasThread: !!reply,
  };
}
export function briefingFacts(state, reply, proposal) {
  if (!reply) return {};
  const request = requestFor(state, reply);
  return {
    request: request && {
      id: request.id,
      body: request.body,
      at: request.at,
      actor: request.actor || actorStamp(state, request.author),
    },
    briefing: reply && {
      id: reply.id,
      body: reply.body,
      at: reply.at,
      planner: reply.planner,
    },
    proposal: proposal && {
      id: proposal.id,
      title: proposal.title,
      description: proposal.description,
      stepId: proposal.stepId,
      stage: stageStamp(
        state.projects.find((p) => p.id === reply.projectId),
        proposal.stepId,
      ),
      approvedBy: proposal.approvedBy,
      approvedAt: proposal.approvedAt,
    },
  };
}
// Give the next agent the originating request even after the issue has been reworded.
export function intentContext(state, issue) {
  const seen = new Set();
  const lineage = [];
  for (let current = issue; current && !seen.has(current.id); ) {
    seen.add(current.id);
    const source = originFor(state, current);
    lineage.push({
      issueId: current.id,
      key: current.key,
      source: source.kind,
      intent:
        source.request?.body || source.description || source.title || null,
      requestedBy: source.request?.actor?.name || source.actor?.name || null,
      briefingId: source.briefing?.id,
      proposalId: source.proposal?.id,
      sourceJobId: source.sourceJobId,
    });
    current =
      current.parentId && state.issues.find((i) => i.id === current.parentId);
  }
  return lineage;
}
function relevantJobs(state, issue, replies) {
  const ids = new Set(replies.map((m) => m.id));
  const sourceIds = new Set(
    [
      issue.origin?.sourceJobId,
      issue.origin?.planningJobId,
      ...replies.map((m) => m.sourceJobId),
    ].filter(Boolean),
  );
  return state.jobs.filter(
    (job) =>
      job.projectId === issue.projectId &&
      (job.issueId === issue.id ||
        ids.has(job.messageId) ||
        sourceIds.has(job.id)),
  );
}
export function issueSessions(state, issue) {
  const replies = state.chats.filter(
    (m) =>
      m.projectId === issue.projectId &&
      (m.id === issue.origin?.messageId ||
        m.proposals?.some(
          (p) => p.status === "accepted" && p.issueId === issue.id,
        )),
  );
  return relevantJobs(state, issue, replies);
}
function jobView(state, project, job) {
  const issue = state.issues.find((i) => i.id === job.issueId);
  const briefing =
    job.kind === "brief" && state.chats.find((m) => m.id === job.messageId);
  const linkedIssues = new Set(
    briefing?.proposals
      ?.filter((p) => p.status === "accepted")
      .map((p) => p.issueId),
  );
  function activity(id) {
    return [
      ...(issue?.notes || [])
        .filter((n) => n.sessionId === id)
        .map((n) => ({ at: n.at, text: n.body })),
      ...(issue?.artifacts || [])
        .filter((a) => a.sessionId === id)
        .map((a) => ({ at: a.at, text: a.name, artifactId: a.id })),
      ...state.chats
        .filter((m) => m.sourceSessionId === id)
        .map((m) => ({
          at: m.at,
          text: "Chief of Staff consultation",
          messageId: m.id,
        })),
      ...state.issues
        .filter((i) => i.origin?.sourceSessionId === id)
        .map((i) => ({
          at: i.createdAt,
          text: i.key + " · " + i.title,
          issueId: i.id,
        })),
    ].sort((a, b) => a.at - b.at);
  }
  return {
    id: job.id,
    issueId: job.issueId,
    issueKey: issue?.key,
    linkedIssues: linkedIssues.size,
    kind: job.kind === "brief" ? "Planning" : "Issue run",
    at: job.at,
    finishedAt: job.finishedAt,
    status: job.status,
    summary: job.summary || (job.finishedAt && briefing?.body) || null,
    role: job.queuedRole || actorStamp(state, job.roleId),
    stage: job.queuedStage || stageStamp(project, job.stepId),
    queuedBy: job.queuedBy,
    model: job.model,
    harness: job.harness,
    thinking: job.thinking,
    sessions: (job.sessions || []).map(({ chunks, ...session }) => ({
      ...session,
      pages: chunks.length,
      activity: activity(session.id),
    })),
  };
}
export function issueLifecycle(state, issue) {
  const project = state.projects.find((p) => p.id === issue.projectId);
  const history = [...(issue.history || [])];
  const tracked = new Set(history.flatMap((e) => [e.id, e.noteId]));
  // Use surviving evidence for older tasks. Their current step/description can have changed.
  if (!issue.origin) {
    const events = state.events.filter(
      (e) => e.issueId === issue.id && !tracked.has(e.id),
    );
    const created = events.find((e) =>
      e.text.startsWith("created " + issue.key),
    );
    history.push({
      id: created?.id || issue.id,
      at: issue.createdAt,
      label: "Issue created",
      actor: created && actorStamp(state, created.author),
    });
    for (const note of issue.notes.filter(
      (n) =>
        ["handoff", "update"].includes(n.type) &&
        !n.sessionId &&
        !tracked.has(n.id),
    ))
      history.push({
        id: note.id,
        at: note.at,
        label: note.type === "handoff" ? "Handoff" : "Agent update",
        summary: note.body,
        actor: actorStamp(state, note.author),
      });
    for (const event of events.filter((e) =>
      [`completed ${issue.key}`, `reopened ${issue.key}`].includes(e.text),
    ))
      history.push({
        id: event.id,
        at: event.at,
        label: event.text,
        actor: actorStamp(state, event.author),
      });
  }
  return {
    issueId: issue.id,
    origin: originFor(state, issue),
    ancestors: intentContext(state, issue).slice(1),
    history: history.sort((a, b) => a.at - b.at),
    jobs: issueSessions(state, issue)
      .map((job) => jobView(state, project, job))
      .reverse(),
  };
}
