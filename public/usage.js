// Numeric telemetry only. Never retain model responses, prompts or reasoning.
const number = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1e12 ? v : null;
const count = (v) => Number.isSafeInteger(v) ? number(v) : null;

// USD / million tokens. Published Workers AI list prices, checked 2026-12-12.
// https://developers.cloudflare.com/workers-ai/platform/pricing/
const prices = {
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast": [0.293, 2.253],
  "@cf/deepseek-ai/deepseek-v4.1-flash-1017": [0.300, 1.200, 0.006],
};
export function usageReport(result = {}, model = "") {
  const u = result.usage || result.usageMetadata || {},
    input = count(u.input_tokens ?? u.prompt_tokens ?? u.promptTokenCount),
    output = count(u.output_tokens ?? u.completion_tokens ??
      (u.candidatesTokenCount == null ? null : u.candidatesTokenCount + (u.thoughtsTokenCount || 0))),
    cached = count(u.input_tokens_details?.cached_tokens ?? u.prompt_tokens_details?.cached_tokens ?? u.cached_input_tokens ?? u.cachedContentTokenCount) || 0;
  let cost = number(result.total_cost_usd ?? u.cost_usd), estimated = false;
  const rate = prices[model];
  if (cost === null && input !== null && output !== null && rate) {
    cost = ((input - Math.min(input, cached)) * rate[0] + Math.min(input, cached) * (rate[2] ?? rate[0]) + output * rate[1]) / 1e6;
    estimated = true;
  }
  return {
    inputTokens: input, outputTokens: output, cachedInputTokens: cached,
    costUsd: cost, estimated, calls: 1,
    missingTokens: input === null || output === null ? 1 : 0,
    missingCost: cost === null ? 1 : 0,
    models: model ? [String(model).slice(0, 120)] : [],
  };
}
export function sumUsage(items) {
  const list = items.filter(Boolean);
  const sum = (key) => list.some((u) => number(u[key]) !== null)
    ? list.reduce((n, u) => n + (number(u[key]) || 0), 0) : null;
  return {
    inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"),
    cachedInputTokens: sum("cachedInputTokens"), costUsd: sum("costUsd"),
    calls: sum("calls") || 0, missingTokens: sum("missingTokens") || 0,
    missingCost: sum("missingCost") || 0,
    estimated: list.some((u) => u.estimated),
    models: [...new Set(list.flatMap((u) => u.models || []))].slice(0, 32),
  };
}
// Providers send cumulative totals for this lease. Replayed heartbeats and
// finish retries must not bill a task twice; a new lease adds a fresh total.
export function recordProviderUsage(target, raw, lease) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const report = {
    inputTokens: count(raw.inputTokens), outputTokens: count(raw.outputTokens),
    cachedInputTokens: count(raw.cachedInputTokens), costUsd: number(raw.costUsd),
    calls: count(raw.calls) || 1,
    missingTokens: count(raw.missingTokens) || 0, missingCost: count(raw.missingCost) || 0,
    estimated: raw.estimated === true,
    models: Array.isArray(raw.models) ? raw.models.filter((v) => typeof v === "string" && /^[@\w][\w.:/@-]{0,119}$/.test(v)).slice(0, 32) : [],
  };
  if (report.inputTokens === null || report.outputTokens === null) report.missingTokens = report.calls;
  if (report.costUsd === null) report.missingCost = report.calls;
  const prior = target.usageCheckpoint?.lease === lease ? target.usageCheckpoint.report : {};
  const next = { ...report }, delta = { ...report };
  for (const key of ["inputTokens", "outputTokens", "cachedInputTokens", "costUsd", "calls", "missingTokens", "missingCost"]) {
    next[key] = report[key] === null ? prior[key] ?? null : Math.max(report[key], prior[key] || 0);
    delta[key] = next[key] === null ? null : next[key] - (prior[key] || 0);
  }
  target.usage = sumUsage([target.usage, delta]);
  target.usageCheckpoint = { lease, report: next };
}
