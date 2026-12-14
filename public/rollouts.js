export const releaseRunner = "Release runner";

// This is the entire public portion of a machine-local target. Never include
// connection details, arguments, environment variables or credentials here.
export function rolloutCatalog(targets) {
  const ids = new Set();
  if (!Array.isArray(targets) || !targets.length || targets.length > 40)
    throw Error("Expected 1–40 release targets.");
  return targets.map(({ id, repo, name, platform, transport, steps, rollback, soakSeconds = 0 }) => {
    if (
      typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id) || ids.has(id) ||
      typeof repo !== "string" || !/^[a-z0-9][a-z0-9-]{0,59}$/.test(repo) ||
      ![name, platform].every(v => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,59}$/.test(v)) ||
      !["MCP", "SSH"].includes(transport) ||
      !Array.isArray(steps) || steps.length > 10 ||
      !Number.isInteger(soakSeconds) || soakSeconds < 0 || soakSeconds > 3600 ||
      steps.some((n, i) => !Number.isInteger(n) || n <= (steps[i - 1] || 0)) ||
      (steps.length && steps.at(-1) !== 100) || typeof rollback !== "boolean"
    ) throw Error("Invalid release target or traffic steps.");
    ids.add(id);
    return { id, repo, name, platform, transport, steps, rollback, soakSeconds };
  });
}

export function rolloutLabel(t) {
  return t.platform + " · " + t.name + " (" + t.transport + ")";
}

export function approvalTarget(repo) {
  return repo.rollout ? repo.deliveryProvider + "/" + repo.rollout.id : repo.cloudflare?.id;
}

export function rolloutPlan(t) {
  const routing = !t.steps.length
    ? "Provider-managed rollout"
    : t.steps.length === 1
      ? "Check the staged version before switching traffic"
      : "Check the staged version, then shift traffic " + t.steps.join("% → ") + "%";
  const soak = t.soakSeconds ? " Recheck after " + t.soakSeconds + " seconds at each live step." : "";
  return routing + "." + soak + " " + (t.rollback
    ? "Roll back if a rollout health check fails."
    : "Stop on failure. Rollback is manual.");
}
