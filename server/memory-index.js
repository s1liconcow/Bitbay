import { createHash } from "node:crypto";

// Project public activity explicitly. Never serialize a job, a chat message,
// tool arguments/results, prompts, model responses or credentials into memory.
export function publicText(text) {
  return String(text)
    .replace(/\brd[cgrp]\.[\w-]+\.[\w-]+\.[\w-]+/gi, "[redacted]")
    .replace(/\b(Bearer|Basic)\s+[^\s,;"]+/gi, "$1 [redacted]")
    .replace(/\b([\w-]*(?:password|secret|token|api[_-]?key|cookie))["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1=[redacted]")
    .replace(/\b(?:gh[pousr]_|github_pat_|sk-)[\w-]{12,}/g, "[redacted]")
    .replace(/(?<![\w-])[\w-]{43}(?![\w-])/g, "[redacted]")
    .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[redacted]@")
    .replace(/\0/g, " ")
    .trim().slice(0, 12000);
}
export function memoryId(...parts) {
  return "mem-" + createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}
export function originOf(r) {
  const role = r.role || (r.kind === "chief" ? "chief" : "worker");
  return {
    run: r.id || r.key,
    role,
    author: publicText(r.template?.name || (role === "worker" && r.harness) || role),
    issue: r.issue || null,
    repo: r.repo || null,
  };
}
function record(origin, kind, key, at, text) {
  return { ...origin, id: memoryId(origin.run, kind, key), kind, at, text: publicText(text) };
}
export function traceEntry(run, item) {
  return record(originOf(run), "trace", item.id, item.at, item.text);
}
function* sources(s) {
  const publicChannels = new Set(s.channels.filter(c => c.kind !== "dm").map(c => c.id));
  for (const r of s.runs)
    if (!r.channel || publicChannels.has(r.channel)) yield r;
  for (const w of s.work || [])
    if (["chief", "address"].includes(w.kind) && publicChannels.has(w.channel)) yield w;
}

// The state transaction mutates run objects in place. Remember the last
// object, not the length, since bounded logs can roll over during a write.
export function memoryHeads(state) {
  return new Map(Array.from(sources(state), r => [r, {
    last: r.log?.at(-1), summary: r.summary, findings: r.findings,
  }]));
}
function* activity(s, before) {
  for (const r of sources(s)) {
    const prior = before?.get(r), log = r.log || [];
    if (prior && prior.last === log.at(-1) && prior.summary === r.summary &&
        prior.findings === r.findings) continue;
    const origin = originOf(r), at = r.completed || r.started || r.created || r.at || 0;
    const start = prior?.last ? log.lastIndexOf(prior.last) + 1 : 0;
    if (!prior && r.kind === "chief")
      yield record(origin, "log", "received", r.at, "Received a channel request.");
    for (const item of log.slice(start)) {
      if (!item.text || item.text === r.summary) continue;
      const row = record(origin, "log", item.id || [item.at, item.text], item.at || at, item.text);
      if (item.actor) row.author = publicText(item.actor);
      yield row;
    }
    if (r.summary && prior?.summary !== r.summary)
      yield record(origin, "summary", r.summary, at, r.summary);
    if (prior?.findings !== r.findings) {
      for (const finding of r.findings || [])
        if (typeof finding === "string" && finding)
          yield record(origin, "finding", finding, at, finding);
    }
  }
}

export function memoryDelta(state, before) {
  const entries = [...activity(state, before)];
  if (!entries.length) return;
  const from = state.memoryRevision || 0;
  state.memoryRevision = from + 1;
  return { entries, source: "workspace", from: before.size ? from : -1, position: from + 1 };
}

export async function indexEntries(storage, { entries, ...checkpoint }) {
  // Only the final batch advances the cursor. Replaying earlier batches after
  // interruption is safe because every source record has a stable ID.
  let batch = [];
  for (const entry of entries) {
    if (batch.length === 100) {
      await storage.memory({ op: "index", entries: batch });
      batch = [];
    }
    if (entry.text) batch.push(entry);
  }
  await storage.memory({ op: "index", entries: batch, ...checkpoint });
}

export async function syncActivity(storage, state) {
  const progress = new Map((await storage.memory({ op: "progress" })).map(p => [p.source, p]));
  const position = state.memoryRevision || 0;
  if ((progress.get("workspace")?.position ?? -1) < position)
    await indexEntries(storage, { source: "workspace", position, entries: activity(state) });
  return progress;
}

export async function rememberCommitted(storage, delta) {
  if (!storage.memory || !delta) return;
  try {
    await indexEntries(storage, delta);
  } catch {
    // R2 (or the trace service) already committed. A read repairs the gap.
    console.warn(JSON.stringify({ event: "memory_index_deferred" }));
  }
}
