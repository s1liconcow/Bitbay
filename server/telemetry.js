import { publicText } from "./memory-index.js";
import { Problem } from "./domain.js";
import { transact } from "./state.js";
import { logRun } from "./delivery.js";
import { sumUsage, usageReport } from "../public/usage.js";

// Only Responses API summary events are user-visible. Keep streamed output
// text private until the caller has parsed and validated the structured answer.
async function responseStream(stream, show) {
  let buffer = "", answer = "", pending = "", sent = false, last = 0, completed;
  const flush = async () => {
    if (pending.trim()) {
      await show(pending);
      sent = true;
      last = Date.now();
    }
    pending = "";
  };
  for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    if (buffer.length + answer.length > 4_000_000)
      throw new Problem("The model response was too large.", 502);
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop();
    for (const frame of frames) {
      const data = frame.split(/\r?\n/).filter(l => l.startsWith("data:"))
        .map(l => l.slice(5).trimStart()).join("\n");
      if (!data || data === "[DONE]") continue;
      const e = JSON.parse(data);
      switch (e.type) {
        case "response.reasoning_summary_text.delta":
          if (typeof e.delta === "string") pending += e.delta;
          if (pending.length >= 1200 || (Date.now() - last >= 1200 && /[.!?\n]\s*$/.test(pending))) await flush();
          break;
        case "response.reasoning_summary_text.done":
          if (!pending && !sent && typeof e.text === "string") pending = e.text;
          await flush();
          break;
        case "response.output_text.delta":
          answer += e.delta || "";
          break;
        case "response.completed":
          completed = e.response;
          break;
        case "error":
        case "response.failed":
        case "response.incomplete":
          throw new Problem("The model response was interrupted.", 503);
        default:
          if (typeof e.response === "string") answer += e.response;
      }
    }
  }
  await flush();
  return { result: completed || { response: answer }, sent };
}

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
      const show = async text => {
        const safe = publicText(text);
        if (safe) await progress("Reasoning summary · " + safe);
      };
      let result = await ctx.ai.run(model, input), sent = false;
      if (result?.getReader) ({ result, sent } = await responseStream(result, show));
      if (!sent && Array.isArray(result?.output)) {
        for (const item of result.output) {
          if (item.type !== "reasoning" || !Array.isArray(item.summary)) continue;
          for (const part of item.summary)
            if (part.type === "summary_text" && typeof part.text === "string") await show(part.text);
        }
      }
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
