import { executeSession } from "./session-worker.js";
import { handleAddress } from "./address.js";
import { agentName } from "../public/team.js";
import { roleTemplate } from "../public/templates.js";
import { markFailure, flowPost, logRun, revision } from "./delivery.js";
import { recordMessage } from "./chat.js";
import { check, Problem } from "./domain.js";
import { readState, transact } from "./state.js";
import { runChief, byIdJob, postChiefResult } from "./chief.js";
import { deliverSlack } from "./slack.js";
import { botToken, historyToken } from "./integrations.js";
import { appStorage, tenantStorage } from "./tenants.js";
import { workspaceClosed } from "./auth-store.js";
import { instrumentWork } from "./telemetry.js";
export function appContext(env) {
  return {
    storage: appStorage(env),
    origin: env.ORIGIN || "http://localhost:3000",
    emailSecret: env.AUTH_SECRET || env.BITBAY_AUTH_SECRET,
    ai: env.AI,
    trace: env.TRACE_URL ? env : null,
    hostedModel: env.HOSTED_MODEL,
    browser: env.BROWSER,
    slackFetch: env.slackFetch,
    cloudflareFetch: env.cloudflareFetch,
    oauthFetch: env.oauthFetch,
    sendMail:
      env.EMAIL &&
      ((msg) =>
        env.EMAIL.send({
          from: { email: env.SENDER, name: "Bitbay" },
          ...msg,
        })),
  };
}
export function signal(env, storage) {
  return env.LIVE?.getByName(storage.workspaceId).changed();
}
// An operator can redeliver an old label failure through the private queue.
// Accept no replacement actions or credentials. runChief rechecks membership
// and uses the saved repo result and the original issue command receipt.
function canResumeIssue(s, job, retry) {
  if (
    !retry ||
    job.kind !== "chief" ||
    job.error !== "Choose a valid label." ||
    !job.completed ||
    job.completed !== retry.failedAt ||
    job.resumedAtIndex ||
    job.plans?.length !== 1 ||
    job.results?.length !== 1
  )
    return false;
  const { actions } = job.plans[0];
  const [created] = job.results;
  return (
    actions.length === 2 &&
    actions[0].type === "repo.create" &&
    created.type === "repo.create" &&
    created.value?.id === retry.repo &&
    actions[1].type === "issue.create" &&
    actions[1].args.repo === "$repo" &&
    s.repos.some((r) => r.id === retry.repo && !r.skillLibrary) &&
    s.messages.some((m) => m.id === job.message && !m.deleted) &&
    !s.runs.some((r) => r.repo === retry.repo) &&
    !s.issues.some((i) => i.source === job.message || i.flow?.repo === retry.repo)
  );
}
export async function performWork(env, storage, key, options = {}) {
  const owner = crypto.randomUUID(),
    now = Date.now();
  const { result: j } = await transact(storage, null, (s) => {
    const work = s.work || [],
      i = work.findIndex((j) => j.key === key);
    if (i < 0) return;
    const j = work[i];
    if (j.status === "done") return;
    if (j.status === "failed") {
      if (!canResumeIssue(s, j, options.retryIssue)) return;
      if (work.some((w) => w.kind === "chief" && w.channel === j.channel && w.status === "working"))
        throw new Problem("A channel request is running.", 409);
      j.resumedAtIndex = j.results.length;
      delete j.completed;
      delete j.error;
      logRun(j, "Resuming issue creation in the existing repository.");
    }
    if (j.notBefore > now) {
      if (j.planner) return;
      const e = new Problem("Scheduled check is not due.", 409);
      e.retryAfter = Math.ceil((j.notBefore - now) / 1000);
      throw e;
    }
    if (j.status === "working" && j.until > now)
      throw new Problem("Work is already leased.", 409);
    if (
      work
        .slice(0, i)
        .some(
          (x) =>
            x.kind === j.kind &&
            x.channel === j.channel &&
            x.status !== "done" &&
            x.status !== "failed" &&
            !(x.planner && x.kind !== "chief") &&
            (j.kind !== "slack" ||
              (![
                "history",
                "replies",
                "describe",
                "discover",
                "profile",
              ].includes(x.op) &&
                ![
                  "history",
                  "replies",
                  "describe",
                  "discover",
                  "profile",
                ].includes(j.op))),
        )
    )
      throw new Problem("An earlier channel request is running.", 409);
    j.status = "working";
    j.started ||= now;
    j.owner = owner;
    j.until = now + (j.kind === "session" ? 300000 : 110000);
    j.attempt = (j.attempt || 0) + 1;
    return { ...j };
  });
  if (!j) return;
  const guard = (w) =>
      check(
        w.owner === owner && w.status === "working",
        "Work lease has changed.",
        409,
      ),
    ctx = instrumentWork({ ...appContext(env), ...options }, storage, j, () => signal(env, storage));
  try {
    await ctx.progress(j.attempt > 1 ? "Retrying background work." : "Starting background work.");
    let turn;
    if (j.kind === "chief")
      turn = await runChief(ctx, storage, j, guard);
    else if (j.kind === "session")
      turn = await executeSession(ctx, storage, j, guard);
    else if (j.kind === "address")
      turn = await handleAddress(ctx, storage, j, guard);
    else {
      const { state } = await readState(storage),
        connection = state.integrations?.find((c) => c.id === j.connection);
      if (connection?.bot)
        await deliverSlack(
          ctx,
          storage,
          j,
          botToken(ctx, storage, connection),
          historyToken(ctx, storage, connection),
        );
    }
    if (turn?.planner) {
      // Release the queue lease between model turns. A provider response
      // wakes this job, and the delayed delivery bounds offline waits.
      await transact(storage, null, (s) => {
        const w = byIdJob(s, key);
        guard(w);
        const run = w.kind === "session" && s.runs.find((r) => r.id === w.run);
        if (run && (run.dispatch !== w.dispatch || run.status !== "Running")) {
          w.status = "done";
          return {};
        }
        w.template ||= run ? run.template : roleTemplate(s, w.role);
        if (run) w.steerCount = turn.steerCount;
        w.planner = turn.planner;
        w.status = "queued";
        w.notBefore = Date.now() + 600000;
        w.attempt = 0;
        logRun(run || w, "Waiting for a compatible " + w.template.harness + " provider.");
        delete w.enqueued;
        delete w.owner;
        delete w.until;
        return {};
      });
      return;
    }
    await transact(storage, null, (s) => {
      const w = byIdJob(s, key);
      guard(w);
      w.status = "done";
      w.completed = Date.now();
      delete w.error;
      logRun(w, "Background work completed.");
      delete w.owner;
      delete w.plans;
      delete w.planner;
      delete w.plannerResult;
      if (w.results)
        w.results = w.results.map((r) => ({
          ...r,
          value:
            r.value?.private || r.type === "agent.delegate"
              ? r.value
              : { id: r.value?.id },
        }));
      return {};
    });
  } catch (e) {
    const retry =
      (e.status === 429 || e.status >= 500 || !(e instanceof Problem)) &&
      j.attempt < (j.kind === "slack" && e.status === 429 ? 18 : 4);
    const detail =
      e instanceof Problem
        ? e.message
        : "The provider could not finish this request.";
    if (!retry && j.kind === "chief") {
      const effects = (
        byIdJob((await readState(storage)).state, key).results || []
      ).filter((r) => r.value?.id);
      const prior = effects.map((r) => r.type + " " + r.value.id).join(", ");
      await postChiefResult(
        storage,
        j,
        (prior ? "Completed " + prior + ".\n" : "") + detail,
        [],
        guard,
      );
    }
    await transact(storage, null, (s) => {
      const w = byIdJob(s, key);
      guard(w);
      if (!retry && j.kind === "session") {
        const r = s.runs.find(
          (r) => r.id === j.run && r.dispatch === j.dispatch,
        );
        markFailure(s, r, detail);
      }
      if (!retry && j.kind === "address") {
        recordMessage(
          s,
          { id: "agent:chief", name: agentName("chief", s), agent: "chief" },
          { channel: j.channel, parent: j.thread, body: detail },
          crypto.randomUUID(),
        );
      }
      w.status = retry ? "queued" : "failed";
      if (!retry) {
        delete w.planner;
        delete w.plannerResult;
      }
      w.error = detail;
      if (!retry) w.completed = Date.now();
      logRun(w, retry ? "Provider request failed. Waiting to retry." : detail);
      delete w.owner;
      delete w.until;
      return {};
    });
    if (retry) throw e;
  } finally {
    await ctx.notify();
  }
}
export async function wake(env, storage, context, options = {}) {
  const { state } = await readState(storage),
    now = Date.now(),
    jobs = (state.work || []).filter(
      (w) => w.status === "queued" || (w.status === "working" && w.until < now),
    );
  if (!jobs.length) return;
  if (env.WORK) {
    // Mark dispatches only after the broker has accepted them. A retry can safely deliver a duplicate.
    const firstChief = new Set();
    const ready = jobs
      .filter((w) => {
        if (w.kind !== "chief") return true;
        if (firstChief.has(w.channel)) return false;
        firstChief.add(w.channel);
        return true;
      })
      .filter(
        (w) =>
          !w.enqueued || Math.max(w.enqueued, w.notBefore || 0) < now - 120000,
      )
      .slice(0, 40);
    if (ready.length) {
      await env.WORK.sendBatch(
        ready.map((w) => ({
          body: { tenant: storage.workspaceId, key: w.key },
          ...(w.notBefore > now
            ? {
                delaySeconds: Math.min(
                  43200,
                  Math.ceil((w.notBefore - now) / 1000),
                ),
              }
            : {}),
        })),
      );
      const scheduled = new Map(ready.map((w) => [w.key, w.notBefore]));
      await transact(storage, null, (s) => {
        for (const w of s.work || [])
          if (scheduled.has(w.key) && scheduled.get(w.key) === w.notBefore)
            w.enqueued = now;
        return {};
      });
    }
  } else {
    const local = async () => {
      const attempted = new Set();
      let pending = jobs.filter((w) => !(w.notBefore > Date.now()));
      for (let round = 0; round < 8 && pending.length; round++) {
        for (const w of pending) {
          if (await workspaceClosed(appStorage(env), storage.workspaceId)) return;
          attempted.add(w.key);
          try {
            await performWork(env, storage, w.key, options);
          } catch (e) {
            if (e.status !== 409)
              console.warn(
                JSON.stringify({ event: "job_retry", kind: w.kind }),
              );
          }
        }
        pending = ((await readState(storage)).state.work || []).filter(
          (w) =>
            w.status === "queued" &&
            !(w.notBefore > Date.now()) &&
            !attempted.has(w.key),
        );
      }
    };
    if (context?.waitUntil) context.waitUntil(local());
    else await local();
  }
}
// A private queue request can retry a failed push. Start a revision because
// claiming the old run again would clear its artifacts. Check the attempt and
// advance the cycle in the same conditional write so redelivery is harmless.
function retryPush(storage, id, retry) {
  return transact(storage, null, (s) => {
    const run = s.runs.find((r) => r.id === id);
    if (
      run?.role !== "developer" ||
      run.executor !== "local" ||
      run.status !== "Failed" ||
      !run.completed || run.completed !== retry.failedAt ||
      !run.summary?.includes("RPC failed; HTTP 400") ||
      !run.artifacts?.length ||
      !run.base || run.base !== retry.base || run.head ||
      !s.providers.some((p) => p.id === run.provider && p.protocol >= 5)
    ) return;
    const issue = s.issues.find((i) => i.id === run.issue);
    const flow = issue?.flow;
    const repo = s.repos.find((r) => r.id === run.repo);
    if (
      flow?.phase !== "blocked" ||
      flow.builder !== id || flow.cycle !== run.cycle || flow.candidate ||
      flow.routing?.builderIdentity?.harness !== run.harness ||
      flow.repo !== run.repo || repo?.refs.main !== run.base ||
      repo.refs[run.branch] ||
      s.runs.some((r) =>
        r.issue === run.issue && r.cycle === run.cycle &&
        ["Queued", "Running", "Paused"].includes(r.status),
      )
    ) return;
    const next = revision(s, issue, { name: "Bitbay" }, {
      cycle: run.cycle,
      text: "Recover the work from " + id + " after its Git push failed. " +
        "Use the Bitbay CLI to list and download that run's saved artifacts. " +
        "Verify their checksums, restore the deliverable, document how to run it and retest. " +
        "Include the saved artifacts in .bitbay/artifacts/ for review. Leave the Git push to the provider.",
    });
    s.runs.find((r) => r.id === next.id).targetProvider = run.provider;
    return next;
  });
}
export async function dispatchWork(env, { tenant, key, retryPush: push, retryIssue }) {
  const root = appStorage(env), storage = tenantStorage(root, tenant);
  if (await workspaceClosed(root, tenant)) return;
  if (push) await retryPush(storage, key, push);
  else await performWork(env, storage, key, { retryIssue });
  await wake(env, storage);
  await signal(env, storage);
}
export async function consume(batch, env) {
  await Promise.all(
    batch.messages.map(async (message) => {
      try {
        await dispatchWork(env, message.body);
        message.ack();
      } catch (e) {
        const delay =
          e.retryAfter ||
          (e.status === 409 ? 5 : Math.min(90, 2 ** (message.attempts || 1)));
        message.retry({ delaySeconds: delay });
      }
    }),
  );
}
