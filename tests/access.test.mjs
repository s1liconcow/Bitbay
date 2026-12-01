import assert from "node:assert/strict";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { serveApplication } from "../src/application.js";
import { fileStorage } from "../src/storage.js";

const origin = "https://bitbay.test";
const owner = "owner@example.com";
const emailSecret = randomBytes(32).toString("hex");
const hash = (bytes) => createHash("sha256").update(bytes).digest();
const b64 = (bytes) => Buffer.from(bytes).toString("base64url");

function authenticator() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const { x, y } = publicKey.export({ format: "jwk" });
  const key = isoCBOR.encode(
    new Map([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(x, "base64url")],
      [-3, Buffer.from(y, "base64url")],
    ]),
  );
  const id = randomBytes(32);
  const envelope = {
    id: b64(id),
    rawId: b64(id),
    type: "public-key",
    clientExtensionResults: { credProps: { rk: true } },
  };
  let userHandle;
  let counter = 0;
  function clientData(type, challenge, from) {
    return Buffer.from(
      JSON.stringify({ type, challenge, origin: from, crossOrigin: false }),
    );
  }
  function authData(rp, flags) {
    const value = Buffer.alloc(37);
    hash(rp).copy(value);
    value[32] = flags;
    value.writeUInt32BE(counter, 33);
    return value;
  }
  return {
    id: envelope.id,
    register(options) {
      userHandle = options.user.id;
      const length = Buffer.alloc(2);
      length.writeUInt16BE(id.length);
      const data = Buffer.concat([
        authData(options.rp.id, 0x45),
        Buffer.alloc(16),
        length,
        id,
        key,
      ]);
      const object = isoCBOR.encode(
        new Map([
          ["fmt", "none"],
          ["authData", data],
          ["attStmt", new Map()],
        ]),
      );
      return {
        ...envelope,
        response: {
          clientDataJSON: b64(
            clientData("webauthn.create", options.challenge, origin),
          ),
          attestationObject: b64(object),
          transports: ["internal"],
        },
      };
    },
    assert(options, from = origin) {
      counter++;
      const client = clientData("webauthn.get", options.challenge, from);
      const data = authData(options.rpId, 0x05);
      return {
        ...envelope,
        response: {
          clientDataJSON: b64(client),
          authenticatorData: b64(data),
          userHandle,
          signature: b64(
            sign("sha256", Buffer.concat([data, hash(client)]), privateKey),
          ),
        },
      };
    },
  };
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "bitbay-access-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const storage = await fileStorage(directory);
  const mailbox = [];
  const environment = {
    storage,
    origin,
    owner: JSON.stringify({
      email: owner,
      name: "Workspace Owner",
      id: "user-returning",
    }),
    emailSecret,
    sendMail: async (message) => {
      mailbox.push(message);
    },
    publicFile: async (_request, path) =>
      new Response(
        await readFile(new URL("../public" + path, import.meta.url)),
      ),
    ip: "test-client",
  };
  function browser(jar = new Map()) {
    return {
      fork: () => browser(new Map(jar)),
      async send(path, input, headers = {}) {
        const request = new Request(origin + path, {
          method: input === undefined ? "GET" : "POST",
          headers: {
            Cookie: [...jar]
              .map(([key, value]) => `${key}=${value}`)
              .join("; "),
            ...(input === undefined
              ? {}
              : {
                  Origin: origin,
                  "X-Bitbay-Request": "1",
                  ...(input instanceof FormData ? {} : { "Content-Type": "application/json" }),
                }),
            ...headers,
          },
          body: input === undefined ? undefined : input instanceof FormData ? input : JSON.stringify(input),
        });
        const response = await serveApplication(request, environment);
        for (const cookie of response.headers.getSetCookie()) {
          const [name, value] = cookie.split(";")[0].split("=");
          if (value) jar.set(name, value);
          else jar.delete(name);
        }
        const data = response.headers.get("Content-Type")?.includes("json")
          ? await response.json()
          : null;
        return { response, status: response.status, data };
      },
    };
  }
  async function verifyEmail(client, email, invite, signup = false) {
    const started = await client.send("/auth/email/start", {
      email,
      ...(invite ? { invite } : {}),
      ...(signup ? { signup: true, name: email.split("@")[0] } : {}),
    });
    assert.equal(started.status, 200);
    assert.match(
      started.response.headers.get("Set-Cookie"),
      /^__Host-bitbay-email=.+; Path=\/; Max-Age=600; Secure; HttpOnly; SameSite=Lax$/,
    );
    assert.equal(mailbox.at(-1).to, email);
    const code = mailbox.at(-1).text.match(/\b\d{8}\b/)[0];
    return { code, verify: () => client.send("/auth/email/verify", { code }) };
  }
  async function register(client, path = "/auth/enroll") {
    const options = await client.send(path + "/start", {});
    assert.equal(options.status, 200, options.data?.error);
    assert.equal(
      options.data.authenticatorSelection.userVerification,
      "required",
    );
    assert.equal(options.data.authenticatorSelection.residentKey, "required");
    const passkey = authenticator();
    return { passkey, proof: passkey.register(options.data) };
  }
  async function enrolled(client, email, invite, signup = false) {
    const proof = await verifyEmail(client, email, invite, signup);
    assert.equal((await proof.verify()).status, 200);
    const registration = await register(client);
    assert.equal(
      (await client.send("/auth/enroll/verify", registration.proof)).status,
      201,
    );
    return registration.passkey;
  }
  async function inviteMember(client, email, role) {
    const reply = await client.send("/api/workspace/invitations", {
      email,
      name: email.split("@")[0],
      role,
    });
    assert.equal(reply.status, 201, reply.data?.error);
    assert.equal(reply.data.delivery, "queued");
    assert.equal(mailbox.at(-1).to, email);
    const link = new URL(reply.data.acceptUrl);
    assert.equal(link.search, "");
    assert.equal(link.pathname, "/accept-invite");
    return { ...reply.data, token: link.hash.slice(8) };
  }
  return {
    browser,
    inviteMember,
    mailbox,
    storage,
    verifyEmail,
    register,
    enrolled,
  };
}

test("email setup requires a passkey, consumes proofs once and revokes sessions with a removed key", async (t) => {
  const { browser, verifyEmail, register, storage } = await fixture(t);
  const client = browser();
  const anonymous = await client.send("/api/workspace", undefined, {
    Authorization: "Basic YmFzZTp0ZXN0",
    "X-Bitbay-Member": "owner",
  });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.response.headers.get("WWW-Authenticate"), null);
  for (const path of ["/", "/index.html"]) {
    const landing = await client.send(path);
    assert.equal(landing.status, 200);
    assert.equal(landing.response.headers.get("Cache-Control"), "private, no-store");
    const html = await landing.response.text();
    assert.match(html, /class="self-host" href="https:\/\/github\.com\/s1liconcow\/Bitbay#host-bitbay">Self Host/);
    assert.match(html, /class="primary-action" href="\/login">Sign in/);
    assert.match(html, /class="engineering-loop" data-phase="approved"/);
    assert.match(html, /id="example-plan"/);
    assert.doesNotMatch(html, /bitbay-state|src="\/app\.js"/);
  }
  assert.equal((await client.send("/account")).response.headers.get("Location"), "/login");
  assert.equal((await client.send("/login")).status, 200);
  assert.equal(
    (
      await client.send(
        "/auth/passkey/start",
        {},
        { Origin: "https://other.test" },
      )
    ).status,
    403,
  );
  assert.equal(
    (await client.send("/auth/passkey/start", {}, { "X-Bitbay-Request": "" }))
      .status,
    403,
  );

  const { code, verify } = await verifyEmail(client, owner);
  const retry = client.fork();
  const results = await Promise.all([
    verify(),
    retry.send("/auth/email/verify", { code }),
  ]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 401]);
  const enrolled = results[0].status === 200 ? client : retry;
  assert.equal((await enrolled.send("/api/workspace")).status, 401);
  const { passkey, proof } = await register(enrolled);
  const otherTab = enrolled.fork();
  const attempts = await Promise.all([
    enrolled.send("/auth/enroll/verify", proof),
    otherTab.send("/auth/enroll/verify", proof),
  ]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 401]);
  const firstSession = attempts[0].status === 201 ? enrolled : otherTab;
  const board = await firstSession.send("/");
  assert.match(await board.response.text(), /id="bitbay-state"/);
  assert.equal(
    (await firstSession.send("/api/workspace")).data.user.id,
    "user-returning",
  );

  const next = await register(firstSession, "/api/passkeys/register");
  assert.equal(
    (await firstSession.send("/api/passkeys/register/verify", next.proof))
      .status,
    201,
  );
  const otherDevice = browser();
  const options = await otherDevice.send("/auth/passkey/start", {});
  assert.equal(options.data.userVerification, "required");
  assert.deepEqual(options.data.allowCredentials ?? [], []);
  const foreign = await otherDevice.send(
    "/auth/passkey/verify",
    next.passkey.assert(options.data, "https://other.test"),
  );
  assert.equal(foreign.status, 401);
  assert.equal(
    (
      await otherDevice.send(
        "/auth/passkey/verify",
        next.passkey.assert(options.data),
      )
    ).status,
    401,
  );
  const nextOptions = await otherDevice.send("/auth/passkey/start", {});
  assert.equal(
    (
      await otherDevice.send(
        "/auth/passkey/verify",
        next.passkey.assert(nextOptions.data),
      )
    ).status,
    200,
  );
  assert.equal(
    (await otherDevice.send("/api/passkeys/remove", { id: passkey.id })).status,
    200,
  );
  assert.equal((await firstSession.send("/api/workspace")).status, 401);
  const signedOut = otherDevice.fork();
  assert.equal((await otherDevice.send("/auth/logout", {})).status, 200);
  assert.equal((await signedOut.send("/api/workspace")).status, 401);

  const raw = await new Response(
    (await storage.get("factory/auth-v1.json")).body,
  ).text();
  assert.ok(!raw.includes(emailSecret));
  assert.equal(JSON.parse(raw).passkeys.length, 1);
});

test("invites require the exact recipient and permissions follow current membership", async (t) => {
  const {
    browser,
    inviteMember,
    mailbox,
    storage,
    enrolled,
    verifyEmail,
    register,
  } = await fixture(t);
  const root = browser();
  await enrolled(root, owner);
  const viewerEmail = "reader@example.com";
  const invite = await inviteMember(root, viewerEmail, "viewer");
  const stranger = browser();
  assert.equal(
    (
      await stranger.send("/auth/email/start", {
        email: "uninvited@example.com",
        invite: invite.token,
      })
    ).status,
    200,
  );
  assert.equal(mailbox.at(-1).to, viewerEmail);
  assert.equal(
    (await stranger.send("/auth/email/verify", { code: "12345678" })).status,
    401,
  );
  const raw = await new Response(
    (await storage.get("factory/auth-v1.json")).body,
  ).text();
  assert.ok(!raw.includes(invite.token));
  const recipient = browser();
  assert.equal(
    (await (await verifyEmail(recipient, viewerEmail, invite.token)).verify())
      .status,
    200,
  );
  const concurrent = recipient.fork();
  const [first, second] = await Promise.all([
    register(recipient),
    register(concurrent),
  ]);
  const attempts = await Promise.all([
    recipient.send("/auth/enroll/verify", first.proof),
    concurrent.send("/auth/enroll/verify", second.proof),
  ]);
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 401]);
  const viewer = attempts[0].status === 201 ? recipient : concurrent;
  const initial = await viewer.send("/api/workspace");
  const id = initial.data.user.id;
  assert.equal(initial.data.user.role, "viewer");
  const access = (await viewer.send("/api/workspace/access")).data;
  assert.ok(
    access.members.every((member) => !("email" in member)) &&
      !("invitations" in access),
  );
  const note = () => ({
    type: "note.add",
    issueId: "plt-32",
    body: "Role check",
    operationId: crypto.randomUUID(),
  });
  assert.equal((await viewer.send("/api/actions", note())).status, 403);
  assert.equal(
    (await root.send("/api/workspace/members/role", { id, role: "operator" }))
      .status,
    200,
  );
  assert.equal((await viewer.send("/api/actions", note())).status, 200);
  assert.equal(
    (
      await viewer.send("/api/connections", {
        operationId: crypto.randomUUID(),
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await viewer.send("/api/workspace/invitations", {
        email: "blocked@example.com",
        name: "Blocked",
        role: "viewer",
      })
    ).status,
    403,
  );
  assert.equal(
    (await root.send("/api/workspace/members/role", { id, role: "admin" }))
      .status,
    200,
  );
  assert.equal(
    (
      await viewer.send("/api/workspace/members/remove", {
        id: "user-returning",
      })
    ).status,
    403,
  );
  assert.equal(
    (await root.send("/api/workspace/members/remove", { id: "user-returning" }))
      .status,
    409,
  );
  assert.equal(
    (await root.send("/api/workspace/members/role", { id, role: "owner" }))
      .status,
    200,
  );
  const changes = await Promise.all([
    root.send("/api/workspace/members/role", {
      id: "user-returning",
      role: "admin",
    }),
    viewer.send("/api/workspace/members/role", { id, role: "admin" }),
  ]);
  assert.deepEqual(changes.map(({ status }) => status).sort(), [200, 409]);
  const survivor = changes[0].status === 200 ? viewer : root;
  const demoted = changes[0].status === 200 ? root : viewer;
  const demotedId = changes[0].status === 200 ? "user-returning" : id;
  const revoked = await inviteMember(
    survivor,
    "pending@example.com",
    "operator",
  );
  const pending = browser();
  const pendingProof = await verifyEmail(
    pending,
    "pending@example.com",
    revoked.token,
  );
  assert.equal(
    (
      await survivor.send("/api/workspace/invitations/revoke", {
        id: revoked.id,
      })
    ).status,
    200,
  );
  assert.equal((await pendingProof.verify()).status, 401);
  assert.equal(
    (await survivor.send("/api/workspace/members/remove", { id: demotedId }))
      .status,
    200,
  );
  assert.equal((await demoted.send("/api/workspace")).status, 401);
});

test("new accounts get private demo boards, workspace-bound invitations, providers and a one-time tour", async (t) => {
  const { browser, enrolled, inviteMember } = await fixture(t);
  const a = browser(),
    b = browser(),
    outsider = browser();
  const aKey = await enrolled(a, "alpha@example.com", undefined, true);
  await enrolled(b, "beta@example.com", undefined, true);
  await enrolled(outsider, "other@example.com", undefined, true);
  const action = (client, cmd, workspaceId) =>
    client.send(
      "/api/actions" + (workspaceId ? "?workspace=" + workspaceId : ""),
      { operationId: crypto.randomUUID(), ...cmd },
    );
  const initial = (await a.send("/api/workspace")).data;
  const wa = initial.user.workspaceId;
  const wb = (await b.send("/api/workspace")).data.user.workspaceId;
  assert.notEqual(wa, wb);
  assert.equal(initial.state.workspace, "");
  assert.deepEqual(
    initial.state.projects.map((p) => p.name),
    ["Demo project"],
  );
  assert.equal(initial.state.issues.length, 10);
  assert.equal(initial.user.needsTour, true);
  assert.match(
    await (await a.send("/")).response.text(),
    /Name your workspace/,
  );
  assert.equal(
    (await action(a, { type: "workspace.rename", name: "Alpha" })).status,
    200,
  );
  assert.equal(
    (await action(b, { type: "workspace.rename", name: "Beta" })).status,
    200,
  );
  const bAccess = "/api/workspace/access?workspace=" + wb;
  const aBoard = "/api/workspace?workspace=" + wa;
  assert.equal((await a.send(bAccess)).status, 403);
  assert.equal((await b.send(aBoard)).status, 403);
  assert.equal((await b.send("/?workspace=" + wa)).status, 403);
  const created = (
    await action(a, {
      type: "issue.create",
      title: "Private research",
      projectId: "demo",
    })
  ).data.result;
  assert.equal(
    (await b.send("/api/issues/" + created + "/lifecycle")).status,
    404,
  );
  assert.equal((await b.send("/api/workspace")).data.state.issues.length, 10);
  const note = { type: "note.add", issueId: "plt-32", body: "Alpha only" };
  assert.equal((await action(b, note, wa)).status, 403);
  const upload = new FormData();
  upload.set("operationId", crypto.randomUUID());
  upload.set("issueId", created);
  upload.set(
    "file",
    new File(["Alpha report"], "report.txt", { type: "text/plain" }),
  );
  const uploaded = await a.send("/api/upload", upload);
  const fileKey = uploaded.data.state.issues
    .find((i) => i.id === created)
    .artifacts.at(-1).fileKey;
  assert.equal((await b.send("/api/artifacts/" + fileKey)).status, 404);
  assert.equal(
    (await b.send("/api/artifacts/" + fileKey + "?workspace=" + wa)).status,
    403,
  );
  assert.equal(
    await (await a.send("/api/artifacts/" + fileKey)).response.text(),
    "Alpha report",
  );
  const invite = await inviteMember(a, "beta@example.com", "viewer");
  const accept = (client) =>
    client.send("/api/workspace/invitations/accept", { invite: invite.token });
  assert.equal((await accept(outsider)).status, 403);
  assert.equal((await accept(b)).data.workspaceId, wa);
  assert.equal((await accept(b)).status, 403);
  assert.equal((await b.send(aBoard)).data.user.role, "viewer");
  assert.equal((await action(b, note, wa)).status, 403);
  assert.equal((await b.send(bAccess)).data.role, "owner");
  assert.equal((await b.send("/api/workspaces")).data.workspaces.length, 2);
  const access = (await a.send("/api/workspace/access")).data;
  assert.deepEqual(access.members.map((member) => member.name).sort(), [
    "alpha",
    "beta",
  ]);
  const viewer = access.members.find((member) => member.name === "beta");
  assert.equal(
    (await a.send("/api/workspace/members/remove", { id: viewer.id })).status,
    200,
  );
  assert.equal((await b.send(aBoard)).status, 403);
  assert.equal((await b.send(bAccess)).data.role, "owner");
  assert.equal((await a.send("/api/workspace/tour", {})).status, 200);
  const again = browser();
  const challenge = (await again.send("/auth/passkey/start", {})).data;
  assert.equal(
    (await again.send("/auth/passkey/verify", aKey.assert(challenge))).status,
    200,
  );
  const returned = (await again.send("/api/workspace")).data;
  assert.equal(returned.user.workspaceId, wa);
  assert.equal(returned.state.workspace, "Alpha");
  assert.equal(returned.user.needsTour, false);

  const token = (
    await a.send("/api/connections", {
      label: "Alpha laptop",
      operationId: crypto.randomUUID(),
    })
  ).data.token;
  const claim = (token) =>
    b.send(
      "/api/runner/claim?workspace=" + wb,
      {
        capabilities: [],
        operationId: crypto.randomUUID(),
      },
      { Authorization: "Bearer " + token },
    );
  assert.equal((await claim(token)).status, 200);
  assert.equal(
    (await b.send("/api/workspace?workspace=" + wb)).data.state.providers
      .length,
    0,
  );
  assert.ok((await a.send(aBoard)).data.state.providers[0].lastSeen);
  assert.equal((await claim(token.replace(wa, wb))).status, 401);

  const creation = { operationId: crypto.randomUUID() };
  const [first, replay] = await Promise.all([
    a.send("/api/workspaces", creation),
    a.send("/api/workspaces", creation),
  ]);
  assert.equal(first.data.workspaceId, replay.data.workspaceId);
  assert.notEqual(first.data.workspaceId, wa);
  const named = await action(a, {
    type: "workspace.rename",
    name: "Second workspace",
  });
  assert.equal(named.data.state.issues.length, 10);
  assert.equal((await a.send(aBoard)).data.state.workspace, "Alpha");
  assert.equal(
    (await a.send("/api/workspaces/select", { id: wb })).status,
    403,
  );
  assert.equal(
    (await a.send("/api/workspaces/select", { id: wa })).status,
    200,
  );
  assert.equal((await a.send("/api/workspace")).data.state.workspace, "Alpha");
});

test("pre-tenant access data keeps its sessions, member IDs and original board", async (t) => {
  const { browser, enrolled, storage } = await fixture(t);
  const root = browser();
  await enrolled(root, owner);
  const key = "factory/auth-v1.json";
  const object = await storage.get(key);
  const state = await new Response(object.body).json();
  for (const account of state.members)
    account.role = state.memberships.find(
      (seat) => seat.accountId === account.id,
    ).role;
  delete state.memberships;
  await storage.put(key, JSON.stringify(state), {
    ifMatch: object.etag,
    contentType: "application/json",
  });
  const original = (await root.send("/api/workspace")).data;
  assert.equal(original.user.workspaceId, "original");
  assert.equal(original.user.id, "user-returning");
  assert.equal(original.user.role, "owner");
  assert.equal(original.state.workspace, "Orbit Studio");
  assert.equal(original.user.needsTour, false);
  const added = browser();
  await enrolled(added, "fresh@example.com", undefined, true);
  assert.equal(
    (await added.send("/api/workspace?workspace=original")).status,
    403,
  );
  assert.equal(
    (await root.send("/api/workspace/access")).data.members.length,
    1,
  );
});
