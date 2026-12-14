import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { Problem } from "./domain.js";
import { bodyOf, mutationOrigin } from "./http.js";
import { brandIdentity } from "../public/branding.js";
import { readState } from "./state.js";
import { tenantStorage, validTenant } from "./tenants.js";
import {
  addSession,
  joinInvitation,
  memberName,
  defaultName,
  authResponse,
  cookieHash,
  day,
  editAuth,
  emailAddress,
  isToken,
  minute,
  randomToken,
  readAuth,
  requireAccount,
  tokenHash,
  useBudget,
} from "./auth-store.js";

const algorithms = [-7, -257];
const passkeyLimit = 10;
const invalidCode = () =>
  new Problem("That code is invalid or expired. Request a new code.", 401);
const invalidPasskey = () =>
  new Problem("Passkey verification failed. Try again.", 401);

function eligibleMember(state, email, inviteHash, origin, signup) {
  const account = state.members.find((entry) => entry.email === email);
  if (inviteHash) {
    const invite = state.invites.find(
      (entry) =>
        entry.hash === inviteHash &&
        entry.origin === origin &&
        entry.member.email === email,
    );
    return (
      invite &&
      (account || {
        ...invite.member,
        id: invite.accountId ?? invite.member.id,
      })
    );
  }
  if (
    account &&
    (signup ||
      state.passkeys.some((key) => key.memberId === account.id) ||
      state.memberships.some(
        (seat) => seat.accountId === account.id && !seat.removed,
      ))
  )
    return account;
  return signup;
}

function codeDigest(secret, hash, code) {
  return createHmac("sha256", secret).update(`${hash}:${code}`).digest("hex");
}

async function startEmail(context, body) {
  const email = emailAddress(body.email);
  if (body.invite !== undefined && !isToken(body.invite))
    throw new Problem("This invitation link is incomplete.");
  if (
    !context.sendMail ||
    typeof context.emailSecret !== "string" ||
    Buffer.byteLength(context.emailSecret) < 32
  )
    throw new Problem(
      "Workspace email is unavailable. Contact the workspace owner.",
      503,
    );
  const inviteHash = body.invite ? tokenHash(body.invite) : null;
  const signup =
    !inviteHash && body.signup === true
      ? {
          id: "user-" + crypto.randomUUID(),
          handle: randomToken(),
          email,
          name: body.name == null || body.name === "" ? defaultName(email) : memberName(body.name),
        }
      : null;
  const token = randomToken();
  const hash = tokenHash(token);
  const code = String(randomInt(100_000_000)).padStart(8, "0");
  const previous = cookieHash(context, "email");
  const deliver = await editAuth(context, (state, at) => {
    const address = tokenHash(email);
    useBudget(state, at, [
      ["email:global", 500],
      ["email:ip:" + context.ip, 20],
      ["email:recipient:" + address, 5],
      ["email:cooldown:" + address, 1, minute],
    ]);
    state.emailChallenges = state.emailChallenges.filter(
      (entry) => entry.hash !== previous,
    );
    if (!eligibleMember(state, email, inviteHash, context.origin, signup))
      return false;
    state.emailChallenges.push({
      hash,
      email,
      inviteHash,
      signup,
      origin: context.origin,
      digest: codeDigest(context.emailSecret, hash, code),
      attempts: 5,
      expires: at + 10 * minute,
    });
    return true;
  });
  if (deliver) {
    try {
      await context.sendMail({
        to: email,
        subject: "Your Bitbay verification code",
        text: `Your Bitbay code is ${code}. It expires in 10 minutes. If you did not request it, you can ignore this email.`,
        html: `<p>Your Bitbay code is <strong>${code}</strong>.</p><p>It expires in 10 minutes. If you did not request it, you can ignore this email.</p>`,
      });
    } catch {
      await editAuth(context, (state) => {
        state.emailChallenges = state.emailChallenges.filter(
          (entry) => entry.hash !== hash,
        );
      });
      throw new Problem(
        "The verification code could not be sent. Try again later.",
        503,
      );
    }
  }
  return authResponse({ sent: true }, 200, {
    email: { token, age: 10 * minute },
  });
}

async function verifyEmail(context, body) {
  const hash = cookieHash(context, "email");
  if (
    !hash ||
    typeof body.code !== "string" ||
    !/^\d{8}$/.test(body.code) ||
    !context.emailSecret
  )
    throw invalidCode();
  const token = randomToken();
  const previous = cookieHash(context, "enroll");
  const verified = await editAuth(context, (state, at) => {
    useBudget(state, at, [["email:verify:" + context.ip, 60]]);
    const challenge = state.emailChallenges.find(
      (entry) => entry.hash === hash && entry.origin === context.origin,
    );
    if (!challenge) return null;
    const member = eligibleMember(
      state,
      challenge.email,
      challenge.inviteHash,
      context.origin,
      challenge.signup,
    );
    const digest = codeDigest(context.emailSecret, hash, body.code);
    const valid =
      member &&
      timingSafeEqual(
        Buffer.from(digest, "hex"),
        Buffer.from(challenge.digest, "hex"),
      );
    if (valid || --challenge.attempts <= 0)
      state.emailChallenges = state.emailChallenges.filter(
        (entry) => entry !== challenge,
      );
    if (!valid) return null;
    state.enrollments = state.enrollments.filter(
      (entry) => entry.hash !== previous,
    );
    state.enrollments.push({
      hash: tokenHash(token),
      email: challenge.email,
      inviteHash: challenge.inviteHash,
      signup: challenge.signup,
      origin: context.origin,
      memberId: member.id,
      expires: at + 10 * minute,
    });
    return {
      replace:
        state.passkeys.filter((entry) => entry.memberId === member.id).length >=
        passkeyLimit,
    };
  });
  if (!verified) throw invalidCode();
  return authResponse(verified, 200, {
    email: null,
    enroll: { token, age: 10 * minute },
  });
}

function enrollmentSource(state, context, at, purpose) {
  if (purpose === "add") {
    const { account, session } = requireAccount(state, context, at, true);
    return { member: account, proof: session.hash, inviteHash: null };
  }
  const hash = cookieHash(context, "enroll");
  const enrolled = state.enrollments.find(
    (item) =>
      item.hash === hash && item.origin === context.origin && item.expires > at,
  );
  const member =
    enrolled &&
    eligibleMember(
      state,
      enrolled.email,
      enrolled.inviteHash,
      context.origin,
      enrolled.signup,
    );
  if (!member || member.id !== enrolled.memberId)
    throw new Problem("Verify your email again to create a passkey.", 401);
  return { member, proof: enrolled.hash, inviteHash: enrolled.inviteHash };
}

async function startPasskey(context, body, purpose) {
  const token = randomToken();
  const challenge = randomToken();
  const previous = cookieHash(context, "passkey");
  const source = await editAuth(context, (state, at) => {
    useBudget(state, at, [
      ["passkey:global", 10_000],
      ["passkey:ip:" + context.ip, 120],
    ]);
    state.passkeyChallenges = state.passkeyChallenges.filter(
      (entry) => entry.hash !== previous,
    );
    const pending = {
      hash: tokenHash(token),
      challenge,
      purpose,
      origin: context.origin,
      expires: at + 5 * minute,
    };
    state.passkeyChallenges.push(pending);
    if (purpose === "login") return null;
    const source = enrollmentSource(state, context, at, purpose);
    const keys = state.passkeys.filter(
      (entry) => entry.memberId === source.member.id,
    );
    const replace = purpose === "enroll" && body.replace === true;
    if (keys.length >= passkeyLimit && !replace)
      throw new Problem(
        "This account already has 10 passkeys. Remove one before adding another.",
        409,
      );
    useBudget(state, at, [
      ["passkey:enroll:" + tokenHash(source.member.id), 20],
    ]);
    Object.assign(pending, {
      memberId: source.member.id,
      proof: source.proof,
      replace,
    });
    return { ...source, keys };
  });
  const rpID = new URL(context.origin).hostname;
  const common = {
    rpID,
    challenge: Buffer.from(challenge, "base64url"),
    timeout: 60_000,
  };
  const options = source
    ? await generateRegistrationOptions({
        ...common,
        rpName: "Bitbay",
        userName: source.member.email,
        userDisplayName: source.member.name,
        userID: Buffer.from(source.member.handle, "base64url"),
        excludeCredentials: source.keys.map(({ id }) => ({ id })),
        attestationType: "none",
        authenticatorSelection: {
          residentKey: "required",
          userVerification: "required",
        },
        supportedAlgorithmIDs: algorithms,
      })
    : await generateAuthenticationOptions({
        ...common,
        userVerification: "required",
      });
  return authResponse(options, 200, { passkey: { token, age: 5 * minute } });
}

async function takeChallenge(context, purpose) {
  const hash = cookieHash(context, "passkey");
  if (!hash) throw invalidPasskey();
  return editAuth(context, (state, at) => {
    const challenge = state.passkeyChallenges.find(
      (entry) =>
        entry.hash === hash &&
        entry.purpose === purpose &&
        entry.origin === context.origin,
    );
    if (!challenge) throw invalidPasskey();
    if (purpose !== "login") {
      const source = enrollmentSource(state, context, at, purpose);
      if (
        source.proof !== challenge.proof ||
        source.member.id !== challenge.memberId
      )
        throw invalidPasskey();
    }
    useBudget(state, at, [
      ["passkey:global", 10_000],
      ["passkey:ip:" + context.ip, 120],
    ]);
    state.passkeyChallenges = state.passkeyChallenges.filter(
      (entry) => entry !== challenge,
    );
    return challenge;
  });
}

function expectedProof(context, challenge, body) {
  if (
    typeof body.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,1400}$/.test(body.id) ||
    body.id !== body.rawId ||
    body.type !== "public-key"
  )
    throw invalidPasskey();
  try {
    const data = JSON.parse(
      Buffer.from(body.response.clientDataJSON, "base64url").toString("utf8"),
    );
    if (data.crossOrigin === true || data.topOrigin !== undefined)
      throw invalidPasskey();
  } catch {
    throw invalidPasskey();
  }
  return {
    response: body,
    expectedOrigin: context.origin,
    expectedChallenge: challenge.challenge,
    expectedRPID: new URL(context.origin).hostname,
    requireUserVerification: true,
  };
}

async function signInPasskey(context, body) {
  const challenge = await takeChallenge(context, "login");
  const proof = expectedProof(context, challenge, body);
  const { state } = await readAuth(context);
  const key = state.passkeys.find((entry) => entry.id === body.id);
  const member =
    key && state.members.find((entry) => entry.id === key.memberId);
  if (!member || member.handle !== body.response.userHandle)
    throw invalidPasskey();
  let result;
  try {
    result = await verifyAuthenticationResponse({
      ...proof,
      credential: {
        id: key.id,
        publicKey: Buffer.from(key.publicKey, "base64url"),
        counter: key.counter,
      },
    });
  } catch {
    throw invalidPasskey();
  }
  if (!result.verified) throw invalidPasskey();
  const token = randomToken();
  await editAuth(context, (state, at) => {
    const current = state.passkeys.find((entry) => entry.id === key.id);
    if (
      !current ||
      current.counter !== key.counter ||
      current.memberId !== member.id ||
      current.publicKey !== key.publicKey
    )
      throw invalidPasskey();
    // Workspace deletion keeps the account and its passkeys. Removing the
    // last membership explicitly still revokes credentials in changeAccess.
    current.counter = result.authenticationInfo.newCounter;
    current.lastUsed = at;
    addSession(state, context, at, member.id, key.id, token);
    clearProofs(state, context);
  });
  return authResponse({ signedIn: true }, 200, {
    session: { token, age: 7 * day },
    passkey: null,
    email: null,
    enroll: null,
  });
}

function dropPasskey(state, id) {
  state.passkeys = state.passkeys.filter((entry) => entry.id !== id);
  state.sessions = state.sessions.filter((entry) => entry.passkeyId !== id);
}

async function registerPasskey(context, body, purpose) {
  const challenge = await takeChallenge(context, purpose);
  const proof = expectedProof(context, challenge, body);
  if (body.clientExtensionResults?.credProps?.rk === false)
    throw invalidPasskey();
  let result;
  try {
    result = await verifyRegistrationResponse({
      ...proof,
      requireUserPresence: true,
      supportedAlgorithmIDs: algorithms,
    });
  } catch {
    throw invalidPasskey();
  }
  if (!result.verified) throw invalidPasskey();
  const credential = result.registrationInfo.credential;
  const token = randomToken();
  await editAuth(context, (state, at) => {
    const source = enrollmentSource(state, context, at, purpose);
    if (
      source.proof !== challenge.proof ||
      source.member.id !== challenge.memberId
    )
      throw invalidPasskey();
    if (state.passkeys.some((entry) => entry.id === credential.id))
      throw new Problem("This passkey is already registered.", 409);
    const keys = state.passkeys.filter(
      (entry) => entry.memberId === source.member.id,
    );
    if (keys.length >= passkeyLimit) {
      if (!challenge.replace)
        throw new Problem("This account already has 10 passkeys.", 409);
      const oldest = keys.sort((a, b) => a.created - b.created)[0];
      dropPasskey(state, oldest.id);
    }
    let account = state.members.find((entry) => entry.id === source.member.id);
    if (account && account.email !== source.member.email)
      throw invalidPasskey();
    if (!account) {
      const { id, handle, email, name } = source.member;
      account = { id, handle, email, name, needsTour: true };
      state.members.push(account);
    }
    let workspaceId;
    if (source.inviteHash) {
      const invite = state.invites.find(
        (entry) => entry.hash === source.inviteHash,
      );
      workspaceId = joinInvitation(state, invite, account, at);
    } else if (
      purpose === "enroll" &&
      !keys.length &&
      !state.memberships.some(
        (seat) => seat.accountId === account.id && !seat.removed,
      )
    ) {
      workspaceId = crypto.randomUUID();
      state.memberships.push({
        id: account.id,
        accountId: account.id,
        workspaceId,
        role: "owner",
      });
      account.needsTour = true;
    }
    state.passkeys.push({
      id: credential.id,
      memberId: source.member.id,
      counter: credential.counter,
      publicKey: Buffer.from(credential.publicKey).toString("base64url"),
      created: at,
      lastUsed: null,
    });
    if (purpose === "enroll") {
      addSession(
        state,
        context,
        at,
        source.member.id,
        credential.id,
        token,
        workspaceId,
      );
      clearProofs(state, context);
    }
  });
  return authResponse(
    { registered: true },
    201,
    purpose === "enroll"
      ? {
          session: { token, age: 7 * day },
          passkey: null,
          enroll: null,
          email: null,
        }
      : { passkey: null },
  );
}

function clearProofs(state, context) {
  for (const [kind, collection] of [
    ["email", "emailChallenges"],
    ["passkey", "passkeyChallenges"],
    ["enroll", "enrollments"],
  ]) {
    const hash = cookieHash(context, kind);
    state[collection] = state[collection].filter(
      (entry) => entry.hash !== hash,
    );
  }
}

async function logout(context) {
  if (
    ["session", "email", "passkey", "enroll"].some((kind) =>
      cookieHash(context, kind),
    ) &&
    (await readAuth(context))
  ) {
    await editAuth(context, (state) => {
      const hash = cookieHash(context, "session");
      state.sessions = state.sessions.filter((entry) => entry.hash !== hash);
      clearProofs(state, context);
    });
  }
  return authResponse({ signedOut: true }, 200, {
    session: null,
    email: null,
    passkey: null,
    enroll: null,
  });
}

export async function passkeyAccount(context) {
  const at = Date.now();
  const state = (await readAuth(context))?.state;
  const { account, member, session } = requireAccount(state, context, at);
  return authResponse({
    name: account.name,
    email: account.email,
    role: member?.role,
    canManage: session.created > at - 10 * minute,
    passkeys: state.passkeys
      .filter((key) => key.memberId === account.id)
      .map(({ id, created, lastUsed }) => ({
        id,
        created,
        lastUsed,
        current: id === session.passkeyId,
      })),
  });
}

async function removePasskey(context, body) {
  const signedOut = await editAuth(context, (state, at) => {
    const { account, session } = requireAccount(state, context, at, true);
    const keys = state.passkeys.filter(
      (entry) => entry.memberId === account.id,
    );
    if (!keys.some((entry) => entry.id === body.id))
      throw new Problem("Passkey not found.", 404);
    if (keys.length === 1)
      throw new Problem(
        "Add another passkey before removing your last one.",
        409,
      );
    dropPasskey(state, body.id);
    return session.passkeyId === body.id;
  });
  return authResponse({ signedOut }, 200, signedOut ? { session: null } : {});
}

export function isAuthPath(path) {
  return (
    path.startsWith("/auth/") ||
    path === "/api/passkeys" ||
    path.startsWith("/api/passkeys/")
  );
}

async function invitationBrand(context, token) {
  if (!isToken(token)) throw new Problem("Invitation unavailable.", 404);
  const hash = tokenHash(token);
  const invitation = (await readAuth(context))?.state.invites.find((i) =>
    i.hash === hash && i.origin === context.origin && i.expires > Date.now(),
  );
  if (!invitation || !validTenant(invitation.workspaceId)) throw new Problem("Invitation unavailable.", 404);
  const storage = tenantStorage(context.storage, invitation.workspaceId);
  const { state } = await readState(storage);
  const brand = brandIdentity(state.branding);
  if (state.branding?.logo) {
    const logo = await storage.get("branding/logos/" + state.branding.logo);
    if (logo) brand.mark = "data:image/png;base64," + Buffer.from(await new Response(logo.body).arrayBuffer()).toString("base64");
  }
  return authResponse({ brand });
}

export async function handleAuth(context, path) {
  const { request } = context;
  if (path === "/api/passkeys" && request.method === "GET")
    return passkeyAccount(context);
  if (request.method !== "POST")
    throw new Problem("Use POST for this action.", 405);
  mutationOrigin(request, context.origin);
  const body = await bodyOf(request, 49_152);
  switch (path) {
    case "/auth/invite/branding":
      return invitationBrand(context, body.invite);
    case "/auth/email/start":
      return startEmail(context, body);
    case "/auth/email/verify":
      return verifyEmail(context, body);
    case "/auth/passkey/start":
      return startPasskey(context, body, "login");
    case "/auth/passkey/verify":
      return signInPasskey(context, body);
    case "/auth/enroll/start":
      return startPasskey(context, body, "enroll");
    case "/auth/enroll/verify":
      return registerPasskey(context, body, "enroll");
    case "/auth/profile": {
      const name = await editAuth(context, (state, at) => {
        const { account } = requireAccount(state, context, at);
        account.name = memberName(body.name);
        account.nameEdited = true;
        return account.name;
      });
      return authResponse({ name });
    }
    case "/auth/logout":
      return logout(context);
    case "/api/passkeys/register/start":
      return startPasskey(context, body, "add");
    case "/api/passkeys/register/verify":
      return registerPasskey(context, body, "add");
    case "/api/passkeys/remove":
      return removePasskey(context, body);
    default:
      throw new Problem("Unknown sign-in action.", 404);
  }
}
