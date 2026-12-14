import { issueDiscussion } from "./issue-context.js";
import { downloadFile } from "./files.js";
import { recordActivity } from "./activity.js";
import { memoryCommand } from "./memory.js";
import { credentials, activeLease, command } from "./operations.js";
import { readState, publicState, transact } from "./state.js";
import { principal } from "./chief.js";
import { check, byId } from "./domain.js";
import { repoView } from "./git.js";
import { artifactResponse, providerArtifact } from "./evidence.js";
import { bodyOf, jsonResponse } from "./http.js";
import { hasRole } from "../public/permissions.js";
import { releaseRunner } from "../public/rollouts.js";

export function cliCredential(raw) {
  const kind = String(raw).split(".")[0];
  check(["rdp", "rdr"].includes(kind), "Use a Bitbay provider or active task token.", 401);
  return { ...credentials(raw, kind), kind };
}
export function cliAccess(s, cred, runId) {
  if (cred.kind === "rdp") {
    const provider = s.providers.find((p) => p.id === cred.id && p.hash === cred.hash);
    check(provider, "Provider token was revoked or is invalid.", 401);
    check(provider.harness !== releaseRunner, "Release runners cannot use CLI tools.", 403);
    const run = runId && s.runs.find((r) => r.id === runId && r.provider === provider.id && activeLease(r));
    if (runId) check(run, "Choose an active task assigned to this provider.", 409);
    return { provider, run };
  }
  const run = s.runs.find((r) => r.id === cred.id && r.lease === cred.hash && activeLease(r));
  if (run) {
    check(run.harness !== releaseRunner, "Release runners cannot use CLI tools.", 403);
    check(s.providers.some((p) => p.id === run.provider), "Provider was revoked.", 401);
    check(!runId || runId === run.id, "Task token belongs to another task.", 403);
    return { run };
  }
  const chief = s.work?.find((w) => w.kind === "chief" && w.key === cred.id && w.status === "queued" && w.notBefore > Date.now() && w.planner?.lease === cred.hash && w.planner.expires > Date.now());
  check(chief && s.providers.some((p) => p.id === chief.planner.provider), "Task token expired or was cancelled.", 401);
  check(!runId || runId === chief.key, "Task token belongs to another task.", 403);
  return { run: chief, chief };
}
export async function handleCli(request, storage, ctx, cred) {
  const url = new URL(request.url), s = (await readState(storage)).state;
  const access = cliAccess(s, cred, url.searchParams.get("run"));
  const user = access.chief ? await principal(ctx, storage, access.chief, s) : {
    id: "agent:" + (access.provider?.id || access.run.id),
    name: access.provider?.name || access.run.template?.name || access.run.harness,
    role: "operator",
  };
  if (url.pathname === "/api/cli/artifact") {
    if (request.method === "GET") {
      const id = url.searchParams.get("id");
      if (!id?.startsWith("chat-")) return artifactResponse(storage, id);
      const issue = s.issues.find(i => i.id === access.run?.issue);
      const file = id.slice(5);
      check(issue && issueDiscussion(s, issue, access.run).some(m => m.files?.some(f => f.id === file)),
        "Attachment is not shared on this task's issue.", 403);
      return downloadFile(storage, user, file);
    }
    check(request.method === "POST", "Use GET or POST.", 405);
    check(hasRole(user, "operator"), "Your role cannot upload artifacts.", 403);
    check(access.run, "Use a task token or select an active --run for this provider.", 400);
    return jsonResponse(await providerArtifact(storage, cred, request, url, (state) => cliAccess(state, cred, access.run.id || access.run.key).run), 201);
  }
  check(url.pathname === "/api/cli" && request.method === "POST", "CLI endpoint not found.", 404);
  const b = await bodyOf(request), a = b.args || {};
  if (b.command === "activity.record") {
    check(cred.kind === "rdr" && hasRole(user, "operator"), "Use an active task token.", 403);
    check(typeof a.kind === "string" && /^(turn|tool)\.(started|completed|failed)$/.test(a.kind),
      "Choose a turn or tool event.");
    await transact(storage, null, state => {
      const { run } = cliAccess(state, cred);
      recordActivity(run, [{ id: b.requestId, kind: a.kind, tool: a.tool }]);
      return {};
    });
    return jsonResponse({ recorded: true });
  }
  if (["memory.query", "memory.checkout", "memory.contribute"].includes(b.command)) {
    return jsonResponse(await memoryCommand(ctx, storage, s, user, access.run, b.command, a, b.requestId));
  }
  const visible = publicState(s, user);
  let result;
  switch (b.command) {
    case "status": result = { workspace: s.workspace, workspaceId: storage.workspaceId, identity: user.name, task: access.run?.id || access.run?.key, repositories: s.repos.length }; break;
    case "repos.list": result = s.repos.map(({ id, name, description, refs }) => ({ id, name, description, refs })); break;
    case "repos.read": result = await repoView(storage, a.repo, a.branch || "main", a.path || null); break;
    case "repos.create": result = (await command(storage, user, { type: "repo.create", name: a.name, description: a.description, requestId: b.requestId })).result; break;
    case "issues.list": result = s.issues; break;
    case "runs.list": result = [...visible.runs, ...visible.chiefSessions]; break;
    case "runs.inspect": result = byId([...visible.runs, ...visible.chiefSessions], a.id || access.run?.id || access.run?.key, "Task"); break;
    case "artifacts.list": result = [...s.runs, ...(s.work || []).filter((w) => w.kind === "chief")].filter((r) => !a.run || (r.id || r.key) === a.run).flatMap((r) => (r.artifacts || []).map((f) => ({ ...f, run: r.id || r.key }))); break;
    default: check(false, "Unknown CLI command.", 404);
  }
  return jsonResponse(result);
}
