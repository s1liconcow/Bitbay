export const PLANNER_MODEL = "Workspace planner";
export const localHarnesses = ["codex", "claude", "agy"];
export const harnessLabels = {
  codex: "Codex",
  claude: "Claude Code",
  agy: "Antigravity (agy)",
  builtin: "Built-in planner",
};

// Used before a machine advertises its own picker. Every fallback is checked
// against the same catalog the role editor and the save endpoint use.
const harnessDefaults = {
  codex: { model: "gpt-6.2-sol", thinking: "low" },
  claude: { model: "sonnet", thinking: "medium" },
  agy: { model: "gemini-4-neon", thinking: "medium" },
};

const high = ["low", "medium", "high"];
const xhigh = [...high, "xhigh"];
const max = [...xhigh, "max"];
const ultra = [...max, "ultra"];
// Public picker data, checked 2026-11-30. A machine's reported efforts take
// precedence for the model it offers. Dispatch always uses the machine's report.
const publishedModels = {
  // https://github.com/openai/codex/blob/main/codex-rs/models-manager/models.json
  codex: {
    "gpt-6.2-sol": ultra,
    "gpt-6.2-astra": ultra,
    "gpt-6-astra": ultra,
    "gpt-6.1-sol": ultra,
    "gpt-6.1-terra": ultra,
    "gpt-6-sol": ultra,
    "gpt-6-luna": max,
    "gpt-5.6-sol": ultra,
    "gpt-5.6-terra": ultra,
    "gpt-5.6-luna": max,
    "gpt-5.5": xhigh,
  },
  // https://code.claude.com/docs/en/model-config
  claude: {
    sonnet: max,
    opus: max,
    haiku: max,
    fable: max,
    "claude-sonnet-5-5": max,
    "claude-opus-5-5": max,
    "claude-haiku-5-5": max,
    "claude-fable-5-2": max,
    "claude-fable-5-1": max,
    "claude-fable-5": max,
    "claude-opus-5": max,
    "claude-sonnet-5": max,
    "claude-opus-4-8": max,
    "claude-opus-4-7": max,
    "claude-opus-4-6": [...high, "max"],
    "claude-sonnet-4-6": [...high, "max"],
    "claude-sonnet-4-5": ["default"],
    "claude-haiku-4-5": ["default"],
  },
  // https://antigravity.google/docs/cli/headless/
  agy: {
    "gemini-4-neon": xhigh,
    "gemini-4-carbon": high,
    "gemini-4-hydrogen": xhigh,
    "gemini-4-argon": ["medium", "high"],
    "gemini-pro-orchestrator-neon": ["default"],
    "gemini-pro-orchestrator": ["default"],
    "gemini-3.8-flash": ["medium", "high"],
    "gemini-3.7-flash": ["medium", "high"],
    "gemini-3.6-flash": ["medium", "high"],
  },
};

export function isPlanner(role) {
  return (
    role?.id === "chief" &&
    role.harness === "builtin" &&
    role.model === PLANNER_MODEL
  );
}

export function matchingCapability(provider, role) {
  if (
    !role ||
    isPlanner(role) ||
    (provider.roleId && provider.roleId !== role.id)
  )
    return undefined;
  return provider.capabilities.find(
    (entry) =>
      entry.harness === role.harness &&
      entry.model === role.model &&
      entry.efforts.includes(role.thinking),
  );
}

function reportedCatalogs(providers, roleId, harness) {
  const online = [],
    offline = [];
  for (const provider of providers) {
    if (provider.roleId && provider.roleId !== roleId) continue;
    const entries = providerOnline(provider) ? online : offline;
    for (const entry of provider.capabilities) {
      if (!harness || entry.harness === harness) entries.push(entry);
    }
  }
  return [online, offline];
}

function reportedModels(entries) {
  const models = new Map();
  for (const { model, efforts } of entries) {
    if (!models.has(model)) models.set(model, new Set());
    for (const effort of efforts) models.get(model).add(effort);
  }
  return models;
}

export function modelChoices(providers, roleId, harness) {
  if (harness === "builtin" && roleId === "chief")
    return new Map([[PLANNER_MODEL, new Set(["default"])]]);
  if (!localHarnesses.includes(harness)) return new Map();
  const [online, offline] = reportedCatalogs(providers, roleId, harness);
  const choices = reportedModels(online);
  for (const [model, efforts] of reportedModels(offline))
    if (!choices.has(model)) choices.set(model, efforts);
  for (const [model, efforts] of Object.entries(publishedModels[harness]))
    if (!choices.has(model)) choices.set(model, new Set(efforts));
  return choices;
}

export function inferHarness(providers, role) {
  if (role.id === "chief" && role.model === PLANNER_MODEL) return "builtin";
  const matches = localHarnesses.filter((harness) =>
    modelChoices(providers, role.id, harness)
      .get(role.model)
      ?.has(role.thinking),
  );
  return matches.length === 1 ? matches[0] : "";
}

export function defaultSelection(
  harness,
  providers = [],
  roleId,
  preferred = {},
) {
  if (roleId === "chief" && (!harness || harness === "builtin"))
    return { harness: "builtin", model: PLANNER_MODEL, thinking: "default" };
  if (!localHarnesses.includes(harness)) harness = undefined;
  const [online, offline] = reportedCatalogs(providers, roleId, harness);
  const reports = online.length ? online : offline;
  harness ??=
    localHarnesses.find((h) => reports.some((c) => c.harness === h)) || "codex";
  const entries = reports.filter((c) => c.harness === harness);
  const choices = entries.length
    ? reportedModels(entries)
    : modelChoices([], roleId, harness);
  const baseline = harnessDefaults[harness];
  const model =
    [
      preferred.model,
      entries.find((c) => c.isDefault)?.model,
      baseline.model,
    ].find((m) => choices.has(m)) ?? choices.keys().next().value;
  const efforts = choices.get(model);
  const nativeEffort = entries.find(
    (c) => c.model === model && c.defaultEffort,
  )?.defaultEffort;
  const thinking =
    [
      preferred.model === model && preferred.thinking,
      nativeEffort,
      model === baseline.model && baseline.thinking,
      "medium",
    ].find((e) => efforts.has(e)) ?? efforts.values().next().value;
  return { harness, model, thinking };
}

export function refreshRoleDefaults(roles, providers) {
  let changed = false;
  for (const role of roles) {
    if (!role.useProviderDefaults) continue;
    const selection = defaultSelection(role.harness, providers, role.id);
    if (
      selection.harness === role.harness &&
      selection.model === role.model &&
      selection.thinking === role.thinking
    )
      continue;
    Object.assign(role, selection);
    changed = true;
  }
  return changed;
}

export function providerOnline(provider) {
  return provider.lastSeen > Date.now() - 90000;
}
