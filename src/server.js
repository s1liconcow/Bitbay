import {
  createDemoState,
  createInitialState,
  upgradeWorkspace,
} from "./seed.js";
import { runnerWorkspace, tenantStorage } from "./tenants.js";
import { issueLifecycle, issueSessions } from "./lifecycle.js";
import { refreshRoleDefaults } from "../public/capabilities.js";
import { commandRoles, hasRole } from "../public/permissions.js";
import { bodyOf, jsonResponse, mutationOrigin } from "./http.js";
import {
  applyCommand,
  claimJob,
  providerCapabilities,
  reportJob,
  requireRunLease,
  publicState,
  clean,
  Problem,
} from "./domain.js";

export function publicAssetPath(path) {
  if (path === "/") return "/index.html";
  if (path === "/foundry-runner.mjs") return "/bitbay-runner.mjs";
  return path;
}

const workspaceKey = "factory/workspace-v1.json";

export function signInResponse() {
  return jsonResponse({ error: "Sign in to bitbay." }, 401);
}
export async function readState(storage, create = true) {
  for (let i = 0; i < 5; i++) {
    const obj = await storage.get(workspaceKey);
    if (obj)
      return {
        state: upgradeWorkspace(await new Response(obj.body).json()),
        etag: obj.etag,
      };
    if (!create)
      throw new Problem(
        "This runner token is invalid or has been revoked.",
        401,
      );
    const state = storage.workspaceId
      ? createDemoState()
      : createInitialState();
    const created = await storage.put(workspaceKey, JSON.stringify(state), {
      ifNoneMatch: "*",
      contentType: "application/json",
    });
    if (created) return { state, etag: created.etag };
  }
  throw new Problem("The workspace is busy. Please retry.", 503);
}
async function transact(storage, id, fn) {
  if (typeof id !== "string" || id.length < 8 || id.length > 180)
    throw new Problem("A valid operation identifier is required.");
  for (let i = 0; i < 12; i++) {
    const { state, etag } = await readState(storage);
    const previous = state.receipts.find((r) => r.id === id);
    if (previous) return { state, result: previous.value };
    const result = await fn(state);
    if (result === undefined) return { state, result: null };
    state.version++;
    state.receipts.push({ id, value: result });
    if (state.receipts.length > 350)
      state.receipts.splice(0, state.receipts.length - 350);
    const written = await storage.put(workspaceKey, JSON.stringify(state), {
      ifMatch: etag,
      contentType: "application/json",
    });
    if (written) return { state, result };
  }
  throw new Problem("The board is receiving several edits. Please retry.", 409);
}
function requireRole(user, role) {
  if (!hasRole(user, role))
    throw new Problem("Your workspace role cannot perform this action.", 403);
}
// Committing the removal first makes cleanup safe to retry after a crash or storage outage.
async function drainDeletedObjects(storage, state) {
  if (!state.pendingDeletes?.length) return;
  try {
    await transact(
      storage,
      "cleanup:" + crypto.randomUUID(),
      async (latest) => {
        if (!latest.pendingDeletes?.length) return;
        const keys = latest.pendingDeletes.slice(0, 24);
        await Promise.all(keys.map((key) => storage.delete(key)));
        latest.pendingDeletes.splice(0, keys.length);
        return true;
      },
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "Project file cleanup will retry",
        error: error.name,
      }),
    );
  }
}
function visibleIssue(state, issue) {
  return state.projects.some(
    (project) => project.id === issue.projectId && !project.archivedAt,
  );
}
async function digest(value) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
    (i) => i.toString(16).padStart(2, "0"),
  ).join("");
}
// The workspace holds the ordered page references. Immutable content-addressed
// objects let a lost CAS or a retried request safely reuse an already written page.
async function appendTrace(storage, state, provider, input, token) {
  const job = requireRunLease(state, provider, input);
  const session = job.sessions?.at(-1);
  if (!session || input.sessionId !== session.id)
    throw new Problem("This trace belongs to a different attempt.", 409);
  if (
    !Number.isSafeInteger(input.page) ||
    input.page < 0 ||
    input.page > session.chunks.length
  )
    throw new Problem("Trace pages must arrive in order.", 409);
  if (
    !Array.isArray(input.entries) ||
    !input.entries.length ||
    input.entries.length > 100
  )
    throw new Problem("A trace page requires between one and 100 entries.");
  const hide = (text) => {
    for (const secret of [token, input.lease])
      if (secret) text = text.replaceAll(secret, "[redacted]");
    return text.replace(/\b(Bearer|Basic)\s+[\w.\-+/=]+/gi, "$1 [redacted]");
  };
  const entries = input.entries.map((entry) => {
    if (
      !entry ||
      ![
        "request",
        "message",
        "tool",
        "usage",
        "session",
        "error",
        "handoff",
      ].includes(entry.kind) ||
      typeof entry.text !== "string" ||
      typeof entry.title !== "string" ||
      !Number.isSafeInteger(entry.at) ||
      entry.at < 0 ||
      entry.at > 8640000000000000
    )
      throw new Problem("Invalid trace entry.");
    return {
      kind: entry.kind,
      at: entry.at,
      title: hide(clean(entry.title, 160)),
      text: hide(entry.text),
    };
  });
  const count = (value) => {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new Problem("Invalid session count.");
    return value;
  };
  const usage = {};
  for (const field of [
    "input",
    "output",
    "cached",
    "cacheWrite",
    "thinking",
    "total",
  ])
    if (input.usage?.[field] != null) usage[field] = count(input.usage[field]);
  const toolCalls = input.toolCalls == null ? null : count(input.toolCalls);
  const value = JSON.stringify({ entries });
  const key = "traces/" + session.id + "/" + (await digest(value));
  if (input.page < session.chunks.length) {
    if (session.chunks[input.page] !== key)
      throw new Problem("Trace page already recorded.", 409);
    return true;
  }
  const written = await storage.put(key, value, {
    ifNoneMatch: "*",
    contentType: "application/json",
  });
  if (!written) {
    const existing = await storage.get(key);
    if (!existing)
      throw new Problem("Trace storage is busy. Please retry.", 503);
    await existing.body?.cancel?.();
  }
  session.chunks.push(key);
  if (entries.some((e) => e.kind === "tool"))
    (session.toolPages ??= []).push(input.page);
  if (typeof input.providerSessionId === "string" && !session.providerSessionId)
    session.providerSessionId = hide(clean(input.providerSessionId, 200));
  if (Object.keys(usage).length) session.usage = usage;
  if (toolCalls !== null) session.toolCalls = toolCalls;
  job.expires = Date.now() + 120000;
  provider.lastSeen = Date.now();
  return true;
}
const safeTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "text/plain",
  "text/markdown",
  "application/pdf",
  "application/json",
]);
async function uploadedFile(request) {
  const max = 5 * 1024 * 1024;
  if (Number(request.headers.get("Content-Length") || 0) > max + 20480)
    throw new Problem("Files must be 5 MB or smaller.", 413);
  const form = await request.formData();
  const file = form.get("file");
  if (
    !file ||
    typeof file.arrayBuffer !== "function" ||
    !file.size ||
    file.size > max
  )
    throw new Problem("Choose a file up to 5 MB.");
  const mime =
    file.type ||
    (/\.md$/i.test(file.name)
      ? "text/markdown"
      : /\.txt$/i.test(file.name)
        ? "text/plain"
        : "");
  if (!safeTypes.has(mime))
    throw new Problem("Choose an image, PDF, JSON, Markdown, or text file.");
  const operationId = clean(form.get("operationId"), 100);
  if (!operationId) throw new Problem("An operation identifier is required.");
  return { form, file, mime, operationId };
}

async function attachUpload(storage, upload, scope, resolveTarget) {
  const operationKey = scope + ":" + upload.operationId;
  return transact(storage, operationKey, async (state) => {
    const { issueId, actor } = await resolveTarget(state);
    if (
      !state.issues.some(
        (issue) => issue.id === issueId && visibleIssue(state, issue),
      )
    )
      throw new Problem("Unknown issue.", 404);
    const fileKey = await digest(operationKey + ":" + issueId);
    await storage.put("files/" + fileKey, await upload.file.arrayBuffer(), {
      ifNoneMatch: "*",
      contentType: upload.mime,
      filename: clean(upload.file.name, 110).toWellFormed(),
    });
    return applyCommand(
      state,
      {
        type: "artifact.add",
        issueId,
        name: upload.file.name,
        fileKey,
        mime: upload.mime,
      },
      actor,
    );
  });
}

async function signedRunner(s, token) {
  const hash = await digest(token);
  const entry = s.credentials.find((c) => c.hash === hash);
  if (!entry)
    throw new Problem("This runner token is invalid or has been revoked.", 401);
  return entry;
}
function providerSetupCommand(request, token) {
  if (!token) return null;
  const settings = [
    ["BITBAY_URL", new URL(request.url).origin],
    ["BITBAY_RUNNER_TOKEN", token],
  ];
  // Quote each value as a single shell word, including tokens containing quotes.
  const lines = settings.map(
    ([key, value]) =>
      "export " + key + "='" + value.replaceAll("'", "'\\''") + "'",
  );
  return [...lines, "node bitbay-runner.mjs"].join("\n");
}
function wrapState(result, user) {
  return jsonResponse({
    state: publicState(result.state),
    result: result.result,
    user,
  });
}

export async function workspaceSnapshot({ storage, user }) {
  const { state } = await readState(storage);
  return { state: publicState(state), user };
}

export async function handleApi(request, { storage, user }) {
  const url = new URL(request.url),
    path = url.pathname,
    method = request.method,
    runnerRequest = method === "POST" && path.startsWith("/api/runner/");
  if (!runnerRequest && !user) return signInResponse();
  try {
    const historyPath =
      /^\/api\/issues\/([\w-]+)\/(lifecycle|sessions\/([\w-]+)\/trace)$/.exec(
        path,
      );
    if (historyPath && method === "GET") {
      const { state } = await readState(storage);
      const issue = state.issues.find(
        (i) => i.id === historyPath[1] && visibleIssue(state, i),
      );
      if (!issue) throw new Problem("Unknown issue.", 404);
      if (!historyPath[3])
        return jsonResponse({
          ...issueLifecycle(state, issue),
          version: state.version,
        });
      const session = issueSessions(state, issue)
        .flatMap((j) => j.sessions || [])
        .find((s) => s.id === historyPath[3]);
      const page = Number(url.searchParams.get("page") || 0);
      if (!Number.isSafeInteger(page) || page < 0 || !session?.chunks[page])
        throw new Problem("Trace page could not be found.", 404);
      const chunk = await storage.get(session.chunks[page]);
      if (!chunk)
        throw new Problem("The stored trace page is unavailable.", 503);
      return jsonResponse({
        ...(await new Response(chunk.body).json()),
        page,
        pages: session.chunks.length,
      });
    }
    if (path === "/api/workspace" && method === "GET") {
      const { state } = await readState(storage);
      await drainDeletedObjects(storage, state);
      return jsonResponse({
        version: state.version,
        user,
        state:
          Number(url.searchParams.get("after")) === state.version
            ? null
            : publicState(state),
      });
    }
    if (path.startsWith("/api/artifacts/") && method === "GET") {
      const key = path.slice("/api/artifacts/".length);
      if (!/^[a-zA-Z0-9-]{20,80}$/.test(key))
        throw new Problem("Unknown artifact.", 404);
      const { state } = await readState(storage);
      if (
        !state.issues.some(
          (issue) =>
            visibleIssue(state, issue) &&
            issue.artifacts.some((a) => a.fileKey === key),
        )
      )
        throw new Problem("Unknown artifact.", 404);
      const file = await storage.get("files/" + key);
      if (!file) throw new Problem("The artifact could not be found.", 404);
      const ct = file.contentType || "application/octet-stream";
      const disposition =
        (ct.startsWith("image/") ? "inline" : "attachment") +
        "; filename*=UTF-8''" +
        encodeURIComponent(
          (file.filename || "artifact").toWellFormed(),
        ).replace(/['()*]/g, (char) => "%" + char.charCodeAt(0).toString(16));
      return new Response(file.body, {
        headers: {
          "Content-Type": ct,
          "Content-Disposition": disposition,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox; default-src 'none'",
        },
      });
    }
    if (runnerRequest) {
      const token = request.headers
        .get("Authorization")
        ?.match(/^Bearer\s+(\S+)$/i)?.[1];
      if (!token || token.length < 20)
        throw new Problem("A runner token is required.", 401);
      const workspaceId = runnerWorkspace(token);
      if (!workspaceId) throw new Problem("Invalid runner token.", 401);
      storage = tenantStorage(storage, workspaceId);
      const credential = await signedRunner(
        (await readState(storage, false)).state,
        token,
      );
      if (path === "/api/runner/artifact") {
        const upload = await uploadedFile(request);
        const result = await attachUpload(
          storage,
          upload,
          credential.id,
          async (state) => {
            const provider = await signedRunner(state, token);
            const job = requireRunLease(state, provider, {
              id: upload.form.get("id"),
              lease: upload.form.get("lease"),
            });
            if (!job.issueId || job.kind === "brief")
              throw new Problem("Attach files to an active issue run.");
            return {
              issueId: job.issueId,
              actor: { id: job.roleId, sessionId: job.sessions?.at(-1)?.id },
            };
          },
        );
        return jsonResponse({ result: result.result });
      }
      const input = await bodyOf(request);
      if (!input.operationId)
        throw new Problem("An operation identifier is required.");
      const tx = await transact(
        storage,
        credential.id + ":" + input.operationId,
        async (state) => {
          const provider = await signedRunner(state, token);
          if (path === "/api/runner/claim") {
            const catalog = providerCapabilities(input.capabilities);
            const time = Date.now();
            const publish =
              time - provider.lastSeen >= 30000 ||
              JSON.stringify(catalog) !==
                JSON.stringify(provider.capabilities) ||
              state.jobs.some(
                (j) => j.status === "running" && j.expires <= time,
              );
            provider.capabilities = catalog;
            provider.lastSeen = time;
            const defaultsChanged = refreshRoleDefaults(
              state.roles,
              state.credentials,
            );
            const job = claimJob(state, provider);
            // Idle polling only writes when the catalog or liveness needs publishing.
            return job ?? (publish || defaultsChanged ? null : undefined);
          }
          if (path === "/api/runner/report")
            return reportJob(state, provider, input);
          if (path === "/api/runner/trace")
            return appendTrace(storage, state, provider, input, token);
          throw new Problem("Unknown runner action.", 404);
        },
      );
      return jsonResponse({ result: tx.result });
    }
    if (method !== "POST") throw new Problem("Unknown endpoint.", 404);
    mutationOrigin(request);
    if (path === "/api/actions") {
      const cmd = await bodyOf(request);
      const role = commandRoles.get(cmd.type);
      if (!role) throw new Problem("Unknown workspace action.");
      requireRole(user, role);
      if (!cmd.operationId)
        throw new Problem("An operation identifier is required.");
      if (cmd.type === "artifact.add" && cmd.fileKey)
        throw new Problem("Use the upload endpoint for files.");
      const tx = await transact(
        storage,
        user.id + ":" + cmd.operationId,
        (state) => applyCommand(state, cmd, user),
      );
      if (cmd.type === "project.delete")
        await drainDeletedObjects(storage, tx.state);
      return wrapState(tx, user);
    }
    if (path === "/api/upload") {
      requireRole(user, "operator");
      const upload = await uploadedFile(request);
      const tx = await attachUpload(storage, upload, user.id, () => ({
        issueId: clean(upload.form.get("issueId"), 80),
        actor: user,
      }));
      return wrapState(tx, user);
    }
    if (path === "/api/connections") {
      requireRole(user, "admin");
      const data = await bodyOf(request);
      if (!data.operationId)
        throw new Problem("An operation identifier is required.");
      if (data.action === "revoke") {
        const tx = await transact(
          storage,
          user.id + ":" + data.operationId,
          (state) => {
            state.credentials = state.credentials.filter(
              (c) => c.id !== data.id,
            );
            refreshRoleDefaults(state.roles, state.credentials);
            return true;
          },
        );
        return wrapState(tx, user);
      }
      const token =
        (storage.workspaceId ? "bb." + storage.workspaceId + "." : "fdy_") +
        crypto.randomUUID().replaceAll("-", "") +
        crypto.randomUUID().replaceAll("-", "");
      const hash = await digest(token),
        id = crypto.randomUUID();
      const tx = await transact(
        storage,
        user.id + ":" + data.operationId,
        (state) => {
          if ((data.kind ?? "local") !== "local" || data.profileId)
            throw new Problem(
              "Connect a local provider from the updated roster.",
            );
          state.credentials.push({
            id,
            kind: "local",
            capabilities: [],
            lastSeen: 0,
            hash,
            label: clean(data.label, 70) || "Local provider",
            at: Date.now(),
          });
          return id;
        },
      );
      const issuedToken = tx.result === id ? token : null;
      return jsonResponse({
        state: publicState(tx.state),
        token: issuedToken,
        setupCommand: providerSetupCommand(request, issuedToken),
        id: tx.result,
      });
    }
    throw new Problem("Unknown endpoint.", 404);
  } catch (error) {
    if (!(error instanceof Problem)) console.error("bitbay API:", error.name);
    return jsonResponse(
      {
        error:
          error instanceof Problem
            ? error.message
            : "The workspace could not complete this request. Try again.",
      },
      error instanceof Problem ? error.status : 500,
    );
  }
}
