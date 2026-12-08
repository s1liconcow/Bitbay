import { Problem } from "./domain.js";
import { bodyOf, mutationOrigin } from "./http.js";
import { brandIdentity } from "../public/branding.js";
import { readState } from "./state.js";
import { originalWorkspace, tenantStorage } from "./tenants.js";
import { hasRole, roles } from "../public/permissions.js";
import {
  auditAccess,
  authResponse,
  day,
  editAuth,
  emailAddress,
  isToken,
  joinInvitation,
  memberId,
  memberName,
  randomToken,
  readAuth,
  requireMember,
  tokenHash,
  useBudget,
} from "./auth-store.js";

const inviteRoles = roles.filter((role) => role !== "owner");
const inWorkspace = (entry, id) =>
  (entry.workspaceId ?? originalWorkspace) === id;
const seatsFor = (state, id) =>
  state.memberships.filter((seat) => inWorkspace(seat, id));
const invitesFor = (state, id) =>
  state.invites.filter((invite) => inWorkspace(invite, id));

function priorMembers(board, state, workspaceId) {
  if (workspaceId !== originalWorkspace) return [];
  const used = new Set([
    ...seatsFor(state, workspaceId).map((seat) => seat.id),
    ...invitesFor(state, workspaceId).map((invite) => invite.member.id),
    ...board.roles.map((role) => role.id),
  ]);
  return board.members
    .filter(({ id }) => !used.has(id))
    .map(({ id, name }) => ({ id, name }));
}

async function accessView(context) {
  const state = (await readAuth(context))?.state;
  const at = Date.now();
  const { member, workspaceId } = requireMember(state, context, at);
  const admin = hasRole(member, "admin");
  const members = seatsFor(state, workspaceId)
    .filter((seat) => !seat.removed)
    .map((seat) => {
      const account = state.members.find(
        (entry) => entry.id === seat.accountId,
      );
      return {
        id: seat.id,
        name: account.name,
        role: seat.role,
        ...(admin && { email: account.email }),
      };
    });
  const { state: board } = await readState(
    tenantStorage(context.storage, workspaceId),
  );
  const value = {
    workspaceId,
    workspace: board.workspace,
    role: member.role,
    memberId: member.id,
    members,
  };
  if (admin) {
    value.priorMembers = priorMembers(board, state, workspaceId);
    value.invitations = invitesFor(state, workspaceId)
      .filter((entry) => entry.expires > at)
      .map(({ id, member, expires }) => ({
        id,
        email: member.email,
        name: member.name,
        role: member.role,
        expires,
      }));
    value.events = state.events.filter((entry) =>
      inWorkspace(entry, workspaceId),
    );
  }
  return authResponse(value);
}

async function inviteMember(context, body) {
  const { workspaceId } = requireMember(
    (await readAuth(context))?.state,
    context,
    Date.now(),
    "admin",
  );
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
  const { state: board } = await readState(
    tenantStorage(context.storage, workspaceId),
  );
  if (!board.workspace)
    throw new Problem("Name your workspace before inviting teammates.");
  const token = randomToken();
  const invite = await editAuth(context, (state, at) => {
    const { member: actor } = requireMember(
      state,
      { ...context, workspaceId },
      at,
      "admin",
    );
    const account = state.members.find((entry) => entry.email === email);
    const existing = seatsFor(state, workspaceId).find(
      (seat) => seat.accountId === account?.id,
    );
    if (existing && !existing.removed)
      throw new Problem(
        "This email already belongs to a workspace member.",
        409,
      );
    const pendingInvites = invitesFor(state, workspaceId);
    const pending = pendingInvites.find(
      (entry) => entry.member.email === email,
    );
    if (
      priorId &&
      priorId !== pending?.member.id &&
      (existing ||
        !priorMembers(board, state, workspaceId).some(
          (entry) => entry.id === priorId,
        ))
    )
      throw new Problem(
        "That previous workspace identity is unavailable.",
        409,
      );
    if (!pending && pendingInvites.length >= 100)
      throw new Problem(
        "Revoke a pending invitation before creating another.",
        409,
      );
    useBudget(state, at, [["invite:" + workspaceId, 30]]);
    const accountId =
      account?.id ?? pending?.accountId ?? "user-" + crypto.randomUUID();
    const next = {
      id: crypto.randomUUID(),
      workspaceId,
      accountId,
      origin: context.origin,
      hash: tokenHash(token),
      expires: at + 7 * day,
      member: {
        id: existing?.id ?? priorId ?? pending?.member.id ?? accountId,
        handle: account?.handle ?? randomToken(),
        email,
        name,
        role: body.role,
      },
    };
    if (pending) revokeInvite(state, pending);
    state.invites.push(next);
    auditAccess(state, at, "Invited member", actor.email, email, workspaceId);
    return next;
  });
  const brand = brandIdentity(board.branding).name;
  const acceptUrl = `${context.origin}/accept-invite#invite=${token}`;
  let delivery = "failed";
  try {
    await context.sendMail({
      to: email,
      subject: "Invitation to " + board.workspace,
      text: `You’ve been invited to ${board.workspace} on ${brand}. Open ${acceptUrl} and verify this email address to join. This invitation expires in seven days.`,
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
    const { member: actor, workspaceId } = requireMember(
      state,
      context,
      at,
      "admin",
    );
    if (path === "/api/workspace/invitations/revoke") {
      const invite = invitesFor(state, workspaceId).find(
        (entry) => entry.id === id,
      );
      if (!invite) throw new Problem("Pending invitation not found.", 404);
      revokeInvite(state, invite);
      auditAccess(
        state,
        at,
        "Revoked invitation",
        actor.email,
        invite.member.email,
        workspaceId,
      );
      return { revoked: true };
    }
    const seats = seatsFor(state, workspaceId);
    const target = seats.find((entry) => entry.id === id && !entry.removed);
    if (!target) throw new Problem("Workspace member not found.", 404);
    const account = state.members.find(
      (entry) => entry.id === target.accountId,
    );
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
      !seats.some(
        (seat) => seat.id !== id && seat.role === "owner" && !seat.removed,
      )
    )
      throw new Problem("The workspace must keep at least one owner.", 409);
    if (remove) {
      target.removed = at;
      const last = !state.memberships.some(
        (seat) => seat.accountId === account.id && !seat.removed,
      );
      if (last) {
        for (const field of [
          "sessions",
          "passkeys",
          "passkeyChallenges",
          "enrollments",
        ])
          state[field] = state[field].filter(
            (entry) => entry.memberId !== account.id,
          );
        state.emailChallenges = state.emailChallenges.filter(
          (entry) => entry.email !== account.email,
        );
      }
      auditAccess(
        state,
        at,
        "Removed member",
        actor.email,
        account.email,
        workspaceId,
      );
      return { removed: true, signedOut: last && id === actor.id };
    }
    target.role = body.role;
    auditAccess(
      state,
      at,
      `Changed role to ${target.role}`,
      actor.email,
      account.email,
      workspaceId,
    );
    return { role: target.role };
  });
  return authResponse(result, 200, result.signedOut ? { session: null } : {});
}

const accessPaths = new Set([
  "/api/workspaces",
  "/api/workspaces/select",
  "/api/workspace/tour",
  "/api/workspace/access",
  "/api/workspace/invitations",
  "/api/workspace/invitations/accept",
  "/api/workspace/invitations/revoke",
  "/api/workspace/members/role",
  "/api/workspace/members/remove",
]);

export function isAccessPath(path) {
  return accessPaths.has(path);
}

export async function handleAccess(context, path) {
  const { request } = context;
  if (request.method === "GET" && path === "/api/workspace/access")
    return accessView(context);
  if (request.method === "GET" && path === "/api/workspaces") {
    const state = (await readAuth(context))?.state;
    const { account } = requireMember(state, context, Date.now());
    const seats = state.memberships.filter(
      (seat) => seat.accountId === account.id && !seat.removed,
    );
    const workspaces = await Promise.all(
      seats.map(async ({ workspaceId, role }) => {
        const { state: board } = await readState(
          tenantStorage(context.storage, workspaceId),
        );
        return { id: workspaceId, name: board.workspace, role };
      }),
    );
    return authResponse({ workspaces });
  }
  if (request.method !== "POST" || path === "/api/workspace/access")
    throw new Problem("Method not allowed.", 405);
  mutationOrigin(request, context.origin);
  const body = await bodyOf(request, 8192);
  if (path === "/api/workspaces" || path === "/api/workspaces/select") {
    const result = await editAuth(context, (state, at) => {
      const { account, session } = requireMember(state, context, at);
      let seat;
      if (path === "/api/workspaces/select") {
        seat = state.memberships.find(
          (entry) =>
            entry.workspaceId === body.id &&
            entry.accountId === account.id &&
            !entry.removed,
        );
        if (!seat)
          throw new Problem("You do not have access to this workspace.", 403);
      } else {
        if (
          typeof body.operationId !== "string" ||
          !/^[a-zA-Z0-9-]{8,80}$/.test(body.operationId)
        )
          throw new Problem("A valid operation identifier is required.");
        seat = state.memberships.find(
          (entry) =>
            entry.accountId === account.id &&
            entry.creationId === body.operationId,
        );
        if (!seat) {
          seat = {
            workspaceId: crypto.randomUUID(),
            accountId: account.id,
            id: account.id,
            role: "owner",
            creationId: body.operationId,
          };
          state.memberships.push(seat);
        }
        if (seat.removed)
          throw new Problem("You do not have access to this workspace.", 403);
      }
      account.lastWorkspaceId = session.workspaceId = seat.workspaceId;
      return { workspaceId: seat.workspaceId };
    });
    return authResponse(result);
  }
  if (path === "/api/workspace/invitations") return inviteMember(context, body);
  if (
    path === "/api/workspace/invitations/accept" ||
    path === "/api/workspace/tour"
  ) {
    const result = await editAuth(context, (state, at) => {
      const { account, session } = requireMember(state, context, at);
      if (path === "/api/workspace/tour") {
        account.needsTour = false;
        return { completed: true };
      }
      const hash = isToken(body.invite) && tokenHash(body.invite);
      const invite = state.invites.find(
        (entry) =>
          entry.hash === hash &&
          entry.origin === context.origin &&
          entry.member.email === account.email,
      );
      if (!invite)
        throw new Problem(
          "This invitation is unavailable for this account.",
          403,
        );
      account.lastWorkspaceId = session.workspaceId = joinInvitation(
        state,
        invite,
        account,
        at,
      );
      return { workspaceId: session.workspaceId };
    });
    return authResponse(result);
  }
  return changeAccess(context, path, body);
}
