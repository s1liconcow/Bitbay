import { restoreLegacyTemplates } from "./legacy-templates.js";
import { blankState, demoState } from "./seed.js";
import { templateRoster } from "../public/templates.js";
import { defaultLanes } from "../public/workflow.js";
import { dmVisible, channelName, chiefId } from "./chat.js";
import { Problem } from "./domain.js";
import { brandingSettings } from "../public/branding.js";
import { readLegacyState } from "./legacy-state.js";
const key = "workspace.json";
export async function readState(storage) {
  const object = await storage.get(key);
  if (object)
    return { state: restoreLegacyTemplates(await new Response(object.body).json()), etag: object.etag };
  // A read leaves the prior board intact. The first edit creates the new
  // workspace object with the same conditional write used for empty boards.
  return {
    state: storage.demo
      ? demoState(storage.demoTime)
      : (await readLegacyState(storage)) ?? blankState(),
    etag: null,
  };
}
export async function transact(storage, receipt, fn) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const { state, etag } = await readState(storage);
    if (receipt) {
      const prior = state.receipts.find((r) => r.id === receipt);
      if (prior) return { state, result: prior.result };
    }
    const result = await fn(state);
    if (result === undefined) return { state, result: null };
    if (receipt) {
      state.receipts.unshift({ id: receipt, result });
      state.receipts = state.receipts.slice(0, 120);
    }
    const saved = await storage.put(key, JSON.stringify(state), {
      contentType: "application/json",
      ...(etag ? { ifMatch: etag } : { ifNoneMatch: "*" }),
    });
    if (saved) return { state, result };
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
export function publicState(s, user, people = [], hostedModel) {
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
        ? { chief: { id: chiefId(c.id), name: "Chief of Staff" } }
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
      .map(({ key, channel, thread, status, message, error }) => ({
        key,
        channel,
        thread,
        status,
        message,
        error,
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
        channel: w.channel,
        thread: w.thread,
        message: w.message,
        harness:
          !w.template || w.template.harness === "Hosted"
            ? "Hosted AI"
            : w.template.harness,
        runtime: w.runtime,
        template: w.template,
        status: {
          queued: w.planner?.expires > Date.now() ? "Running" : "Queued",
          working: "Running",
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
        log: [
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
    integrations: (s.integrations || []).map(
      ({ secret, bot, historyAuth, cursors, profiles, ...config }) => ({
        ...config,
        twoWay: !!bot,
        hasThreadHistory: !!historyAuth,
      }),
    ),
    repos: s.repos.map(({ keys, ...r }) => r),
    providers: s.providers.map(({ hash, ...p }) => p),
    runs: s.runs.map(({ lease, finishedLease, expires, ...r }) => ({
      ...r,
      status:
        r.status === "Running" && expires && expires < Date.now()
          ? "Queued"
          : r.status,
    })),
  };
}
