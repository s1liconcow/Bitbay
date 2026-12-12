import test from "node:test";
import assert from "node:assert/strict";
import { usageReport, sumUsage, recordProviderUsage } from "../public/usage.js";
import { issueActivity, runActivity } from "../public/activity.js";

test("usage preserves missing reports and separates estimated from reported spend", () => {
  const priced = usageReport({ usage: { prompt_tokens: 1000, completion_tokens: 100 } }, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
  assert.equal(priced.costUsd, 0.0005183);
  assert.equal(priced.estimated, true);
  const total = sumUsage([priced, usageReport({}, "unknown")]);
  assert.equal(total.inputTokens, 1000);
  assert.equal(total.missingTokens, 1);
  assert.equal(total.missingCost, 1);
  assert.equal(total.calls, 2);
  assert.equal(sumUsage([]).costUsd, null);
  assert.equal(usageReport({ usage: { input_tokens: -1, output_tokens: "2" }, total_cost_usd: NaN }).costUsd, null);
  const actual = usageReport({ usage: { input_tokens: 10, output_tokens: 5 }, total_cost_usd: 0 });
  assert.equal(actual.costUsd, 0);
  assert.equal(actual.estimated, false);
  assert.equal(usageReport({ usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 4, thoughtsTokenCount: 6 } }).outputTokens, 10);
});

test("cumulative provider usage survives duplicate, out-of-order and new-lease reports", () => {
  const task = {}, report = { inputTokens: 100, outputTokens: 20, costUsd: 0.02, calls: 1, models: ["model", "secret value"], reasoning: "private" };
  recordProviderUsage(task, report, "lease-one");
  recordProviderUsage(task, report, "lease-one");
  assert.equal(task.usage.costUsd, 0.02);
  recordProviderUsage(task, { ...report, inputTokens: 150, costUsd: 0.03, calls: 2 }, "lease-one");
  recordProviderUsage(task, report, "lease-one");
  assert.equal(task.usage.inputTokens, 150);
  assert.equal(task.usage.calls, 2);
  recordProviderUsage(task, report, "lease-two");
  assert.equal(task.usage.inputTokens, 250);
  assert.equal(task.usage.calls, 3);
  assert.equal(task.usage.costUsd, 0.05);
  assert.deepEqual(task.usage.models, ["model"]);
  assert.ok(!JSON.stringify(task).includes("private"));
});

test("work status distinguishes unassigned, waiting, active and stopped deliveries", () => {
  assert.equal(issueActivity({ stage: "Backlog" }, []).summary, "No agent run scheduled");
  assert.equal(issueActivity({ flow: { phase: "waiting" } }, []).summary, "Waiting for a repository");
  assert.match(runActivity({ status: "Queued", harness: "Codex CLI", executor: "local" }), /Waiting for a compatible Codex CLI/);
  assert.match(runActivity({ status: "Queued", waitingReason: "Waiting to retry" }), /retry/);
  assert.match(runActivity({ status: "Paused" }), /resume/);
  const run = { status: "Running", log: [{ text: "Checking tests" }] };
  assert.equal(issueActivity({}, [run]), run);
  assert.equal(runActivity(run), "Checking tests");
  assert.equal(issueActivity({ stage: "Done" }, []), null);
});
