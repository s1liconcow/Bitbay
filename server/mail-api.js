import { hasRole } from "../public/permissions.js";
import { workspaceClosed } from "./auth-store.js";
import { Problem, check, choice, field } from "./domain.js";
import { bodyOf, jsonResponse, mutationOrigin } from "./http.js";
import { activeMailbox, mailboxFor, mailRoutes, receiveMessage, sendMessage } from "./mail.js";
import { readState } from "./state.js";
import { appStorage, tenantStorage } from "./tenants.js";

export async function incomingEmail(message, env) {
  // Use the routed SMTP recipient only. To/Cc and reply headers are untrusted.
  const workspaceId = mailRoutes(env).get(message.to.toLowerCase());
  const mailbox = workspaceId && mailboxFor(env, workspaceId);
  const root = appStorage(env);
  if (!mailbox || await workspaceClosed(root, workspaceId))
    return message.setReject("Mailbox unavailable.");
  const storage = tenantStorage(root, workspaceId);
  const { state } = await readState(storage);
  if (!activeMailbox(state, mailbox)) return message.setReject("Mailbox unavailable.");
  try {
    await receiveMessage(mailbox, message);
  } catch (error) {
    if (!(error instanceof Problem) || error.status >= 500) throw error;
    message.setReject(error.message);
  }
}

export async function handleMail(ctx, env, { storage, user }) {
  check(!storage.demo && hasRole(user, "admin"), "Workspace admin access is required.", 403);
  const request = ctx.request;
  check(["GET", "POST"].includes(request.method), "Use GET or POST.", 405);
  if (request.method === "POST") mutationOrigin(request, ctx.origin);
  const mailbox = mailboxFor(env, storage.workspaceId);
  const connection = mailbox && activeMailbox((await readState(storage)).state, mailbox);
  if (request.method === "GET") {
    if (!mailbox) return jsonResponse({ connected: false });
    const info = { address: mailbox.address, sender: mailbox.sender, connected: !!connection };
    if (!connection) return jsonResponse(info);
    const query = new URL(request.url).searchParams;
    const folder = choice(query.get("folder") || "inbox", ["inbox", "sent"], "folder");
    const before = Number(query.get("before") || 0);
    check(Number.isSafeInteger(before) && before >= 0, "Invalid page.");
    const page = await mailbox.mail({ op: "list", folder, before });
    return jsonResponse({ ...info, ...page });
  }
  const payload = await bodyOf(request, 150000);
  check(connection && connection.id === payload.connection, "Reconnect your mailbox.", 409);
  if (payload.action === "open") {
    const id = field(payload.id, "a message identifier", 64);
    const message = await mailbox.mail({ op: "open", id });
    check(message, "Email not found.", 404);
    return jsonResponse(message);
  }
  check(payload.action === "send", "Unknown email action.");
  return jsonResponse(await sendMessage(mailbox, user, payload));
}
