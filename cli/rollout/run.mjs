import { createHash, createHmac } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { rolloutCatalog } from "../../public/rollouts.js";
import { connectTarget, validateTarget } from "./transports.mjs";

export function registry(config, token) {
  const local = new Map();
  const targets = rolloutCatalog(config.targets.map(raw => {
    const target = { steps: [100], rollback: false, ...raw };
    validateTarget(target);
    // A secret-keyed fingerprint pins the entire local mapping at approval,
    // including the account, without publishing credentials or a password hash.
    const id = createHmac("sha256", token).update(JSON.stringify(target)).digest("hex");
    local.set(id, target);
    return { ...target, id, transport: target.ssh ? "SSH" : "MCP" };
  }));
  return { targets, local };
}

function version(id) {
  if (typeof id !== "string" || !/^[a-zA-Z0-9_.:/-]{1,160}$/.test(id))
    throw Error("Missing version.");
  return id;
}

// Only fixed milestones and numeric observations cross back into Bitbay.
// Lost leases interrupt work. A reclaimed job resumes at the last acknowledged
// transition and checks it again before moving any more traffic.
export async function runRollout(job, local, { archive, heartbeat, signal, connect = connectTarget }) {
  const { release, checkpoint } = job;
  const target = local.get(release.rollout.id);
  const deploy = job.role === "deploy";
  let phase = "release validation";
  let client;
  try {
    if (!target || target.repo !== job.repo || release.repo !== job.repo ||
        release.head !== job.head || !["deploy", "monitor"].includes(job.role))
      throw Error("Release mismatch.");
    const { steps } = target;
    const input = { repo: job.repo, releaseId: release.id, commit: job.head, sha256: release.sha };
    const call = async (op, percent, extra) => {
      signal.throwIfAborted();
      const idempotencyKey = [release.id, job.id, op, percent].join(":");
      return client.call(op, { ...input, idempotencyKey, percent, ...extra });
    };
    async function check(deploymentId, percent) {
      phase = "health check at " + percent + "%";
      for (let attempt = 0; attempt < 12; attempt++) {
        const start = Date.now();
        const result = await call("check", percent, { deploymentId });
        if (result.pending === true) {
          await delay(5000, undefined, { signal });
          continue;
        }
        if (result.deploymentId !== deploymentId || typeof result.healthy !== "boolean" ||
            (steps.length && result.percent !== percent))
          throw Error("Unconfirmed target.");
        const metrics = { probeMs: Date.now() - start };
        for (const [k, v] of Object.entries(result.metrics || {}).slice(0, 17))
          if (/^[a-zA-Z0-9_. -]{1,64}$/.test(k) && Number.isFinite(v)) metrics[k] = v;
        return { healthy: result.healthy, metrics };
      }
      throw Error("Readiness timeout.");
    }
    phase = "connection and tool discovery";
    client = await connect(target, signal);
    if (!deploy) {
      const result = await check(version(release.deploymentId), 100);
      return { ...result, summary: "Live target " + (result.healthy ? "healthy." : "unhealthy.") };
    }
    let index = checkpoint?.index ?? -1;
    let deploymentId = checkpoint?.deploymentId;
    let pending = checkpoint?.pending;
    if (!checkpoint) {
      phase = "archive integrity check";
      const bytes = await archive();
      if (bytes.length !== release.size || createHash("sha256").update(bytes).digest("hex") !== release.sha)
        throw Error("Archive mismatch.");
      phase = "staging";
      await heartbeat("Verified the approved ZIP. Staging the release.");
      const staged = await call("stage", steps.length ? 0 : 100, { archiveBase64: bytes.toString("base64") });
      deploymentId = version(staged.deploymentId);
      await heartbeat("Candidate staged. Checking health.", { deploymentId, index });
    }
    for (;;) {
      const percent = steps[index] ?? (steps.length ? 0 : 100);
      // Write intent before changing traffic. If a reply is lost, replay only
      // that operation with its original key before checking the new state.
      if (pending === "promote") {
        const next = steps[++index];
        phase = "traffic shift to " + next + "%";
        await call("promote", next, { deploymentId });
        await heartbeat("Checking the version at " + next + "%.", { deploymentId, index });
        pending = undefined;
        continue;
      }
      let result = pending === "rollback" ? { healthy: false } : await check(deploymentId, percent);
      if (percent && result.healthy && target.soakSeconds) {
        await heartbeat("Watching " + percent + "% traffic for " + target.soakSeconds + " seconds.");
        await delay(target.soakSeconds * 1000, undefined, { signal });
        result = await check(deploymentId, percent);
      }
      if (!result.healthy) {
        const failed = "Health check failed at " + percent + "%.";
        if (!percent || !target.rollback) return { failed: true, summary: failed + " Promotion stopped." };
        phase = "rollback";
        await heartbeat(failed + " Restoring the previous version.", { deploymentId, index, pending: "rollback" });
        const prior = version((await call("rollback", percent, { deploymentId })).deploymentId);
        if (prior === deploymentId || !(await check(prior, 100)).healthy)
          return { failed: true, summary: failed + " Could not verify rollback. Check the live version." };
        return { failed: true, rolledBack: true, summary: failed + " Previous version restored and healthy." };
      }
      if (percent === 100) return {
        deploymentId, url: target.url, summary: steps.length
          ? "Verified the approved version at 100% traffic."
          : "Verified live health for the provider-managed deployment.",
      };
      pending = "promote";
      await heartbeat("Healthy at " + percent + "%. Shifting traffic to " + steps[index + 1] + "%.",
        { deploymentId, index, pending });
    }
  } catch {
    signal.throwIfAborted();
    return { failed: true, summary: "Stopped during " + phase + ". Verify target state before retrying." };
  } finally {
    await client?.close().catch(() => {});
  }
}
