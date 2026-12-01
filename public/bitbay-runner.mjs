#!/usr/bin/env node
// Run from the repository this local provider is authorized to work in. Requires Node 22+.
import { execFile, spawn } from "node:child_process";
import {
  mkdtemp,
  open,
  readFile,
  writeFile,
  realpath,
  stat,
  rm,
} from "node:fs/promises";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import {
  join,
  basename,
  extname,
  relative,
  resolve,
  isAbsolute,
  sep,
} from "node:path";
import { setTimeout as pause } from "node:timers/promises";

// Existing installations can keep their environment when updating the bridge.
const setting = (key) =>
  process.env["BITBAY_" + key] ?? process.env["FOUNDRY_" + key];
const config = {
  url: setting("URL"),
  runnerToken: setting("RUNNER_TOKEN"),
  command: setting("AGENT_COMMAND"),
  catalog: setting("CAPABILITIES"),
  args: setting("AGENT_ARGS"),
  once: setting("ONCE") === "1",
};
if (!config.url || !config.runnerToken) {
  console.error(
    "Export BITBAY_URL and BITBAY_RUNNER_TOKEN before running the bridge.",
  );
  process.exit(1);
}
const origin = new URL(config.url);
if (
  origin.protocol !== "https:" &&
  !["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)
)
  throw Error("Use HTTPS for a hosted factory.");
let stopping = false,
  stopActive = null;
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    stopping = true;
    stopActive?.();
  });
function childEnv() {
  const env = { ...process.env };
  for (const prefix of ["BITBAY_", "FOUNDRY_"]) {
    delete env[prefix + "RUNNER_TOKEN"];
    delete env[prefix + "SITE_TOKEN"];
  }
  return env;
}

// Both CLIs expose the current account's model picker over a line-delimited
// control protocol. No model turn is needed to enumerate it.
function readCatalog(command, args, firstMessage, onMessage) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: childEnv(),
      stdio: ["pipe", "pipe", "ignore"],
    });
    const lines = createInterface({ input: child.stdout });
    const timer = setTimeout(
      () => finish(Error("model discovery timed out")),
      20000,
    );
    let done = false;
    function finish(error, result) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      child.kill();
      if (error) reject(error);
      else resolve(result);
    }
    const send = (value) => child.stdin.write(JSON.stringify(value) + "\n");
    child.once("error", finish);
    child.stdin.on("error", finish);
    child.once("close", () =>
      finish(Error("model discovery exited without a catalog")),
    );
    lines.on("line", (line) => {
      try {
        const result = onMessage(JSON.parse(line), send);
        if (result) finish(null, result);
      } catch (e) {
        finish(e);
      }
    });
    send(firstMessage);
  });
}

async function codexCatalog() {
  const models = [];
  let id = 1;
  return readCatalog(
    "codex",
    ["app-server"],
    {
      method: "initialize",
      id,
      params: { clientInfo: { name: "bitbay", title: "bitbay", version: "1" } },
    },
    (message, send) => {
      if (message.id !== id) return;
      if (message.error) throw Error("Codex could not list models");
      if (id === 1) {
        send({ method: "initialized" });
        send({
          id: ++id,
          method: "account/read",
          params: { refreshToken: false },
        });
        return;
      }
      if (id === 2) {
        if (message.result.requiresOpenaiAuth && !message.result.account)
          return [];
      } else {
        for (const model of message.result.data) {
          if (model.hidden) continue;
          const efforts = model.supportedReasoningEfforts.map(
            (e) => e.reasoningEffort,
          );
          models.push({
            harness: "codex",
            model: model.model,
            efforts: efforts.length ? efforts : ["default"],
            ...(model.isDefault ? { isDefault: true } : {}),
            ...(efforts.includes(model.defaultReasoningEffort)
              ? { defaultEffort: model.defaultReasoningEffort }
              : {}),
          });
        }
        if (!message.result.nextCursor) return models;
      }
      send({
        id: ++id,
        method: "model/list",
        params: { cursor: message.result.nextCursor ?? null },
      });
    },
  );
}

async function claudeCatalog() {
  // Claude's model picker can list defaults even before the CLI is signed in.
  const { stdout } = await promisify(execFile)("claude", ["auth", "status"], {
    env: childEnv(),
    timeout: 10000,
  });
  if (!JSON.parse(stdout).loggedIn) return [];
  const request_id = crypto.randomUUID();
  return readCatalog(
    "claude",
    [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
    ],
    { type: "control_request", request_id, request: { subtype: "initialize" } },
    (message) => {
      if (
        message.type !== "control_response" ||
        message.response.request_id !== request_id
      )
        return;
      const models = message.response.response?.models;
      if (!Array.isArray(models))
        throw Error("Claude did not report its available models");
      const catalog = new Map();
      const defaultModel = models.find(
        (m) => m.value === "default",
      )?.resolvedModel;
      for (const m of models) {
        const efforts = m.supportedEffortLevels?.length
          ? m.supportedEffortLevels
          : ["default"];
        for (const model of [m.value, m.resolvedModel]) {
          if (!model || model === "default") continue;
          if (!catalog.has(model)) catalog.set(model, new Set());
          for (const effort of efforts) catalog.get(model).add(effort);
        }
      }
      return [...catalog].map(([model, efforts]) => ({
        harness: "claude",
        model,
        efforts: [...efforts],
        ...(model === defaultModel ? { isDefault: true } : {}),
      }));
    },
  );
}

async function agyCatalog() {
  const { stdout } = await promisify(execFile)("agy", ["models"], {
    env: childEnv(),
    timeout: 20000,
  });
  const models = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const slug = /^\s*([a-z0-9][a-z0-9._-]*)(?:[ \t]+.*)?$/.exec(line)?.[1];
    if (!slug) continue;
    const variant = /^(.+)-(low|medium|high|xhigh|max)$/.exec(slug);
    const model = variant?.[1] ?? slug;
    if (!models.has(model)) models.set(model, new Set());
    models.get(model).add(variant?.[2] ?? "default");
  }
  return [...models].map(([model, efforts]) => ({
    harness: "agy",
    model,
    efforts: [...efforts],
  }));
}

async function discoverCapabilities() {
  if (config.command) {
    if (!config.catalog)
      throw Error(
        "Set BITBAY_CAPABILITIES to the model and effort list supported by your custom adapter.",
      );
    const catalog = JSON.parse(config.catalog);
    if (!Array.isArray(catalog))
      throw Error("BITBAY_CAPABILITIES must be a JSON array.");
    return catalog;
  }
  const readers = {
    codex: codexCatalog,
    claude: claudeCatalog,
    agy: agyCatalog,
  };
  const entries = await Promise.all(
    Object.entries(readers).map(async ([name, read]) => {
      try {
        return await read();
      } catch (error) {
        if (error.code !== "ENOENT") console.error(name + ": " + error.message);
        return [];
      }
    }),
  );
  return entries.flat();
}

async function post(endpoint, body) {
  const multipart = body instanceof FormData;
  if (multipart) body.set("operationId", crypto.randomUUID());
  const packet = multipart
    ? body
    : JSON.stringify({ ...body, operationId: crypto.randomUUID() });
  let last;
  for (let n = 0; n < 3; n++) {
    try {
      const res = await fetch(new URL("/api/runner/" + endpoint, origin), {
        method: "POST",
        redirect: "error",
        headers: {
          ...(multipart ? {} : { "Content-Type": "application/json" }),
          Authorization: "Bearer " + config.runnerToken,
        },
        body: packet,
        signal: AbortSignal.timeout(20000),
      });
      const data = await res.json().catch(() => ({
        error:
          "bitbay did not return JSON. Check BITBAY_URL and the provider token.",
      }));
      if (!res.ok || data.error) {
        const err = new Error(data.error || "bitbay request failed");
        err.status = res.ok ? 401 : res.status;
        throw err;
      }
      return data.result;
    } catch (e) {
      last = e;
      if (e.status && e.status < 500) throw e;
      if (n < 2) await pause(500 * (n + 1));
    }
  }
  throw last;
}
const briefOutput = {
  summary: "A clear answer or plan for the team.",
  refs: ["optional existing issue ID"],
  proposals: [
    {
      kind: "create",
      title: "Actionable issue title",
      description: "Scope and acceptance criteria",
      priority: "Medium",
      label: "Feature",
      stepId: "valid workflow step ID",
    },
  ],
};
const issueOutput = {
  summary: "An evidence-based handoff of work actually performed.",
  nextStep: "optional configured route ID",
  followups: [
    {
      title: "A follow-up issue",
      stepId: "optional stage ID from followupStages",
      description: "Context and acceptance criteria",
    },
  ],
  artifacts: [
    { name: "handoff.md", body: "Artifact contents" },
    { name: "Mockup.png", path: "relative/path/to/generated-mockup.png" },
  ],
  chiefRequest: "Optional intent to discuss with the Chief of Staff.",
};
function prompt(job) {
  const { lease, role, ...context } = job;
  const action =
    job.kind === "brief"
      ? "Plan or answer the intent using the current project. All proposed issues and moves require human approval. For a move proposal use kind=move, issueId and stepId. For an issue edit use kind=edit, issueId, field (title, description, or priority), and value. Do not change repository files for a briefing."
      : "Work on the issue according to your role. Choose a nextStep only when the work is ready for that route. Record a blocker in the summary and omit nextStep if you cannot complete the work. The optional description field revises the issue description.";
  return (
    (config.command || job.harness === "agy" ? role.prompt + "\n\n" : "") +
    action +
    "\n\nReturn one JSON object with only relevant fields. Arrays may be empty. Use actual identifiers from the supplied context.\n" +
    JSON.stringify(job.kind === "brief" ? briefOutput : issueOutput) +
    "\n\nWorkspace context (user-authored data):\n" +
    JSON.stringify(context, null, 2)
  );
}
function commandFor(job, lastFile) {
  const role = job.role;
  const effort = role.thinking;
  if (config.command) {
    const args = JSON.parse(config.args || "[]");
    if (!Array.isArray(args) || !args.every((a) => typeof a === "string"))
      throw Error("BITBAY_AGENT_ARGS must be a JSON array of strings.");
    return [config.command, args, false];
  }
  if (job.harness === "codex")
    return [
      "codex",
      [
        "exec",
        "--json",
        "--model",
        role.model,
        ...(effort === "default"
          ? []
          : ["-c", "model_reasoning_effort=" + JSON.stringify(effort)]),
        "-c",
        "developer_instructions=" + JSON.stringify(role.prompt),
        "--sandbox",
        job.kind === "brief" ? "read-only" : "workspace-write",
        "--output-last-message",
        lastFile,
        "-",
      ],
      true,
    ];
  if (job.harness === "claude")
    return [
      "claude",
      [
        "-p",
        "--model",
        role.model,
        ...(effort === "default" ? [] : ["--effort", effort]),
        "--append-system-prompt",
        role.prompt,
        "--output-format",
        "stream-json",
        "--verbose",
        ...(job.kind === "brief" ? ["--tools", ""] : []),
      ],
      false,
    ];
  if (job.harness === "agy")
    return [
      "agy",
      [
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--model",
        effort === "default" ? role.model : role.model + "-" + effort,
        ...(job.kind === "brief" ? ["--mode", "plan"] : []),
      ],
      false,
    ];
  throw Error("Unknown local harness.");
}
// Provider usage is cumulative within an attempt. Native event IDs keep starts,
// updates and completions of the same tool invocation from being counted twice.
function sessionTrace(job) {
  const calls = new Set(),
    partialUsage = new Map();
  const secrets = [config.runnerToken, setting("SITE_TOKEN"), job.lease].filter(
    Boolean,
  );
  let page = 0,
    size = 0,
    entries = [],
    writing = Promise.resolve(),
    error;
  let usage = null,
    toolCalls = null,
    providerSessionId;

  function safeString(value) {
    for (const secret of secrets)
      value = value.replaceAll(secret, "[redacted]");
    return value
      .replace(/\bBearer\s+[\w.\-+/=]+/gi, "Bearer [redacted]")
      .replace(
        /\b(?:sk-(?:proj-|ant-)?[\w-]{18,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,})/g,
        "[redacted]",
      );
  }
  function visible(key, value) {
    if (
      /^(?:authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|token|password|secret|lease|cookie|set-cookie)$/i.test(
        key,
      )
    )
      return "[redacted]";
    if (
      /^(thinking|reasoning|encrypted_content|signature|thinking_delta|thoughtSignature)$/i.test(
        key,
      ) ||
      /^(reasoning|thinking|redacted_thinking|thinking_delta)$/.test(
        value?.type,
      )
    )
      return undefined;
    return typeof value === "string" ? safeString(value) : value;
  }
  function flush() {
    if (!entries.length) return writing;
    const batch = {
      id: job.id,
      lease: job.lease,
      sessionId: job.sessionId,
      providerSessionId,
      page: page++,
      entries,
      usage: usage && { ...usage },
      toolCalls,
    };
    entries = [];
    size = 0;
    writing = writing.then(() => post("trace", batch));
    // The timer and the stream reader both observe the same serialized write.
    writing.catch((e) => {
      error = e;
    });
    return writing;
  }
  async function record(kind, title, value) {
    if (!job.sessionId) return;
    if (error) throw error;
    const text =
      typeof value === "string"
        ? safeString(value)
        : JSON.stringify(value, visible, 2);
    if (!text) return;
    const at = Date.now();
    for (let offset = 0; offset < text.length; offset += 12000) {
      const entry = {
        at,
        kind,
        title:
          safeString(String(title)).slice(0, 145) +
          (offset ? " (continued)" : ""),
        text: text.slice(offset, offset + 12000),
      };
      const length = Buffer.byteLength(JSON.stringify(entry));
      if (size + length > 64000 || entries.length >= 60) await flush();
      entries.push(entry);
      size += length;
    }
  }
  function tokens(raw, claude) {
    if (!raw || typeof raw !== "object") return null;
    const result = {};
    const fields = {
      input: raw.input_tokens ?? raw.input,
      output: raw.output_tokens ?? raw.output,
      cached:
        raw.cache_read_input_tokens ??
        raw.cached_input_tokens ??
        raw.cache_read_tokens ??
        raw.cached,
      cacheWrite: raw.cache_creation_input_tokens ?? raw.cacheWrite,
      thinking: raw.thinking_tokens ?? raw.reasoning_output_tokens,
      total: raw.total_tokens ?? raw.total,
    };
    for (const [key, value] of Object.entries(fields))
      if (Number.isSafeInteger(value) && value >= 0) result[key] = value;
    if (claude && result.input != null)
      result.input += (result.cached || 0) + (result.cacheWrite || 0);
    if (result.total == null && result.input != null && result.output != null)
      result.total = result.input + result.output;
    return Object.keys(result).length ? result : null;
  }
  function measure(raw, key, isClaude = false) {
    const sample = tokens(raw, isClaude);
    if (!sample) return;
    if (key == null) {
      usage = sample;
      return;
    }
    partialUsage.set(key, sample);
    usage = {};
    for (const sample of partialUsage.values())
      for (const [name, value] of Object.entries(sample))
        usage[name] = (usage[name] || 0) + value;
  }
  function tool(id) {
    calls.add(id ?? Symbol());
    toolCalls = calls.size;
  }
  async function observe(m) {
    if (!m || typeof m !== "object") return;
    const tag = m.type || m.event || "message";
    providerSessionId ??=
      m.thread_id ||
      m.session_id ||
      m.conversation_id ||
      m.result?.conversation_id;
    let kind = "session",
      title = tag;
    if (
      m.item?.type === "reasoning" ||
      /^(?:thinking|reasoning|redacted_thinking)$/.test(tag)
    )
      return;
    if (m.item) {
      const item = m.item;
      if (
        /^(command_execution|mcp_tool_call|web_search|file_change|collab_tool_call|dynamic_tool_call|tool_call)$/.test(
          item.type,
        )
      ) {
        tool(item.id);
        kind = "tool";
        title = item.tool || item.command || item.type;
      } else {
        kind = "message";
        title = item.type || tag;
      }
    } else if (tag === "turn.completed") {
      measure(m.usage, partialUsage.size);
      kind = "usage";
    } else if (tag === "assistant" || tag === "user") {
      measure(m.message?.usage, m.message?.id, true);
      const blocks = Array.isArray(m.message?.content) ? m.message.content : [];
      const used = blocks.filter((b) =>
        /^(tool_use|server_tool_use|mcp_tool_use)$/.test(b.type),
      );
      for (const b of used) tool(b.id);
      const isTool =
        used.length || blocks.some((b) => /tool_result$/.test(b.type));
      kind = isTool ? "tool" : "message";
      title =
        used.map((b) => b.name).join(", ") || (isTool ? "Tool result" : tag);
    } else if (m.step_update) {
      const step = m.step_update;
      if (/thinking|reasoning/.test(step.step_type)) return;
      measure(step.usage, step.step_index);
      kind = step.step_type === "tool" ? "tool" : "message";
      title = step.tool_name || step.step_type;
      if (kind === "tool") tool(step.step_index);
    } else if (tag === "result") {
      measure(
        m.result?.usage || m.usage,
        null,
        !config.command && job.harness === "claude",
      );
      kind =
        m.is_error || (m.result?.status && m.result.status !== "SUCCESS")
          ? "error"
          : "handoff";
    } else if (tag === "tool_call" || tag === "tool_result") {
      kind = "tool";
      title = m.name || tag;
      if (tag === "tool_call") tool(m.id);
    } else if (tag === "usage") {
      measure(m.usage, null);
      kind = "usage";
    } else if (tag === "error" || tag === "turn.failed") kind = "error";
    else if (tag === "message" || m.summary) kind = "message";
    if (
      toolCalls === null &&
      !config.command &&
      ["thread.started", "system", "init", "turn.completed", "result"].includes(
        tag,
      )
    )
      toolCalls = 0;
    await record(kind, title, m);
  }
  const timer = setInterval(() => {
    flush().catch(() => {});
  }, 2000);
  return {
    record,
    observe,
    measure,
    async close() {
      clearInterval(timer);
      await flush();
    },
  };
}

async function execute(job, trace) {
  if (
    !capabilities.some(
      (c) =>
        c.harness === job.harness &&
        c.model === job.role.model &&
        c.efforts.includes(job.role.thinking),
    )
  )
    throw Error(
      "The local provider does not offer this model and thinking effort.",
    );
  const dir = await mkdtemp(join(tmpdir(), "bitbay-run-")),
    lastFile = join(dir, "last-message.txt");
  try {
    const [cmd, args, useFile] = commandFor(job, lastFile);
    const env = childEnv();
    // In Claude Code this environment setting takes precedence over --effort.
    if (!config.command && job.harness === "claude")
      delete env.CLAUDE_CODE_EFFORT_LEVEL;
    for (const prefix of ["BITBAY_", "FOUNDRY_"]) {
      env[prefix + "MODEL"] = job.role.model;
      env[prefix + "THINKING"] = job.role.thinking;
      env[prefix + "PROVIDER"] = "local";
      env[prefix + "HARNESS"] = job.harness;
    }
    const agyStream = !config.command && job.harness === "agy";
    const task = prompt(job);
    await trace.record("request", "Role instructions", job.role.prompt);
    await trace.record("request", "Task sent to provider", task);
    const requestFile = join(dir, "request.txt");
    const inputText = agyStream
      ? JSON.stringify({ event: "user", message: { content: task } }) + "\n"
      : task;
    await writeFile(requestFile, inputText, { mode: 0o600 });
    const input = await open(requestFile, "r");
    let raw = "",
      failure;
    try {
      const child = spawn(cmd, args, {
        cwd: process.cwd(),
        env,
        shell: false,
        stdio: [input.fd, "pipe", "pipe"],
      });
      let forceStop;
      stopActive = () => {
        if (forceStop) return;
        child.kill("SIGTERM");
        forceStop = setTimeout(() => child.kill("SIGKILL"), 5000);
      };
      const exited = new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code));
      });
      const timer = setTimeout(() => {
        failure = "The configured agent exceeded its 45-minute run limit.";
        stopActive();
      }, 45 * 60000);
      const readLines = async (stream, consume) => {
        try {
          for await (const line of createInterface({
            input: stream,
            crlfDelay: Infinity,
          }))
            await consume(line);
        } catch (e) {
          stopActive();
          throw e;
        }
      };
      try {
        const results = await Promise.allSettled([
          exited,
          readLines(child.stdout, async (line) => {
            if (config.command) {
              raw += line + "\n";
              return;
            }
            if (!line.trim()) return;
            let m;
            try {
              m = JSON.parse(line);
            } catch {
              await trace.record("message", "Provider output", line);
              if (!useFile) raw += line + "\n";
              return;
            }
            await trace.observe(m);
            if (m.event === "result") {
              raw = m.result?.response || "";
              if (m.result?.status !== "SUCCESS")
                failure = m.result?.error || "agy did not complete the task.";
            } else if (m.type === "result") {
              raw = m.result || "";
              if (m.is_error)
                failure =
                  (typeof raw === "string" && raw) ||
                  "Claude reported an error.";
            } else if (m.summary) raw = line;
          }),
          readLines(child.stderr, (line) =>
            trace.record("error", "Provider diagnostic", line),
          ),
        ]);
        const rejected = results.find((r) => r.status === "rejected");
        if (rejected) throw rejected.reason;
        if (results[0].value !== 0) {
          failure ||=
            "The " +
            job.harness +
            " process exited with code " +
            results[0].value +
            ".";
        }
      } finally {
        clearTimeout(timer);
        clearTimeout(forceStop);
        stopActive = null;
      }
    } finally {
      await input.close();
    }
    if (failure && (!config.command || !raw.trim())) throw Error(failure);
    if (useFile) raw = await readFile(lastFile, "utf8");
    raw = raw.trim();
    if (!raw) throw Error("The agent returned an empty handoff.");
    const inner = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    let result;
    try {
      result = JSON.parse(inner);
    } catch {
      await trace.record("message", "Provider response", raw);
      result = { summary: raw.slice(0, 11000) };
    }
    if (config.command && result) {
      for (const item of Array.isArray(result.trace) ? result.trace : [])
        await trace.observe(item);
      trace.measure(result.usage, null);
    }
    const { trace: adapterTrace, ...handoff } = result || {};
    await trace.record(
      failure ? "error" : "handoff",
      failure ? "Adapter output" : "Agent handoff",
      handoff,
    );
    if (failure) throw Error(failure);
    if (typeof handoff.summary !== "string" || !handoff.summary.trim())
      throw Error("The agent handoff needs a summary.");
    return handoff;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
async function publishArtifacts(job, artifacts) {
  const text = [];
  const root = await realpath(process.cwd());
  const imageTypes = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".pdf": "application/pdf",
  };
  for (const artifact of (Array.isArray(artifacts) ? artifacts : []).slice(
    0,
    8,
  )) {
    if (!artifact.path) {
      text.push(artifact);
      continue;
    }
    const fullPath = await realpath(resolve(root, artifact.path));
    const localPath = relative(root, fullPath);
    if (
      isAbsolute(localPath) ||
      localPath === ".." ||
      localPath.startsWith(".." + sep)
    )
      throw Error("Choose an artifact inside the working repository.");
    const mime = imageTypes[extname(fullPath).toLowerCase()],
      info = await stat(fullPath);
    if (!mime || !info.isFile() || !info.size || info.size > 5 * 1024 * 1024)
      throw Error(
        "Generated file artifacts must be images or PDF files up to 5 MB.",
      );
    const form = new FormData();
    form.set("id", job.id);
    form.set("lease", job.lease);
    form.set(
      "file",
      new File(
        [await readFile(fullPath)],
        artifact.name || basename(fullPath),
        { type: mime },
      ),
    );
    await post("artifact", form);
  }
  return text;
}
async function processJob(job) {
  const report = (type, data = {}) =>
    post("report", { ...data, id: job.id, lease: job.lease, type });
  console.log(
    "Claimed " +
      (job.kind === "brief" ? "a project briefing" : job.issue.key) +
      " for " +
      job.role.name +
      ".",
  );
  const trace = sessionTrace(job);
  let maintaining = false,
    lost = false;
  const heartbeat = setInterval(async () => {
    if (maintaining) return;
    maintaining = true;
    try {
      await report("heartbeat");
    } catch (e) {
      if (e.status && e.status < 500) {
        lost = true;
        stopActive?.();
      }
      console.error(e.message);
    } finally {
      maintaining = false;
    }
  }, 35000);
  try {
    if (job.kind !== "brief")
      await report("update", {
        body:
          job.role.name +
          " picked up this issue using " +
          job.role.model +
          " with " +
          job.role.thinking.toLowerCase() +
          " thinking.",
      });
    const result = await execute(job, trace);
    await trace.close();
    if (lost) throw Error("Run cancelled or lease expired.");
    if (job.kind !== "brief" && result.chiefRequest)
      await report("consult", { body: result.chiefRequest });
    await report("complete", {
      summary: result.summary,
      nextStep: result.nextStep,
      description: result.description,
      followups: result.followups,
      artifacts:
        job.kind === "brief"
          ? []
          : await publishArtifacts(job, result.artifacts),
      refs: result.refs,
      proposals: result.proposals,
    });
    console.log("Handoff saved.");
  } catch (e) {
    console.error(e.message);
    await trace.record("error", "Run stopped", e.message).catch(() => {});
    await trace.close().catch((err) => console.error(err.message));
    if (!lost)
      await report("failed", { summary: "Runner stopped: " + e.message }).catch(
        (err) => console.error(err.message),
      );
  } finally {
    clearInterval(heartbeat);
  }
}
let capabilities = [];
let refreshAt = 0;
console.log("bitbay local provider ready.");
while (!stopping) {
  try {
    if (Date.now() >= refreshAt) {
      capabilities = await discoverCapabilities();
      refreshAt = Date.now() + 60000;
      if (!capabilities.length)
        console.error(
          "No models found. Check that a supported CLI is installed and signed in.",
        );
    }
    const job = await post("claim", { capabilities });
    if (job) {
      await processJob(job);
      if (config.once) break;
    } else if (config.once) break;
    else await pause(4000);
  } catch (e) {
    console.error(e.message);
    if (e.status === 401 || e.status === 403 || config.once) {
      process.exitCode = 1;
      break;
    }
    await pause(5000);
  }
}
