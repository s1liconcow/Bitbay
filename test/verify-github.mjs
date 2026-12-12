// Compare real Git transfers with an independent parent history and ref model.
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { GitStore, transport } from "../server/git.js";
import { configureIntegration } from "../server/integrations.js";
import { readState, transact } from "../server/state.js";

function store() {
  const data = new Map();
  return {
    workspaceId: "original",
    async get(k) { return data.get(k); },
    async put(k, body) {
      const value = { body, etag: "1" };
      data.set(k, value);
      return value;
    },
  };
}
const local = store(), remote = store(), user = { id: "admin", role: "admin", name: "Admin" };
const db = storage => new GitStore(storage, "app");
const tip = async storage => (await readState(storage)).state.repos[0].refs.main;
const parents = new Map(), witnesses = new Set();
let serial = 0, fault, outcome, pending, expectedLocal, expectedRemote;
async function commit(storage, parent) {
  const git = db(storage);
  const name = "commit-" + serial++;
  const head = await git.commit({ file: { mode: "100644", oid: await git.save("blob", Buffer.from(name)) } },
    parent, "Author", name, 1000);
  parents.set(head, parent);
  await transact(storage, null, s => {
    if (parent) s.repos[0].refs.main = head;
    else s.repos.unshift({ id: "app", refs: { main: head }, keys: [] });
    return true;
  });
  return head;
}
function contains(head, target) {
  for (; head; head = parents.get(head)) if (head === target) return true;
  return false;
}
const ctx = {
  emailSecret: "fixture".repeat(6),
  async githubFetch(url, init) {
    const path = url.split(".git/")[1].split("?")[0];
    if (path === "git-receive-pack" && fault === "race-push") {
      expectedRemote = await commit(remote, expectedRemote);
      witnesses.add("remote_race");
    }
    const result = await transport(new Request(url, init), remote, "app", path, { name: "git", write: true });
    if (path === "git-upload-pack" && fault === "race-pull") {
      expectedLocal = await commit(local, expectedLocal);
      witnesses.add("local_race");
    }
    if (path === "git-receive-pack" && fault === "lose-push") {
      witnesses.add("lost_reply");
      throw Error("lost reply");
    }
    return result;
  },
};
const act = b => configureIntegration(ctx, local, user, b);
expectedLocal = await commit(local, null);
serial = 0;
expectedRemote = await commit(remote, null);
const { result: { id } } = await act({ type: "integration.connect", kind: "github", repo: "app",
  remote: "example/app", token: "github_pat_fixture_test", requestId: "connect1" });
async function step(action) {
  fault = action;
  if (action === "local") expectedLocal = await commit(local, expectedLocal);
  else if (action === "remote") expectedRemote = await commit(remote, expectedRemote);
  else {
    const pull = action.endsWith("pull");
    const from = pull ? expectedRemote : expectedLocal, to = pull ? expectedLocal : expectedRemote;
    const allowed = contains(from, to) && !action.startsWith("race-");
    const request = pending || { type: pull ? "integration.githubPull" : "integration.githubPush",
      id, head: expectedLocal, requestId: "request-" + serial++ };
    if (pending) witnesses.add("retried");
    pending = action === "lose-push" ? request : null;
    let accepted = false;
    try { await act(request); accepted = true; }
    catch (e) { if (![409, 502].includes(e.status)) throw e; }
    outcome = accepted === (allowed && !pending);
    if (allowed) {
      if (pull) expectedLocal = from;
      else expectedRemote = from;
      if (from !== to && accepted) witnesses.add(pull ? "pulled" : "pushed");
    } else if (!contains(to, from)) witnesses.add("diverged");
  }
}
for await (const line of createInterface({ input: process.stdin })) {
  const r = JSON.parse(line);
  if (r.op === "step") await step(r.action.id);
  const l = await tip(local), g = await tip(remote);
  const enabled = pending ? [{ kind: "workload", id: "retry" }] :
    ["local", "remote", "pull", "push"].map(id => ({ kind: "workload", id }));
  if (!pending && l !== g) {
    if (contains(g, l)) enabled.push({ kind: "schedule", id: "race-pull" });
    if (contains(l, g)) enabled.push({ kind: "schedule", id: "race-push" }, { kind: "fault", id: "lose-push" });
  }
  const observation = { l, g, expectedLocal, expectedRemote, outcome, serial, pending: !!pending };
  console.log(JSON.stringify({ protocol: 1, request_id: r.request_id, observation, enabled, terminal: false,
    state: createHash("sha256").update(JSON.stringify(observation)).digest("hex"),
    witnesses: [...witnesses].sort(), checks: [
      { id: "github.local_ref", ok: l === expectedLocal, signature: "unexpected_local_ref" },
      { id: "github.remote_ref", ok: g === expectedRemote, signature: "unexpected_remote_ref" },
      { id: "github.outcome", ok: outcome !== false, signature: "unexpected_acknowledgment" },
    ] }));
}
