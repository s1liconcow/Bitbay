#!/usr/bin/env node
// Run from the repository this profile is authorized to work in. Requires Node 22+.
import { spawn } from "node:child_process";
import {
  mkdtemp,
  open,
  readFile,
  writeFile,
  realpath,
  stat,
  rm,
} from "node:fs/promises";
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
  siteToken: setting("SITE_TOKEN"),
  command: setting("AGENT_COMMAND"),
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
  active = null;
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    stopping = true;
    active?.kill("SIGTERM");
  });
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
          ...(config.siteToken
            ? {
                "OAI-Sites-Authorization": "Bearer " + config.siteToken,
              }
            : {}),
        },
        body: packet,
        signal: AbortSignal.timeout(20000),
      });
      const data = await res.json().catch(() => ({
        error:
          "The Site did not return JSON. Check the Site URL and its service token.",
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
  const { lease: ignored, ...context } = job;
  const action =
    job.kind === "brief"
      ? "Plan or answer the intent using the current project. All proposed issues and moves require human approval. For a move proposal use kind=move, issueId and stepId. For an issue edit use kind=edit, issueId, field (title, description, or priority), and value. Do not change repository files for a briefing."
      : "Work on the issue according to your profile. Choose a nextStep only when the work is ready for that route. Record a blocker in the summary and omit nextStep if you cannot complete the work. The optional description field revises the issue description.";
  return (
    job.profile.prompt +
    "\n\n" +
    action +
    "\n\nReturn one JSON object with only relevant fields. Arrays may be empty. Use actual identifiers from the supplied context.\n" +
    JSON.stringify(job.kind === "brief" ? briefOutput : issueOutput) +
    "\n\nWorkspace context (user-authored data):\n" +
    JSON.stringify(context, null, 2)
  );
}
function commandFor(job, lastFile) {
  const p = job.profile,
    effort = p.thinking === "Standard" ? "medium" : p.thinking.toLowerCase();
  if (config.command) {
    const args = JSON.parse(config.args || "[]");
    if (!Array.isArray(args) || !args.every((a) => typeof a === "string"))
      throw Error("BITBAY_AGENT_ARGS must be a JSON array of strings.");
    return [config.command, args, false];
  }
  if (p.provider === "Codex")
    return [
      "codex",
      [
        "exec",
        "--model",
        p.model,
        "-c",
        "model_reasoning_effort=" + JSON.stringify(effort),
        "--sandbox",
        job.kind === "brief" ? "read-only" : "workspace-write",
        "--output-last-message",
        lastFile,
        "-",
      ],
      true,
    ];
  if (p.provider === "Claude")
    return [
      "claude",
      [
        "-p",
        "--model",
        p.model,
        "--effort",
        effort,
        "--output-format",
        "text",
        ...(job.kind === "brief" ? ["--tools", ""] : []),
      ],
      false,
    ];
  throw Error(
    "Set BITBAY_AGENT_COMMAND to your Antigravity adapter executable. It must accept the work request on stdin and return JSON on stdout.",
  );
}
async function execute(job) {
  const dir = await mkdtemp(join(tmpdir(), "bitbay-run-")),
    lastFile = join(dir, "last-message.txt");
  try {
    const [cmd, args, useFile] = commandFor(job, lastFile);
    const env = { ...process.env };
    for (const prefix of ["BITBAY_", "FOUNDRY_"]) {
      env[prefix + "MODEL"] = job.profile.model;
      env[prefix + "THINKING"] = job.profile.thinking;
      env[prefix + "PROVIDER"] = job.profile.provider;
      delete env[prefix + "RUNNER_TOKEN"];
      delete env[prefix + "SITE_TOKEN"];
    }
    const requestFile = join(dir, "request.txt"),
      outputFile = join(dir, "response.txt");
    await writeFile(requestFile, prompt(job), { mode: 0o600 });
    const input = await open(requestFile, "r"),
      output = await open(outputFile, "w", 0o600);
    try {
      await new Promise((resolve, reject) => {
        const child = spawn(cmd, args, {
          cwd: process.cwd(),
          env,
          shell: false,
          stdio: [input.fd, output.fd, "inherit"],
        });
        active = child;
        const timer = setTimeout(() => {
          child.kill("SIGTERM");
          reject(
            Error("The configured agent exceeded its 45-minute run limit."),
          );
        }, 45 * 60000);
        child.on("error", (e) => {
          clearTimeout(timer);
          active = null;
          reject(e);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          active = null;
          code === 0
            ? resolve()
            : reject(
                Error(
                  "The " +
                    job.profile.provider +
                    " process exited with code " +
                    code +
                    ".",
                ),
              );
        });
      });
    } finally {
      await input.close();
      await output.close();
    }
    const raw = (
      await readFile(useFile ? lastFile : outputFile, "utf8")
    ).trim();
    if (!raw) throw Error("The agent returned an empty handoff.");
    const inner = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    let result;
    try {
      result = JSON.parse(inner);
    } catch {
      result = { summary: raw.slice(0, 11000) };
    }
    if (!result || typeof result.summary !== "string" || !result.summary.trim())
      throw Error("The agent handoff needs a summary.");
    return result;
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
      job.profile.name +
      ".",
  );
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
        active?.kill("SIGTERM");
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
          job.profile.name +
          " picked up this issue using " +
          job.profile.model +
          " with " +
          job.profile.thinking.toLowerCase() +
          " thinking.",
      });
    const result = await execute(job);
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
    if (!lost)
      await report("failed", { summary: "Runner stopped: " + e.message }).catch(
        (err) => console.error(err.message),
      );
  } finally {
    clearInterval(heartbeat);
  }
}
console.log("bitbay bridge ready. Waiting for queued work.");
while (!stopping) {
  try {
    const job = await post("claim", {});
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
