// Exercise the real access routes across two workspaces and two browser sessions.
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { handleAccess } from "../server/access.js";
import { editAuth, identify, tokenHash } from "../server/auth-store.js";
import { Problem } from "../server/domain.js";

let now = 1800000000000;
Date.now = () => now;
const id = "original", other = "12345678-1234-1234-1234-123456789abc";
const origin = "https://bitbay.test";
let saved, revision = 0, conflict = false;
const storage = {
  async get(key) {
    if (key === "factory/auth-v1.json" && saved)
      return { body: saved, etag: String(revision) };
  },
  async put(key, value, { ifMatch }) {
    if (key !== "factory/auth-v1.json") throw Error("Unexpected board write");
    if (conflict) {
      conflict = false;
      revision++;
      return null;
    }
    if (revision && ifMatch !== String(revision)) return null;
    saved = value;
    return { etag: String(++revision) };
  },
};
const token = role => role[0].repeat(43);
await editAuth({ storage }, state => {
  for (const role of ["owner", "admin"]) {
    state.members.push({ id: role, name: role, email: role + "@example.test" });
    state.sessions.push({ hash: tokenHash(token(role)), memberId: role, origin, workspaceId: id, expires: now + 60000 });
    for (const workspaceId of [id, other])
      state.memberships.push({ id: role, accountId: role, workspaceId, role: workspaceId === id ? role : "owner" });
  }
});

function context(role, workspaceId, body) {
  const request = new Request(origin, {
    headers: { Cookie: "__Host-bitbay-session=" + token(role), Origin: origin, "X-Bitbay-Request": "1" },
    ...(body && { method: "POST", body: JSON.stringify(body) }),
  });
  return { request, workspaceId, origin, storage };
}
async function visible(role, target) {
  try { return (await identify(context(role, target)))?.workspaceId === target; }
  catch (e) { if (e instanceof Problem && e.status === 403) return false; throw e; }
}
let expected = "active", archivedAt, outcome = true;
const witnesses = new Set();
async function step(action) {
  now++;
  const [role, operation, mode] = action.split(".");
  const acceptable = role === "owner" && mode !== "invalid" &&
    (operation === "archive" ? expected === "active" : expected === "archived");
  const body = { id, archivedAt, confirmation: mode === "invalid" ? "" : "Untitled workspace" };
  conflict = mode === "retry";
  try {
    await handleAccess(context(role, null, body), "/api/workspaces/" + operation);
    outcome = acceptable;
    if (mode === "retry" && !conflict) witnesses.add("conflict");
    witnesses.add(operation);
  } catch (e) {
    if (!(e instanceof Problem) || ![400, 403, 404, 409].includes(e.status)) throw e;
    outcome = !acceptable;
    if (role === "admin") witnesses.add("denied");
  }
  conflict = false;
  if (acceptable) {
    expected = { archive: "archived", restore: "active", delete: "deleted" }[operation];
    archivedAt = expected === "archived" ? now : undefined;
  }
}
for await (const line of createInterface({ input: process.stdin })) {
  const r = JSON.parse(line);
  if (r.op === "step") await step(r.action.id);
  const roles = ["owner", "admin"];
  const current = await Promise.all(roles.map(role => visible(role, id)));
  const isolated = await Promise.all(roles.map(role => visible(role, other)));
  const observation = { expected, current, isolated, revision };
  const enabled = ["archive", "restore", "delete"].flatMap(op => [
    { kind: "workload", id: "owner." + op },
    { kind: "workload", id: "admin." + op },
    ...(op === "restore" ? [] : [{ kind: "workload", id: "owner." + op + ".invalid" }]),
  ]);
  enabled.push({ kind: "fault", id: "owner.archive.retry" });
  console.log(JSON.stringify({
    protocol: 1, request_id: r.request_id, terminal: false, enabled, observation,
    state: createHash("sha256").update(saved).digest("hex"), witnesses: [...witnesses].sort(),
    checks: [
      { id: "workspace.transition", ok: outcome, signature: "unexpected_result" },
      { id: "workspace.visibility", ok: current.every(v => v === (expected === "active")), signature: "wrong_access" },
      { id: "workspace.isolation", ok: isolated.every(Boolean), signature: "other_workspace_changed" },
    ],
  }));
}
