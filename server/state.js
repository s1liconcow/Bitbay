import { memoryHeads, memoryDelta, rememberCommitted } from "./memory-index.js";
import { restoreLegacyTemplates } from "./legacy-templates.js";
import { blankState, demoState } from "./seed.js";
import { roleTemplate, templateRoster } from "../public/templates.js";
import { defaultLanes } from "../public/workflow.js";
import { dmVisible, channelName, chiefId } from "./chat.js";
import { Problem } from "./domain.js";
import { brandingSettings } from "../public/branding.js";
import { readLegacyState } from "./legacy-state.js";
import { stageSkillLibrary } from "./skill-library.js";
import { hasRole } from "../public/permissions.js";
const key = "workspace.json";
export async function readState(storage) {
  const object = await storage.get(key);
  // A read leaves the prior board intact. The first edit creates the new
  // workspace object with the same conditional write used for empty boards.
  const state = object
    ? restoreLegacyTemplates(await new Response(object.body).json())
    : storage.demo
      ? demoState(storage.demoTime)
      : (await readLegacyState(storage)) ?? blankState();
  const publishSkills = await stageSkillLibrary(storage, state);
  state.agentTemplates = templateRoster(state);
  return { state, etag: object?.etag ?? null, publishSkills };
}
export async function transact(storage, receipt, fn) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const { state, etag, publishSkills } = await readState(storage);
    if (receipt) {
      const prior = state.receipts.find((r) => r.id === receipt);
      if (prior) return { state, result: prior.result };
    }
    const before = memoryHeads(state);
    const result = await fn(state);
    if (result === undefined) return { state, result: null };
    if (receipt) {
      state.receipts.unshift({ id: receipt, result });
      state.receipts = state.receipts.slice(0, 120);
    }
    const delta = memoryDelta(state, before);
    await publishSkills?.();
    const saved = await storage.put(key, JSON.stringify(state), {
      contentType: "application/json",
      ...(etag ? { ifMatch: etag } : { ifNoneMatch: "*" }),
    });
    if (saved) {
      await rememberCommitted(storage, delta);
      return { state, result };
    }
  }
  throw new Problem("The workspace changed. Please retry.", 409);
}
export function event(state, type, actor, action, detail, ref, target) {
  state.events.unshift({
    id: crypto.randomUUID(),
    at: Date.now(),
    type,
    actor,
    action,
    detail,
    ref,
    target,
  });
  state.events = state.events.slice(0, 1200);
}
export const activeLease = (run, at = Date.now()) =>
  run.status === "Running" && run.expires > at;

// Checkouts and JSON-only turns share the machine's capacity. Derive it from
// leases so a cancelled review or a crashed provider cannot strand a slot.
export function providerSessions(s, provider, now, channels) {
  const sessions = s.runs
    .filter(r => r.provider === provider.id &&
      (provider.sample ? r.status === "Running" : activeLease(r, now)))
    .map(r => ({ run: r.id }));
  for (const w of s.work || []) {
    if (w.planner?.provider !== provider.id || w.status !== "queued" ||
        !(w.planner.expires > now && w.notBefore > now)) continue;
    if (w.kind === "session") {
      if (s.runs.some(r => r.id === w.run && r.dispatch === w.dispatch && r.status === "Running"))
        sessions.push({ run: w.run });
    } else if (!channels || channels.has(w.channel)) {
      sessions.push(w.kind === "chief" ? { run: w.key } : { thread: w.thread, name: w.template.name });
    }
  }
  return sessions;
}

export function publicState(s, user, people = [], hostedModel) {
  const chief = roleTemplate(s, "chief");
  const channels = s.channels.filter((c) => dmVisible(c, user));
  const ids = new Set(channels.map((c) => c.id));
  const messages = s.messages.filter((m) => ids.has(m.channel));
  const prefs = s.chatPrefs?.[user?.id] || { saved: [], read: {}, stars: [] };
  const ownPreferences = {
    saved: prefs.saved,
    read: prefs.read,
    stars: prefs.stars,
  };

  return {
    workspace: s.workspace,
    agentTemplates: templateRoster(s),
    ...(hostedModel ? { hostedModel } : {}),
    branding: brandingSettings(s.branding),
    channels: channels.map((c) => ({
      ...c,
      name: channelName(c, user, people),
      ...(c.kind !== "dm"
        ? { chief: { id: chiefId(c.id), name: chief.name } }
        : {}),
    })),
    people,
    prefs: ownPreferences,
    lanes: s.lanes || defaultLanes,
    chiefActivity: (s.work || [])
      .filter(
        (w) =>
          w.kind === "chief" &&
          ids.has(w.channel) &&
          ["queued", "working", "failed"].includes(w.status),
      )
      .map(({ key, channel, thread, status, message, error, planner, log }) => ({
        key,
        channel,
        thread,
        status: planner?.expires > Date.now() ? "working" : status,
        message,
        error,
        progress: log?.at(-1)?.text,
      })),
    deliveries: (s.work || [])
      .filter(
        (w) =>
          w.kind === "slack" && w.status === "failed" && ids.has(w.channel),
      )
      .map(({ key, message, error, connection, op }) => ({
        key,
        message,
        error,
        connection,
        op,
      })),
    messages,
    issues: s.issues,
    releases: s.releases || [],
    chiefSessions: (s.work || [])
      .filter((w) => w.kind === "chief" && ids.has(w.channel))
      .map((w) => ({
        id: w.key,
        role: "chief",
        ...(w.sample && { sample: true }),
        channel: w.channel,
        thread: w.thread,
        message: w.message,
        prompt: messages.find(m => m.id === w.message && !m.deleted)?.body,
        harness:
          !w.template || w.template.harness === "Hosted"
            ? "Hosted AI"
            : w.template.harness,
        runtime: w.runtime,
        usage: w.usage,
        artifacts: w.artifacts || [],
        started: w.started,
        completed: w.completed,
        updated: w.updated,
        waiting: !!w.planner && !(w.planner.expires > Date.now()),
        waitingReason: w.status === "queued" && w.error ? "Waiting to retry · " + w.error : undefined,
        template: w.template,
        status: {
          queued: w.planner?.expires > Date.now() ? "Running" : "Queued",
          working: w.until && w.until < Date.now() ? "Queued" : "Running",
          done: "Completed",
          failed: "Failed",
        }[w.status],
        created: w.at,
        steers: (w.steers || []).map((note) => ({
          ...note,
          applied: (s.work || []).find(
            (next) =>
              next.kind === "chief" &&
              next.message === note.turn &&
              ["working", "done"].includes(next.status),
          )?.at,
        })),
        summary: w.error || s.messages.find((m) => m.jobKey === w.key)?.body,
        log: w.log?.length ? [{ at: w.at, text: "Received a channel request." }, ...w.log] : [
          { at: w.at, text: "Received a channel request." },
          ...(w.planner
            ? [
                {
                  at: w.planner.claimed || w.at,
                  text:
                    w.planner.expires > Date.now()
                      ? "Planning on " + w.runtime.provider + "."
                      : "Waiting for a compatible " +
                        w.template.harness +
                        " provider.",
                },
              ]
            : []),
          ...(w.results || []).map((r) => ({
            at: w.at,
            text: r.type + (r.value?.id ? " · " + r.value.id : ""),
          })),
        ],
      }))
      .reverse(),
    events: s.events,
    integrations: (s.integrations || []).filter(
      c => c.kind !== "email" || hasRole(user, "admin"),
    ).map(
      ({ secret, bot, historyAuth, cursors, profiles, ...config }) => ({
        ...config,
        twoWay: !!bot,
        hasThreadHistory: !!historyAuth,
      }),
    ),
    repos: s.repos.map(({ keys, ...r }) => r),
    providers: s.providers.map(({ hash, pairing, ...p }) => ({
      ...p,
      ...(pairing && { awaitingPairing: true }),
      sessions: providerSessions(s, p, Date.now(), ids),
    })),
    runs: s.runs.map(({ lease, finishedLease, expires, usageCheckpoint, ...r }) => {
      const job = s.work?.find((w) => w.kind === "session" && w.run === r.id && w.dispatch === r.dispatch);
      const retrying = job?.status === "queued" && job.error;
      const waiting = job?.planner && !(job.planner.expires > Date.now());
      return {
        ...r,
        ...(retrying ? { waitingReason: "Waiting to retry · " + job.error } : {}),
        status: r.status === "Running" && (waiting || retrying || (expires && expires < Date.now()) || (job?.status === "working" && job.until < Date.now())) ? "Queued" : r.status,
      };
    }),
  };
}
