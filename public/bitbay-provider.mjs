#!/usr/bin/env node
import { spawn } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  readdir,
  stat,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { createInterface } from "node:readline/promises";
import { Readable } from "node:stream";

const origin = new URL(
  process.env.BITBAY_URL || process.env.RELAYDECK_URL || "https://bitbay.dchalloner.workers.dev",
).origin;
if (
  !origin.startsWith("https://") &&
  !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)
)
  throw Error("Use HTTPS or loopback.");
let token = process.env.BITBAY_TOKEN || process.env.RELAYDECK_TOKEN;
if (!token) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    token = (await rl.question("Provider token: ")).trim();
  } finally {
    rl.close();
  }
}
if (!/^rdp\.[a-z0-9-]+\.[a-z0-9-]+\.[A-Za-z0-9_-]{43}$/.test(token || ""))
  throw Error("Invalid provider token.");
const tenant = token.split(".")[1],
  childEnv = { ...process.env };
for (const key of Object.keys(childEnv))
  if (key.startsWith("BITBAY_") || key.startsWith("RELAYDECK_") || key.startsWith("GIT_"))
    delete childEnv[key];
async function api(action, body) {
  const res = await fetch(origin + "/api/provider/" + action, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const value = await res.json();
  if (!res.ok)
    throw Object.assign(Error(value.error || "Provider request failed"), {
      status: res.status,
    });
  return value;
}
function execute(cmd, args, { cwd, env = childEnv, input = "", signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      signal,
    });
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (d) => (stdout = (stdout + d).slice(-1000000)));
    child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-16000)));
    child.on("error", reject);
    child.on("close", (c) =>
      c === 0
        ? resolve(stdout)
        : reject(
            Error(
              cmd +
                " exited with " +
                c +
                ". " +
                stderr
                  .replace(/(?:rd[pgr])\.[\w.-]+/g, "[credential]")
                  .slice(-1200),
            ),
          ),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
async function ollama(job, cwd, signal) {
  const url = new URL(process.env.OLLAMA_HOST || "http://127.0.0.1:11434");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    throw Error("Set OLLAMA_HOST to a loopback address.");
  const names = (await execute("git", ["ls-files", "-z"], { cwd }))
    .split("\0")
    .filter(Boolean);
  let context = "";
  for (const name of names.slice(0, 80)) {
    const file = path.join(cwd, name);
    if ((await realpath(file)).startsWith(cwd + path.sep)) {
      const bytes = await readFile(file);
      if (bytes.length < 24000 && !bytes.includes(0) && context.length < 65000)
        context += "\nFILE " + name + "\n" + bytes.toString();
    }
  }
  const schema = {
    type: "object",
    required: ["summary", "files"],
    properties: {
      summary: { type: "string" },
      files: {
        type: "array",
        items: {
          type: "object",
          required: ["path", "content"],
          properties: { path: { type: "string" }, content: { type: "string" } },
        },
      },
    },
  };
  const system =
    "You are implementing a real change. Emit complete file contents for every file you create or modify, including new paths that do not appear in the repository context. Only list changed files. Describe the files you actually return.";
  const task = [job.title, job.description, job.prompt]
    .filter(Boolean)
    .join("\n");
  const wanted = job.requiredFiles || [];
  const prompt =
    "Existing repository files for context:\n" +
    context +
    "\n\nRequested work:\n" +
    task +
    "\n\nRequired output paths: " +
    (wanted.join(", ") || "as specified in the task") +
    ". Return the implementation as a JSON object with summary and files, each with path and content.";
  const generate = async (instructions) => {
    const response = await fetch(new URL("/api/generate", url), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: process.env.OLLAMA_MODEL || "qwen2.5-coder:7b",
        stream: true,
        format: schema,
        system,
        prompt: instructions,
        options: { temperature: 0.15 },
      }),
      signal,
    });
    if (!response.ok) throw Error("Ollama failed: " + response.status);
    let generated = "";
    if (response.headers.get("Content-Type")?.includes("ndjson")) {
      const lines = createInterface({
        input: Readable.fromWeb(response.body),
        crlfDelay: Infinity,
      });
      let complete = false;
      for await (const line of lines) {
        if (!line.trim()) continue;
        const part = JSON.parse(line);
        if (part.error)
          throw Error(
            "Ollama generation failed: " + String(part.error).slice(0, 300),
          );
        generated += part.response || "";
        if (generated.length > 6500000)
          throw Error("Ollama output exceeds the file limit.");
        if (part.done) complete = true;
      }
      if (!complete)
        throw Error("Ollama disconnected before completing the response.");
    } else {
      generated = (await response.json()).response;
    }
    const result = JSON.parse(generated);
    if (!Array.isArray(result.files) || result.files.length > 30)
      throw Error("Invalid Ollama response.");
    return result;
  };
  let result = await generate(prompt);
  const missing = () =>
    wanted.filter(
      (name) =>
        !names.includes(name) && !result.files.some((f) => f.path === name),
    );
  if (missing().length) {
    result = await generate(
      prompt +
        "\nYour previous result omitted these new files: " +
        missing().join(", ") +
        ". Include their complete contents in this response.",
    );
    if (missing().length)
      throw Error(
        "The local model omitted required output files: " +
          missing().join(", ") +
          ".",
      );
  }
  for (const f of result.files) {
    if (
      typeof f.path !== "string" ||
      f.path.includes("\\") ||
      f.path
        .split("/")
        .some(
          (k) => !k || k === ".." || k === "." || k.toLowerCase() === ".git",
        ) ||
      typeof f.content !== "string" ||
      Buffer.byteLength(f.content) > 180000
    )
      throw Error("Invalid file from Ollama.");
    const file = path.join(cwd, f.path);
    let parent = cwd;
    for (const part of f.path.split("/").slice(0, -1)) {
      parent = path.join(parent, part);
      await mkdir(parent, { recursive: true });
      if ((await realpath(parent)) !== parent)
        throw Error("Refusing a symlink path.");
    }
    try {
      if ((await realpath(file)) !== file)
        throw Error("Refusing a symlink file.");
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    await writeFile(file, f.content);
  }
  return String(result.summary || "Changes are ready for review.");
}
async function uploadOutputs(cwd, job, signal) {
  const primary = path.join(cwd, ".bitbay", "artifacts");
  const legacy = path.join(cwd, ".relaydeck", "artifacts");
  const uploaded = [];
  let size = 0;
  async function visit(base, dir, depth) {
    if (depth > 12) throw Error("Artifact directory is too deep.");
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await visit(base, file, depth + 1);
        continue;
      }
      if (!entry.isFile() || (await realpath(file)) !== file) continue;
      const name = path.relative(base, file).split(path.sep).join("/"),
        info = await stat(file);
      if (uploaded.includes(name)) continue;
      size += info.size;
      if (
        uploaded.length >= 16 ||
        info.size > 20 * 1024 * 1024 ||
        size > 40 * 1024 * 1024
      )
        throw Error("Build artifacts exceed the workspace upload limits.");
      const url = new URL("/api/provider/artifact", origin);
      url.searchParams.set("run", job.id);
      url.searchParams.set("name", name);
      const response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "X-Run-Lease": job.lease,
          "Content-Type": "application/octet-stream",
        },
        body: await readFile(file),
        signal,
      });
      if (!response.ok)
        throw Error("Artifact upload failed: " + response.status);
      uploaded.push(name);
    }
  }
  for (const base of [primary, legacy]) {
    try {
      if ((await realpath(base)) !== base)
        throw Error("Artifact directory must be inside the checkout.");
      await visit(base, base, 0);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  return uploaded;
}
function adapterPath(role) {
  const executable =
    role === "deploy"
      ? (process.env.BITBAY_SHIP_COMMAND || process.env.RELAYDECK_SHIP_COMMAND)
      : (process.env.BITBAY_IMPACT_COMMAND || process.env.RELAYDECK_IMPACT_COMMAND);
  return executable && path.isAbsolute(executable) ? executable : null;
}
async function work(job) {
  const root = await mkdtemp(path.join(os.tmpdir(), "bitbay-")),
    cwd = path.join(root, "repo"),
    ctrl = new AbortController(),
    lease = { run: job.id, lease: job.lease };
  const known = new Map((job.steers || []).map((s) => [s.id, s])),
    applied = new Set();
  let turn = null,
    live = true;
  function receive(items = []) {
    let fresh = false;
    for (const item of items) {
      if (!known.has(item.id)) {
        known.set(item.id, item);
        fresh = true;
      }
    }
    if (fresh && job.role !== "deploy") turn?.abort();
  }
  const checkpoint = async (message) => {
    if (job.streamed && message) {
      const entry = { ...lease, id: crypto.randomUUID(), at: Date.now(), text: String(message).slice(0, 700) };
      for (let attempt = 0; ; attempt++) {
        try { await api("trace", entry); return; }
        catch (e) {
          if (attempt >= 2 || (e.status && e.status < 500 && e.status !== 429)) throw e;
          await pause(400 * (attempt + 1), null, { signal: ctrl.signal });
        }
      }
    }
    const v = await api("heartbeat", {
      ...lease,
      applied: [...applied],
      ...(message ? { message } : {}),
    });
    receive(v.instructions);
  };
  const heartbeat = (async () => {
    while (live) {
      try {
        await pause(4500, null, { signal: ctrl.signal });
        if (live) await checkpoint();
      } catch (e) {
        if (!live || ctrl.signal.aborted) return;
        if (e.status === 401 || e.status === 409) {
          ctrl.abort();
          turn?.abort();
          return;
        }
      }
    }
  })();
  const gitEnv = {
    ...childEnv,
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_0: "http.extraHeader",
    GIT_CONFIG_VALUE_0:
      "Authorization: Basic " +
      Buffer.from("bitbay:" + job.gitToken).toString("base64"),
    GIT_CONFIG_KEY_1: "core.hooksPath",
    GIT_CONFIG_VALUE_1: os.devNull,
    GIT_CONFIG_KEY_2: "credential.helper",
    GIT_CONFIG_VALUE_2: "",
    GIT_TERMINAL_PROMPT: "0",
  };
  const git = (args, network = false) =>
    execute("git", ["-c", "core.hooksPath=" + os.devNull, ...args], {
      cwd,
      env: network ? gitEnv : childEnv,
      signal: ctrl.signal,
    });
  async function finish(payload) {
    for (let n = 0; ; n++) {
      try {
        return await api("finish", {
          ...lease,
          ...payload,
          applied: [...applied],
        });
      } catch (e) {
        if ([401, 403, 409].includes(e.status) || n >= 3) throw e;
        await pause(1500 * (n + 1));
      }
    }
  }
  try {
    const url = origin + "/git/" + tenant + "/" + job.repo + ".git";
    await execute("git", ["clone", "--no-checkout", url, cwd], {
      env: gitEnv,
      signal: ctrl.signal,
    });
    await git(["checkout", "-B", job.branch, job.start || job.base]);
    await checkpoint(
      "Checked out " + (job.start || job.base).slice(0, 10) + ".",
    );
    while (!ctrl.signal.aborted) {
      const instructions = [...known.values()];
      for (const item of instructions) applied.add(item.id);
      turn = new AbortController();
      const signal = AbortSignal.any([ctrl.signal, turn.signal]);
      let summary = "",
        output = {};
      try {
        const prompt = [
          job.prompt,
          ...instructions.map(
            (x) => "Instruction from " + x.by + ": " + x.text,
          ),
        ]
          .filter(Boolean)
          .join("\n\n");
        if (job.role === "deploy" || job.role === "monitor") {
          const cmd = adapterPath(job.role);
          if (!cmd)
            throw Error(
              "Configure an absolute path to the release or impact adapter.",
            );
          const release = job.release,
            archive = path.join(root, "release.zip");
          if (job.role === "deploy") {
            const result = await fetch(
              origin +
                "/api/provider/release-archive?run=" +
                encodeURIComponent(job.id),
              {
                method: "POST",
                headers: {
                  Authorization: "Bearer " + token,
                  "X-Run-Lease": job.lease,
                },
                signal,
              },
            );
            if (!result.ok) throw Error("Unable to download reviewed release.");
            await writeFile(archive, Buffer.from(await result.arrayBuffer()));
          }
          await checkpoint(
            job.role === "deploy"
              ? "Invoking the deployment adapter for the approved commit."
              : "Collecting target impact metrics.",
          );
          const result = JSON.parse(
            await execute(cmd, [], {
              cwd,
              signal,
              input: JSON.stringify({
                release,
                repository: job.repo,
                checkout: cwd,
                archive: job.role === "deploy" ? archive : undefined,
                commit: job.start || job.base,
                idempotencyKey: release.id,
                instructions: instructions.map((x) => x.text),
              }),
            }),
          );
          output =
            job.role === "deploy"
              ? { deploymentId: result.deploymentId, url: result.url }
              : { healthy: result.healthy, metrics: result.metrics };
          summary = String(result.summary || "Adapter finished.");
        } else {
          const task = [
            job.title,
            job.description,
            prompt,
            "Implement the requested work in this checkout. Put shareable screenshots, binary builds or test reports in .bitbay/artifacts/. Leave Git changes for review.",
          ]
            .filter(Boolean)
            .join("\n\n");
          await checkpoint(
            "Starting " +
              job.harness +
              (instructions.length
                ? " with " + instructions.length + " steering instructions."
                : "."),
          );
          if (job.harness === "Codex CLI")
            summary = await execute(
              "codex",
              ["exec", "--sandbox", "workspace-write", "-"],
              { cwd, input: task, signal },
            );
          else if (job.harness === "Claude Code")
            summary = await execute(
              "claude",
              ["-p", "--permission-mode", "acceptEdits"],
              { cwd, input: task, signal },
            );
          else if (job.harness === "Ollama")
            summary = await ollama({ ...job, prompt: task }, cwd, signal);
          else throw Error("Unsupported harness.");
          await checkpoint("Collecting Git changes and build artifacts.");
          if (turn.signal.aborted) continue;
          await git([
            "add",
            "-A",
            "--",
            ".",
            ":(exclude).bitbay/artifacts/**",
            ":(exclude).relaydeck/artifacts/**",
          ]);
          if ((await git(["diff", "--cached", "--name-only"])).trim())
            await git([
              "-c",
              "user.name=Bitbay agent",
              "-c",
              "user.email=agent@bitbay.local",
              "commit",
              "-m",
              job.issue + " " + job.title,
            ]);
          const head = (await git(["rev-parse", "HEAD"])).trim();
          const checkCommand = process.env.BITBAY_CHECK_COMMAND || process.env.RELAYDECK_CHECK_COMMAND;
          if (checkCommand && job.role === "developer") {
            if (!path.isAbsolute(checkCommand))
              throw Error(
                "Configure an absolute path for BITBAY_CHECK_COMMAND.",
              );
            await checkpoint(
              "Running the configured acceptance check on " +
                head.slice(0, 10) +
                ".",
            );
            const result = JSON.parse(
              await execute(checkCommand, [], {
                cwd,
                input: JSON.stringify({
                  repository: job.repo,
                  issue: job.issue,
                  checkout: cwd,
                  commit: head,
                }),
                signal: AbortSignal.any([signal, AbortSignal.timeout(300000)]),
              }),
            );
            if (result?.skip !== true) {
              if (
                typeof result?.passed !== "boolean" ||
                typeof result.summary !== "string" ||
                !result.summary.trim()
              )
                throw Error(
                  "The acceptance check must return passed and a summary.",
                );
              output.check = {
                head,
                passed: result.passed,
                summary: result.summary.trim().slice(0, 1200),
              };
            }
          }
          const artifacts = await uploadOutputs(cwd, job, signal);
          if (head !== job.base)
            await git(["push", url, "HEAD:refs/heads/" + job.branch], true);
          if (artifacts.length)
            await checkpoint("Uploaded " + artifacts.join(", ") + ".");
        }
        if (turn.signal.aborted) continue;
        const result = await finish({
          ...output,
          summary: summary.trim().slice(-9000) || "Session completed.",
        });
        if (result.instructions?.length) {
          receive(result.instructions);
          continue;
        }
        console.log(job.issue, result.status);
        break;
      } catch (e) {
        if (turn.signal.aborted && !ctrl.signal.aborted) continue;
        throw e;
      } finally {
        turn = null;
      }
    }
  } catch (e) {
    if (!ctrl.signal.aborted)
      await finish({
        failed: true,
        summary: e.message
          .replace(/rd[pgr]\.[\w.-]+/g, "[credential]")
          .slice(0, 1500),
      });
  } finally {
    live = false;
    ctrl.abort();
    turn?.abort();
    await heartbeat;
    await rm(root, { recursive: true, force: true });
  }
}
console.log("Provider connected to " + origin + ". Waiting for work.");
while (true) {
  try {
    const { job } = await api("claim", {
      machine: os.hostname(),
      protocol: 3,
      deployCapable: !!(adapterPath("deploy") && adapterPath("monitor")),
    });
    if (job) await work(job);
    else await pause(5000);
  } catch (e) {
    console.error(e.message);
    if (e.status === 401 || e.status === 403) process.exit(1);
    await pause(7000);
  }
}
