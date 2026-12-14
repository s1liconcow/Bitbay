import { readFile, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { registry, runRollout } from "./run.mjs";
import { secureURL } from "./transports.mjs";

const [, , file = "targets.json", mode, site] = process.argv;

async function request({ origin, token }, action, body, lease) {
  const response = await fetch(origin + "/api/provider/" + action, {
    method: "POST",
    redirect: "error",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json",
      ...(lease && { "X-Run-Lease": lease }) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Object.assign(Error("Provider request failed."), { status: response.status });
  return lease ? Buffer.from(await response.arrayBuffer()) : response.json();
}

async function work(auth, local, job) {
  const run = { run: job.id, lease: job.lease };
  const controller = new AbortController();
  const heartbeat = async (message, checkpoint) => {
    try {
      await request(auth, "heartbeat", { ...run, message, checkpoint });
    } catch (error) {
      controller.abort(error);
      throw error;
    }
  };
  const timer = setInterval(() => heartbeat().catch(() => {}), 45000);
  try {
    const result = await runRollout(job, local, {
      signal: controller.signal, heartbeat,
      archive: () => request(auth, "release-archive?run=" + encodeURIComponent(job.id), {}, job.lease),
    });
    controller.signal.throwIfAborted();
    // A lost finish reply is safe to replay with the same lease.
    for (let i = 0; ; i++) {
      try {
        await request(auth, "finish", { ...run, ...result });
        return;
      } catch (error) {
        if (i >= 2 || error.status < 500) throw error;
        await delay(1500);
      }
    }
  } finally {
    clearInterval(timer);
  }
}

async function main() {
  const config = JSON.parse(await readFile(file, "utf8"));
  let auth;
  if (mode === "--pair") {
    registry(config, "validation");
    const origin = secureURL(site).origin;
    let code = "";
    for await (const chunk of process.stdin) code += chunk;
    if (!/^rdc\.[a-z0-9-]+\.[a-z0-9-]+\.[A-Za-z0-9_-]{43}$/.test(code.trim())) throw Error();
    const { token } = await request({ origin, token: code.trim() }, "pair", {});
    auth = { origin, token };
    await writeFile(file + ".auth", JSON.stringify(auth), { mode: 0o600, flag: "wx" });
  } else {
    auth = process.env.BITBAY_TOKEN
      ? { origin: process.env.BITBAY_URL, token: process.env.BITBAY_TOKEN }
      : JSON.parse(await readFile(file + ".auth", "utf8"));
  }
  auth.origin = secureURL(auth.origin).origin;
  const { local, targets } = registry(config, auth.token);
  const claim = { protocol: 6, machine: hostname(), targets };
  console.log("Bitbay release runner ready with " + targets.length + " target(s).");
  for (;;) {
    try {
      const { job } = await request(auth, "claim", claim);
      if (job) await work(auth, local, job);
      else await delay(5000);
    } catch (error) {
      if ([400, 401, 403].includes(error.status)) throw error;
      console.error("Connection or lease interrupted. Checking for work again.");
      await delay(5000);
    }
  }
}

main().catch(() => {
  console.error("Check the targets file, Bitbay origin and release runner credentials. Use a new file for a new pairing.");
  process.exitCode = 1;
});
