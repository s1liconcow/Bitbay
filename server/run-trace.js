import { rememberCommitted, traceEntry } from "./memory-index.js";
import { Buffer } from "node:buffer";
import { byId, check, Problem } from "./domain.js";
import { readState } from "./state.js";
import { verifyProviderSession } from "./operations.js";

const chunk = 64 * 1024;
export function traceEnabled(env, tenant) {
  return !!(
    env.TRACE_URL &&
    env.TRACE_TOKEN &&
    !tenant.demo &&
    (!env.TRACE_WORKSPACE || env.TRACE_WORKSPACE === tenant.workspaceId)
  );
}
async function upstream(env, tenant, run, method, headers, body) {
  const url = new URL(
    "/v1/objects/runs/" +
      encodeURIComponent(tenant.workspaceId) +
      "/" +
      encodeURIComponent(run),
    env.TRACE_URL,
  );
  const send = env.traceFetch || fetch;
  try {
    return await send(url, {
      method,
      headers: { Authorization: "Bearer " + env.TRACE_TOKEN, ...headers },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(16000),
    });
  } catch {
    throw new Problem("The run log service is unavailable.", 503);
  }
}
export async function appendTrace(env, tenant, cred, b) {
  check(traceEnabled(env, tenant), "Run streaming is unavailable.", 503);
  const { state } = await readState(tenant);
  const r = verifyProviderSession(state, cred, b.run, b.lease);
  check(r.streamed, "This run uses workspace activity.", 409);
  check(
    typeof b.id === "string" &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(b.id) &&
      Number.isSafeInteger(b.at) &&
      b.at > 0 &&
      typeof b.text === "string" &&
      b.text.length > 0 &&
      b.text.length <= 700,
    "Invalid log entry.",
  );
  const line = JSON.stringify({ id: b.id, at: b.at, text: b.text }) + "\n";
  const res = await upstream(
    env,
    tenant,
    r.id,
    "POST",
    { "Idempotency-Key": b.id, "Content-Type": "application/x-ndjson" },
    line,
  );
  if (!res.ok)
    throw new Problem(
      "The run log did not accept this entry.",
      res.status === 409 ? 409 : 503,
    );
  await res.body?.cancel();
  if (!r.channel || state.channels.some(c => c.id === r.channel && c.kind !== "dm"))
    await rememberCommitted(tenant, { entries: [traceEntry(r, b)] });
  return { recorded: true };
}
export async function readTrace(env, tenant, run, cursor) {
  check(traceEnabled(env, tenant), "Run streaming is unavailable.", 503);
  const { state } = await readState(tenant);
  const r = byId(state.runs, run, "Agent run");
  check(r.streamed, "This run uses workspace activity.", 404);
  return readTracePage(env, tenant, run, cursor);
}
export async function readTracePage(env, tenant, run, cursor) {
  check(/^\d{1,15}$/.test(cursor), "Invalid run log cursor.");
  const start = Number(cursor),
    empty = { entries: [], next: start, more: false };
  const res = await upstream(env, tenant, run, "GET", {
    Range: `bytes=${start}-${start + chunk - 1}`,
  });
  if (res.status === 404 || res.status === 416) {
    await res.body?.cancel();
    return empty;
  }
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
    res.headers.get("Content-Range") || "",
  );
  if (
    res.status !== 206 ||
    !range ||
    Number(range[1]) !== start ||
    Number(range[2]) - start >= chunk
  ) {
    await res.body?.cancel();
    throw new Problem("Could not read the run log page.", 503);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  const end = bytes.lastIndexOf(10) + 1;
  check(
    bytes.length === Number(range[2]) - start + 1 && end > 0,
    "Invalid run log page.",
    502,
  );
  const entries = bytes
    .subarray(0, end - 1)
    .toString("utf8")
    .split("\n")
    .map((line) => JSON.parse(line));
  return { entries, next: start + end, more: start + end < Number(range[3]) };
}
