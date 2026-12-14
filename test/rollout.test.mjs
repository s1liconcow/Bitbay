import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registry, runRollout } from "../cli/rollout/run.mjs";
import { connectTarget } from "../cli/rollout/transports.mjs";

const archive = Buffer.from("approved bytes");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const base = {
  repo: "shop", name: "production", platform: "Linux", steps: [10, 50, 100], rollback: true,
  ssh: { host: "production", program: "/opt/ship" },
};
function setup(raw = base, bytes = archive) {
  const { local, targets: [rollout] } = registry({ targets: [raw] }, "token");
  const release = { repo: "shop", id: "rel-a0e7173c-643", head: "a".repeat(40),
    rollout, sha: digest(bytes), size: bytes.length };
  const job = { id: "run-1", role: "deploy", repo: release.repo, head: release.head, release };
  const calls = [], saved = [];
  const options = {
    archive: async () => bytes, heartbeat: async (_, cp) => { if (cp) saved.push(cp); },
    signal: new AbortController().signal,
    connect: async () => ({
      async call(op, input) {
        calls.push([op, input.percent]);
        if (op === "stage") return { deploymentId: "v2" };
        if (op === "rollback") return { deploymentId: "v1" };
        if (op === "check") return { ...input, healthy: input.percent !== 10 };
      },
      async close() {},
    }),
  };
  return { job, calls, saved, options, run: () => runRollout(job, local, options) };
}

test("the release registry rejects ambiguous destinations, unsafe commands and incomplete traffic plans", () => {
  for (const change of [
    { ssh: { ...base.ssh, host: "-oProxyCommand=other" } },
    { ssh: { ...base.ssh, program: "/bin/other;id" } },
    { steps: [0, 100] }, { steps: [50, 25, 100] }, { steps: [1, 5] }, { steps: [10.5, 100] },
    { soakSeconds: -1 }, { mcp: { url: "https://example.org" } },
    { url: "https://secret@example.org" }, { url: "https://example.org/?token=bad" },
    { ssh: undefined, mcp: { url: "http://remote.example.org" } },
  ]) assert.throws(() => setup({ ...base, ...change }));
  const t = setup().job.release.rollout;
  assert.ok(!JSON.stringify(t).includes("/opt/ship"));
  assert.notEqual(t.id, setup({ ...base, ssh: { ...base.ssh, host: "elsewhere" } }).job.release.rollout.id);
});

test("unhealthy canary stops traffic, restores and verifies the previous version", async () => {
  const f = setup();
  assert.equal((await f.run()).rolledBack, true);
  assert.deepEqual(f.calls, [["stage", 0], ["check", 0], ["promote", 10], ["check", 10],
    ["rollback", 10], ["check", 100]]);
  const manual = setup({ ...base, rollback: false });
  assert.equal((await manual.run()).failed, true);
  assert.deepEqual(manual.calls.at(-1), ["check", 10]);
  const bad = setup();
  const adapter = await bad.options.connect();
  bad.options.connect = async () => ({ ...adapter, call: (op, input) => op === "rollback"
    ? { deploymentId: "v2" } : adapter.call(op, input) });
  assert.equal((await bad.run()).rolledBack, undefined);
});

test("a resumed rollout rechecks the saved step, and a stale version, wrong ZIP or lost lease stops promotion", async () => {
  const f = setup();
  f.job.checkpoint = { deploymentId: "v2", index: 1 };
  assert.equal((await f.run()).deploymentId, "v2");
  assert.deepEqual(f.calls, [["check", 50], ["promote", 100], ["check", 100]]);
  const bad = setup();
  bad.options.archive = async () => Buffer.from("changed");
  assert.equal((await bad.run()).failed, true);
  assert.deepEqual(bad.calls, []);
  const stale = setup();
  stale.job.checkpoint = f.job.checkpoint;
  stale.options.connect = async () => ({
    call: async () => ({ deploymentId: "v3", healthy: true, percent: 50 }), close: async () => {},
  });
  assert.equal((await stale.run()).failed, true);
  const lost = setup();
  const controller = new AbortController();
  lost.options.signal = controller.signal;
  lost.options.heartbeat = async (_, cp) => { if (cp) controller.abort(); };
  await assert.rejects(lost.run(), { name: "AbortError" });
  assert.deepEqual(lost.calls, [["stage", 0]]);
});

test("stdio MCP maps a provider-managed release and refuses missing tools before staging", async () => {
  const source = `
    import {createInterface} from "node:readline";
    for await (const line of createInterface({input:process.stdin})) {
      const {method,id,params} = JSON.parse(line);
      if (id == null) continue;
      const result = method === "initialize" ? {protocolVersion:params.protocolVersion,
        capabilities:{tools:{}},serverInfo:{name:"test",version:"1"}} :
        method === "tools/list" ? {tools:["ship","state"].map(name=>({name,inputSchema:{type:"object"}}))} :
        {content:[{type:"text",text:JSON.stringify({deploymentId:"stable",healthy:true})}]};
      console.log(JSON.stringify({jsonrpc:"2.0",result,id}));
    }`;
  const target = { platform: "Fly.io", name: "shop", repo: "shop", steps: [],
    mcp: { command: process.execPath, args: ["--input-type=module", "-e", source] },
    tools: {
      stage: { name: "ship", arguments: { commit: "$commit", request: "$idempotencyKey" } },
      check: { name: "state", arguments: { version: "$deploymentId" } },
    },
  };
  const f = setup(target);
  f.options.connect = connectTarget;
  assert.equal((await f.run()).deploymentId, "stable");
  target.tools.check.name = "missing";
  const missing = setup(target);
  missing.options.connect = connectTarget;
  assert.equal((await missing.run()).failed, true);
  assert.equal(missing.saved.length, 0);
});

test("SSH passes data over stdin and the static helper switches, probes and rolls back on a failed homepage", async t => {
  const dir = await mkdtemp(join(tmpdir(), "bitbay-ssh-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const live = createServer(async (req, res) => {
    const body = await readFile(join(dir, "site/current", req.url === "/" ? "index.html" : "bitbay-version.txt"), "utf8");
    res.writeHead(body === "bad" ? 503 : 200).end(body);
  });
  live.listen(0, "127.0.0.1");
  await once(live, "listening");
  t.after(() => live.close());
  // Exercise the actual transport argv and host program without an SSH account.
  const helper = (await readFile("cli/rollout/bitbay-ssh.py", "utf8"))
    .replace("127.0.0.1:3000", "127.0.0.1:" + live.address().port);
  await writeFile(join(dir, "site.py"), helper, { mode: 0o700 });
  await writeFile(join(dir, "ssh"), `#!/bin/sh
set -eu
test "$1" = "-T"
test "$2" = "-oBatchMode=yes"
test "$3" = "-oStrictHostKeyChecking=yes"
test "$6" = "--"
test "$7" = "production"
test "$8" = "/opt/ship"
exec "$HOME/site.py" "$9"
`, { mode: 0o700 });
  const { HOME, PATH } = process.env;
  process.env.PATH = dir + ":" + PATH;
  process.env.HOME = dir;
  t.after(() => Object.assign(process.env, { HOME, PATH }));
  const publish = async (id, content, filename = "index.html") => {
    const bytes = execFileSync("python3", ["-c", `
import zipfile,sys
with zipfile.ZipFile(sys.stdout.buffer, "w") as f:
    f.writestr("source/public/" + sys.argv[1], sys.argv[2])
    f.writestr("source/private", "private")
`, filename, content]);
    const f = setup({ ...base, steps: [100] }, bytes);
    f.job.release.id = id;
    f.options.connect = connectTarget;
    return f.run();
  };
  assert.equal((await publish("rel-12345678-901", "good")).deploymentId, "rel-12345678-901");
  assert.equal((await publish("rel-22345678-901", "bad")).rolledBack, true);
  assert.equal((await publish("rel-32345678-901", "x", "../private")).failed, true);
  assert.equal(await readFile(join(dir, "site/current/index.html"), "utf8"), "good");
  await assert.rejects(readFile(join(dir, "site/current/private")));
});

test("after a lost traffic acknowledgement the same key reconciles the shift without restaging", async () => {
  const f = setup({ ...base, steps: [25, 100] });
  const effects = new Set(), calls = [];
  f.options.connect = async () => ({
    async call(op, input) {
      calls.push(op);
      if (op === "stage") return { deploymentId: "v9" };
      if (op === "promote") effects.add(input.idempotencyKey);
      if (op === "check") return { ...input, healthy: true };
    },
    async close() {},
  });
  const ac = new AbortController();
  f.options.signal = ac.signal;
  const heartbeat = f.options.heartbeat;
  f.options.heartbeat = async (_, cp) => {
    if (cp?.index === 0 && !cp.pending) {
      ac.abort();
      ac.signal.throwIfAborted();
    }
    await heartbeat(_, cp);
  };
  await assert.rejects(f.run(), { name: "AbortError" });
  f.job.checkpoint = f.saved.at(-1);
  assert.equal(f.job.checkpoint.pending, "promote");
  f.options.signal = new AbortController().signal;
  f.options.heartbeat = heartbeat;
  assert.equal((await f.run()).deploymentId, "v9");
  assert.deepEqual(calls, ["stage", "check", "promote", "promote", "check", "promote", "check"]);
  assert.equal(effects.size, 2);
});
