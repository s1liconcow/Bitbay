import { transact } from "./state.js";
import { logRun } from "./delivery.js";
import { sumUsage, usageReport } from "../public/usage.js";

export function instrumentWork(ctx, storage, job, changed) {
  const target = (s) => job.kind === "session"
    ? s.runs.find((r) => r.id === job.run)
    : s.work.find((w) => w.key === job.key);
  const notify = async () => {
    try { await changed(); } catch { /* Polling remains available. */ }
  };
  const progress = async (text, runtime) => {
    await transact(storage, null, (s) => {
      const w = s.work.find((w) => w.key === job.key), r = target(s);
      if (!r || w?.owner !== job.owner || w.status !== "working" ||
        (job.kind === "session" && r.dispatch !== job.dispatch)) return;
      logRun(r, text);
      r.updated = Date.now();
      if (runtime) r.runtime = { ...r.runtime, ...runtime };
      return {};
    });
    await notify();
  };
  return {
    ...ctx, progress, notify,
    ...(ctx.ai ? { ai: { async run(model, input) {
      await progress("Requesting a model response.", {
        model, provider: ctx.hostedModel ? "Vertex AI" : "Cloudflare Workers AI",
      });
      const result = await ctx.ai.run(model, input);
      const report = usageReport(result, model);
      await transact(storage, "usage:" + crypto.randomUUID(), (s) => {
        const r = target(s);
        if (!r) return;
        r.usage = sumUsage([r.usage, report]);
        return {};
      });
      await progress("Model response received. Processing the result.");
      return result;
    } } } : {}),
  };
}
