import { Problem } from "./domain.js";
import { bodyOf, mutationOrigin } from "./http.js";
import { readState } from "./server.js";
import { hasRole, roles } from "../public/permissions.js";
import {
  auditAccess,
  authResponse,
  day,
  editAuth,
  emailAddress,
  memberId,
  memberName,
  randomToken,
  readAuth,
  requireMember,
  tokenHash,
  useBudget,
} from "./auth-store.js";

const inviteRoles = roles.filter((role) => role !== "owner");
const memberView = ({ id, name, role }) => ({ id, name, role });

function priorMembers(board, state) {
  return board.members.filter(
    ({ id }) =>
      !state.members.some((member) => member.id === id) &&
      !state.invites.some((invite) => invite.member.id === id) &&
      !board.roles.some((role) => role.id === id),
  );
}

async function accessView(context) {
  const state = (await readAuth(context))?.state;
  const at = Date.now();
  const { member } = requireMember(state, context, at);
  const admin = hasRole(member, "admin");
  const members = state.members
    .filter((entry) => !entry.removed)
    .map((entry) =>
      admin ? { ...memberView(entry), email: entry.email } : memberView(entry),
    );
  const value = { role: member.role, memberId: member.id, members };
  if (admin) {
    const { state: board } = await readState(context.storage);
    value.priorMembers = priorMembers(board, state).map(({ id, name }) => ({
      id,
      name,
    }));
    value.invitations = state.invites
      .filter((entry) => entry.expires > at)
      .map(({ id, member, expires }) => ({
        id,
        email: member.email,
        name: member.name,
        role: member.role,
        expires,
      }));
    value.events = state.events;
  }
  return authResponse(value);
}

async function inviteMember(context, body) {
  requireMember((await readAuth(context))?.state, context, Date.now(), "admin");
  const email = emailAddress(body.email);
  const name = memberName(body.name);
  if (!inviteRoles.includes(body.role))
    throw new Problem("Choose a valid invitation role.");
  if (!context.sendMail)
    throw new Problem(
      "Configure workspace email before inviting members.",
      503,
    );
  const priorId = body.memberId ? memberId(body.memberId) : null;
  const board = priorId ? (await readState(context.storage)).state : null;
  const token = randomToken();
  const invite = await editAuth(context, (state, at) => {
    const { member: actor } = requireMember(state, context, at, "admin");
    const existing = state.members.find((entry) => entry.email === email);
    if (existing && !existing.removed)
      throw new Problem(
        "This email already belongs to a workspace member.",
        409,
      );
    const pending = state.invites.find((entry) => entry.member.email === email);
    if (
      priorId &&
      priorId !== pending?.member.id &&
      (existing ||
        !priorMembers(board, state).some((entry) => entry.id === priorId))
    )
      throw new Problem(
        "That previous workspace identity is unavailable.",
        409,
      );
    if (!pending && state.invites.length >= 100)
      throw new Problem(
        "Revoke a pending invitation before creating another.",
        409,
      );
    useBudget(state, at, [["invite:workspace", 30]]);
    const next = {
      id: crypto.randomUUID(),
      origin: context.origin,
      hash: tokenHash(token),
      expires: at + 7 * day,
      member: {
        id:
          existing?.id ??
          priorId ??
          pending?.member.id ??
          "user-" + crypto.randomUUID(),
        handle: existing?.handle ?? randomToken(),
        email,
        name,
        role: body.role,
      },
    };
    if (pending) revokeInvite(state, pending);
    state.invites.push(next);
    auditAccess(state, at, "Invited member", actor.email, email);
    return next;
  });
  const acceptUrl = `${context.origin}/accept-invite#invite=${token}`;
  let delivery = "failed";
  try {
    await context.sendMail({
      to: email,
      subject: "You’re invited to bitbay",
      text: `You’ve been invited to the bitbay workspace. Open ${acceptUrl} and verify this email address to join. This invitation expires in seven days.`,
      html: `<p>You’ve been invited to the bitbay workspace.</p><p><a href="${acceptUrl}">Accept your invitation</a> and verify this email address to join.</p><p>This invitation expires in seven days.</p>`,
    });
    delivery = "queued";
  } catch {}
  return authResponse(
    {
      id: invite.id,
      role: invite.member.role,
      expires: invite.expires,
      acceptUrl,
      delivery,
    },
    201,
  );
}

function revokeInvite(state, invite) {
  state.invites = state.invites.filter((entry) => entry !== invite);
  state.emailChallenges = state.emailChallenges.filter(
    (entry) => entry.inviteHash !== invite.hash,
  );
  state.enrollments = state.enrollments.filter(
    (entry) => entry.inviteHash !== invite.hash,
  );
}

async function changeAccess(context, path, body) {
  const id = memberId(body.id);
  const result = await editAuth(context, (state, at) => {
    const { member: actor } = requireMember(state, context, at, "admin");
    if (path === "/api/workspace/invitations/revoke") {
      const invite = state.invites.find((entry) => entry.id === id);
      if (!invite) throw new Problem("Pending invitation not found.", 404);
      revokeInvite(state, invite);
      auditAccess(
        state,
        at,
        "Revoked invitation",
        actor.email,
        invite.member.email,
      );
      return { revoked: true };
    }
    const target = state.members.find(
      (entry) => entry.id === id && !entry.removed,
    );
    if (!target) throw new Problem("Workspace member not found.", 404);
    const remove = path === "/api/workspace/members/remove";
    if (!remove && !roles.includes(body.role))
      throw new Problem("Choose a valid workspace role.");
    if (
      actor.role !== "owner" &&
      (target.role === "owner" || body.role === "owner")
    )
      throw new Problem("Only owners can change workspace ownership.", 403);
    if (
      target.role === "owner" &&
      (remove || body.role !== "owner") &&
      !state.members.some(
        (entry) => entry.id !== id && entry.role === "owner" && !entry.removed,
      )
    )
      throw new Problem("The workspace must keep at least one owner.", 409);
    if (remove) {
      target.removed = at;
      state.sessions = state.sessions.filter((entry) => entry.memberId !== id);
      state.passkeys = state.passkeys.filter((entry) => entry.memberId !== id);
      state.passkeyChallenges = state.passkeyChallenges.filter(
        (entry) => entry.memberId !== id,
      );
      state.enrollments = state.enrollments.filter(
        (entry) => entry.memberId !== id,
      );
      state.emailChallenges = state.emailChallenges.filter(
        (entry) => entry.email !== target.email,
      );
      auditAccess(state, at, "Removed member", actor.email, target.email);
      return { removed: true, signedOut: id === actor.id };
    }
    target.role = body.role;
    auditAccess(
      state,
      at,
      `Changed role to ${target.role}`,
      actor.email,
      target.email,
    );
    return { role: target.role };
  });
  return authResponse(result, 200, result.signedOut ? { session: null } : {});
}

const accessPaths = new Set([
  "/api/workspace/access",
  "/api/workspace/invitations",
  "/api/workspace/invitations/revoke",
  "/api/workspace/members/role",
  "/api/workspace/members/remove",
]);

export function isAccessPath(path) {
  return accessPaths.has(path);
}

export async function handleAccess(context, path) {
  const { request } = context;
  if (path === "/api/workspace/access" && request.method === "GET")
    return accessView(context);
  if (request.method !== "POST" || path === "/api/workspace/access")
    throw new Problem("Method not allowed.", 405);
  mutationOrigin(request, context.origin);
  const body = await bodyOf(request, 8_192);
  if (path === "/api/workspace/invitations") return inviteMember(context, body);
  return changeAccess(context, path, body);
}
