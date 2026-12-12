// JSONL v1 adapter. The oracle records only first commits, independent of SQLite.
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localMemory } from "../scripts/local-memory.mjs";

const dir = mkdtempSync(join(tmpdir(), "bitbay-replay-"));
const send = localMemory(dir).getByName("original").memory;
const history = [], witnesses = new Set(), lost = new Set();
let frozen, through, page, conflict;
function step({ id, key }) {
  if (id === "freeze") {
    const result = send({ op: "checkout", limit: 1 });
    frozen = history.slice();
    through = result.through;
    page = result.entries.map(e => e.id);
  } else if (id === "read") {
    const result = send({ op: "checkout", after: 1, through, limit: 5 });
    page = [...page.slice(0, 1), ...result.entries.map(e => e.id)];
    witnesses.add("page_read");
  } else {
    const entry = { id: key, at: 1, text: "marker " + key, kind: key === "log" ? "log" : "note",
      author: "worker", role: "developer", run: "r", repo: "repo", issue: "ENG-1" };
    if (id === "conflict") {
      conflict = send({ op: "contribute", entry: { ...entry, text: "other" } }).conflict === true;
      witnesses.add("conflict");
      return;
    }
    if (key === "log") send({ op: "index", entries: [entry] });
    else send({ op: "contribute", entry });
    if (!history.includes(key)) {
      history.push(key);
      if (frozen) witnesses.add("late_insert");
    }
    if (id.startsWith("lose-")) {
      lost.add(key);
      witnesses.add("lost_reply");
    } else if (lost.delete(key)) witnesses.add("retried");
  }
}
try {
  for await (const line of createInterface({ input: process.stdin })) {
    const r = JSON.parse(line);
    if (r.op === "step") step(r.action);
    const enabled = ["a", "b", "log"].flatMap(key => [
      { kind: "workload", id: "write-" + key, key },
      { kind: "fault", id: "lose-" + key, key },
    ]);
    if (history.includes("a")) enabled.push({ kind: "workload", id: "conflict", key: "a" });
    if (history.length) enabled.push({ kind: "schedule", id: frozen ? "read" : "freeze" });
    const all = send({ op: "checkout", limit: 8 }).entries.map(e => e.id);
    const hits = send({ op: "query", match: '"marker"', limit: 8 }).entries.map(e => e.id).sort();
    const checks = [
      { id: "memory.committed_once", ok: all.join() === history.join() && conflict !== false, signature: "wrong_commits" },
      { id: "memory.search_matches_checkout", ok: hits.join() === [...history].sort().join(), signature: "wrong_hits" },
    ];
    if (witnesses.has("page_read")) checks.push({
      id: "memory.snapshot_stable", ok: page.join() === frozen.join(), signature: "changed_snapshot",
    });
    const observation = { history, all, hits, frozen, through, page, conflict, lost: [...lost].sort() };
    const state = createHash("sha256").update(JSON.stringify(observation)).digest("hex");
    console.log(JSON.stringify({ protocol: 1, request_id: r.request_id, state, observation, enabled,
      terminal: false, witnesses: [...witnesses].sort(), checks }));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
