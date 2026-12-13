// Explore lease interleavings against the real claim transaction. Compare each
// reply and committed workspace with an independent two-slot schedule.
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { providerWork } from "../server/operations.js";
import { blankState } from "../server/seed.js";

let now = 1800000000000;
Date.now = () => now;
const harness = "Ollama", cred = { id: "machine", hash: "test" };
const runs = ["a", "b", "c"].map((id, created) => ({
  id, created, harness, issue: "ENG-1", repo: "app", base: "main", log: [], status: "Queued",
}));
let saved = JSON.stringify({
  ...blankState(), runs, issues: [{ id: "ENG-1", title: "Test" }],
  providers: [{ ...cred, harness, name: "Local" }],
  repos: [{ id: "app", refs: { main: "main" } }, { id: "skills", skillLibrary: true, skillLibraryVersion: 2 }],
});
let revision = 0;
const storage = {
  workspaceId: "test",
  async get() { return { body: saved, etag: String(revision) }; },
  async put(key, body, { ifMatch }) {
    if (key !== "workspace.json") throw Error(key);
    if (ifMatch !== String(revision)) return null;
    saved = body;
    return { etag: String(++revision) };
  },
};
const claimed = new Map(), finished = new Set(), witnesses = new Set();
const request = (action, data) => providerWork(storage, cred, action, data);
const active = () => [...claimed.keys()].filter(id => claimed.get(id).expires > now);
for await (const line of createInterface({ input: process.stdin })) {
  const { request_id, action } = JSON.parse(line);
  let ok = true;
  const id = action?.run;
  if (action?.id === "claim" || action?.id === "race") {
    const n = action.id === "race" ? 3 : 1;
    const expected = runs.filter(r => !finished.has(r.id) && !active().includes(r.id))
      .slice(0, Math.min(n, 2 - active().length)).map(r => r.id);
    const replies = await Promise.all(Array.from({ length: n }, () =>
      request("claim", { protocol: 5, concurrency: 2 })));
    const jobs = replies.map(r => r.job).filter(Boolean);
    ok = jobs.map(j => j.id).sort().join() === expected.join();
    if (n > 1) witnesses.add("racing-claims");
    for (const j of jobs) {
      if (claimed.has(j.id)) witnesses.add("reclaimed");
      claimed.set(j.id, { lease: j.lease, expires: now + 180000 });
    }
  } else if (action?.id === "advance") {
    now += 100000;
  } else if (id) {
    const { lease } = claimed.get(id);
    const valid = active().includes(id);
    try {
      await request(action.op, { run: id, lease });
      ok = valid;
      if (action.op === "finish") {
        claimed.delete(id);
        finished.add(id);
      } else claimed.get(id).expires = now + 180000;
    } catch (e) {
      if (e.status !== 409) throw e;
      ok = !valid;
      if (ok) witnesses.add("expired-rejected");
    }
  }
  const live = JSON.parse(saved).runs.filter(r => r.status === "Running" && r.expires > now);
  if (live.length === 2) witnesses.add("overlap");
  const observation = { now, live: live.map(r => [r.id, r.expires, r.attempt]), finished: [...finished] };
  const enabled = [{ kind: "workload", id: "claim" }, { kind: "schedule", id: "race" },
    { kind: "time", id: "advance" }, ...[...claimed.keys()].flatMap(run =>
      ["finish", "heartbeat"].map(op => ({ kind: "workload", id: op + "-" + run, op, run })))];
  console.log(JSON.stringify({
    protocol: 1, request_id, observation, terminal: false, enabled,
    state: createHash("sha256").update(JSON.stringify(observation)).digest("hex"),
    witnesses: [...witnesses].sort(),
    checks: [
      { id: "provider.reply", ok, signature: "wrong_job_or_lease_outcome" },
      { id: "provider.capacity", ok: live.length <= 2, signature: "overbooked" },
      { id: "provider.isolation", ok: live.length === active().length &&
        live.every(r => r.expires === claimed.get(r.id)?.expires), signature: "wrong_live_leases" },
    ],
  }));
}
