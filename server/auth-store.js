import { createHash, randomBytes } from "node:crypto";
import { Problem } from "./domain.js";
import { jsonResponse } from "./http.js";
import { hasRole } from "../public/permissions.js";

import { originalWorkspace } from "./tenants.js";

const key = "factory/auth-v1.json";
export const minute = 60_000;
export const day = 24 * 60 * minute;
export const randomToken = () => randomBytes(32).toString("base64url");
export const isToken = (token) =>
  typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token);
export const tokenHash = (token) =>
  createHash("sha256").update(token).digest("hex");

export function emailAddress(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (
    email.length > 254 ||
    !/^[^\s@<>,;:"\\]+@(?:[a-z0-9-]+\.)+[a-z0-9-]+$/.test(email)
  )
    throw new Problem("Enter a valid email address.");
  return email;
}

export function memberName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > 70 || /[\u0000-\u001f\u007f]/.test(name))
    throw new Problem("Enter a name of up to 70 characters.");
  return name;
}

export function defaultName(email) {
  return memberName(emailAddress(email).split("@")[0].slice(0, 70));
}

export function memberId(value) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9._-]{1,128}$/.test(value))
    throw new Problem("Choose a valid member ID.");
  return value;
}

function initialState(raw) {
  let owner;
  try {
    if (raw) {
      const { email, name, id } = JSON.parse(raw);
      owner = {
        id: id === undefined ? "user-" + crypto.randomUUID() : memberId(id),
        name: !name || name === "Workspace Owner" ? defaultName(email) : memberName(name),
        email: emailAddress(email),
        handle: randomToken(),
      };
    }
  } catch {
    throw new Problem("The workspace owner configuration is invalid.", 503);
  }
  return {
    revision: 0,
    members: owner ? [owner] : [],
    memberships: owner
      ? [
          {
            accountId: owner.id,
            id: owner.id,
            workspaceId: originalWorkspace,
            role: "owner",
          },
        ]
      : [],
    invites: [],
    passkeys: [],
    sessions: [],
    emailChallenges: [],
    passkeyChallenges: [],
    enrollments: [],
    limits: [],
    events: [],
  };
}

export async function readAuth({ storage }) {
  const stored = await storage.get(key);
  if (!stored) return null;
  const state = await new Response(stored.body).json();
  if (!state.memberships) {
    state.memberships = state.members.map(({ id, role, removed }) => ({
      id,
      accountId: id,
      role,
      removed,
      workspaceId: originalWorkspace,
    }));
    for (const account of state.members) {
      delete account.role;
      delete account.removed;
    }
  }
  for (const account of state.members) {
    if (account.name === "Workspace Owner" && !account.nameEdited &&
        state.memberships.some(seat => seat.accountId === account.id && seat.role === "owner"))
      account.name = defaultName(account.email);
  }
  return { state, etag: stored.etag };
}

// The conditional write commits membership, proofs, credentials and sessions together.
export async function editAuth(context, edit) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const previous = await readAuth(context);
    const state = previous?.state ?? initialState(context.owner);
    const at = Date.now();
    for (const field of [
      "invites",
      "sessions",
      "emailChallenges",
      "passkeyChallenges",
      "enrollments",
      "limits",
    ])
      state[field] = state[field].filter((value) => value.expires > at);
    const result = edit(state, at);
    state.revision++;
    const written = await context.storage.put(key, JSON.stringify(state), {
      ...(previous ? { ifMatch: previous.etag } : { ifNoneMatch: "*" }),
      contentType: "application/json",
    });
    if (written) return result;
  }
  throw new Problem("Workspace access is busy. Try again.", 409);
}

export const cookies = {
  session: "__Host-bitbay-session",
  email: "__Host-bitbay-email",
  passkey: "__Host-bitbay-passkey",
  enroll: "__Host-bitbay-enroll",
};

export function cookieHash({ request }, kind) {
  const parts = (request.headers.get("Cookie") || "").split(/;\s*/);
  for (const name of [cookies[kind], "__Host-relaydeck-" + kind]) {
    const prefix = name + "=";
    const token = parts.find((part) => part.startsWith(prefix))?.slice(prefix.length);
    if (isToken(token)) return tokenHash(token);
  }
  return null;
}

export function authResponse(value, status = 200, set = {}) {
  const headers = new Headers({ "Referrer-Policy": "no-referrer" });
  for (const [kind, cookie] of Object.entries(set)) {
    const { token, age } = cookie ?? { token: "", age: 0 };
    headers.append(
      "Set-Cookie",
      `${cookies[kind]}=${token}; Path=/; Max-Age=${age / 1000}; Secure; HttpOnly; SameSite=Lax`,
    );
    headers.append("Set-Cookie", `__Host-relaydeck-${kind}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`);
  }
  return jsonResponse(value, status, headers);
}

// Archive status lives in the same conditional write as membership and invites.
// Closed workspaces can also receive requests without a browser session.
export async function workspaceClosed(storage, workspaceId) {
  if (workspaceId.startsWith("demo-")) return false;
  return !!(await readAuth({ storage }))?.state.closedWorkspaces?.[workspaceId];
}

export function activeSeat(state, seat) {
  return !seat.removed && !state.closedWorkspaces?.[seat.workspaceId];
}

export function sessionMember(state, context, at = Date.now()) {
  const hash = cookieHash(context, "session");
  if (!hash || !state) return null;
  const session = state.sessions.find(
    (item) =>
      item.hash === hash && item.origin === context.origin && item.expires > at,
  );
  const account =
    session && state.members.find((entry) => entry.id === session.memberId);
  if (!account) return null;
  const seats = state.memberships.filter(
    (seat) => seat.accountId === account.id && activeSeat(state, seat),
  );
  // A signed-in account can create or restore a workspace even with no active seats.
  if (!seats.length && context.workspaceId == null)
    return { account, session, workspaceId: null, member: null };
  const seat =
    context.workspaceId != null
      ? seats.find((entry) => entry.workspaceId === context.workspaceId)
      : seats.find((entry) => entry.workspaceId === session.workspaceId) ||
        seats[0];
  if (!seat)
    throw new Problem("You do not have access to this workspace.", 403);
  return {
    account,
    session,
    workspaceId: seat.workspaceId,
    member: {
      id: seat.id,
      email: account.email,
      name: account.name,
      role: seat.role,
    },
  };
}

export function requireAccount(state, context, at, recent = false) {
  const identity = sessionMember(state, context, at);
  if (!identity) throw new Problem("Sign in to Bitbay.", 401);
  if (recent && identity.session.created <= at - 10 * minute)
    throw new Problem("Sign out and sign in again to manage passkeys.", 403);
  return identity;
}

export function requireMember(
  state,
  context,
  at,
  role = "viewer",
) {
  let identity;
  if (context.actingSeat) {
    const seat = state?.memberships.find(
      (x) =>
        x.workspaceId === context.workspaceId &&
        x.id === context.actingSeat &&
        activeSeat(state, x),
    );
    const account = seat && state.members.find((x) => x.id === seat.accountId);
    if (account)
      identity = {
        workspaceId: seat.workspaceId,
        account,
        member: {
          id: seat.id,
          name: account.name,
          email: account.email,
          role: hasRole(seat, context.actingRole)
            ? context.actingRole
            : seat.role,
        },
      };
  } else identity = sessionMember(state, context, at);
  if (!identity) throw new Problem("Sign in to Bitbay.", 401);
  if (!hasRole(identity.member, role))
    throw new Problem("Your workspace role cannot perform this action.", 403);
  return identity;
}

export async function identify(context) {
  if (!cookieHash(context, "session")) return null;
  const identity = sessionMember((await readAuth(context))?.state, context);
  if (!identity) return null;
  const { id, name, role } = identity.member ?? identity.account;
  return {
    id,
    name,
    role,
    verified: true,
    workspaceId: identity.workspaceId,
    needsTour: !!identity.account.needsTour,
  };
}

export function addSession(
  state,
  context,
  at,
  memberId,
  passkeyId,
  token,
  workspaceId,
) {
  const account = state.members.find((entry) => entry.id === memberId);
  if (workspaceId) account.lastWorkspaceId = workspaceId;
  const previous = cookieHash(context, "session");
  state.sessions = state.sessions.filter((item) => item.hash !== previous);
  state.sessions.push({
    hash: tokenHash(token),
    memberId,
    passkeyId,
    workspaceId: workspaceId ?? account.lastWorkspaceId,
    origin: context.origin,
    created: at,
    expires: at + 7 * day,
  });
}

export function useBudget(state, at, entries) {
  for (const [key, maximum, duration = 60 * minute] of entries) {
    const bucket = state.limits.find((item) => item.key === key);
    if (bucket) {
      if (bucket.count >= maximum)
        throw new Problem("Too many requests. Try again later.", 429);
      bucket.count++;
    } else {
      state.limits.push({ key, count: 1, expires: at + duration });
    }
  }
}

export function joinInvitation(state, invite, account, at) {
  const workspaceId = invite.workspaceId ?? originalWorkspace;
  const seat = state.memberships.find(
    (entry) =>
      entry.workspaceId === workspaceId && entry.accountId === account.id,
  );
  if (seat && !seat.removed)
    throw new Problem("You already belong to this workspace.", 409);
  const membership = {
    id: invite.member.id,
    accountId: account.id,
    workspaceId,
    role: invite.member.role,
  };
  if (seat) Object.assign(seat, membership, { removed: null });
  else state.memberships.push(membership);
  state.invites = state.invites.filter((entry) => entry !== invite);
  state.emailChallenges = state.emailChallenges.filter(
    (entry) => entry.inviteHash !== invite.hash,
  );
  state.enrollments = state.enrollments.filter(
    (entry) => entry.inviteHash !== invite.hash,
  );
  auditAccess(
    state,
    at,
    "Invitation accepted",
    account.email,
    membership.role,
    workspaceId,
  );
  return workspaceId;
}

export function auditAccess(state, at, action, actor, subject, workspaceId) {
  state.events.unshift({ at, action, actor, subject, workspaceId });
  let count = 0;
  state.events = state.events.filter(
    (event) =>
      (event.workspaceId ?? originalWorkspace) !== workspaceId || ++count <= 60,
  );
}
