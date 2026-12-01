export const PLANNER_MODEL = "Workspace planner";
export const localHarnesses = ["codex", "claude", "agy"];
export const harnessLabels = {
  codex: "Codex",
  claude: "Claude Code",
  agy: "Antigravity (agy)",
  builtin: "Built-in planner",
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

export function modelChoices(providers, roleId, harness) {
  if (harness === "builtin" && roleId === "chief")
    return new Map([[PLANNER_MODEL, new Set(["default"])]]);
  if (!localHarnesses.includes(harness)) return new Map();
  const published = Object.entries(publishedModels[harness]).map(
    ([model, efforts]) => [model, new Set(efforts)],
  );
  const online = new Map();
  const offline = new Map();
  for (const provider of providers) {
    if (provider.roleId && provider.roleId !== roleId) continue;
    const models = providerOnline(provider) ? online : offline;
    for (const entry of provider.capabilities) {
      if (entry.harness !== harness) continue;
      const { model, efforts } = entry;
      if (!models.has(model)) models.set(model, new Set());
      for (const effort of efforts) models.get(model).add(effort);
    }
  }
  const choices = new Map(online);
  for (const [model, efforts] of [...offline, ...published])
    if (!choices.has(model)) choices.set(model, efforts);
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

export function defaultSelection(harness, providers = [], roleId) {
  const choices = modelChoices(providers, roleId, harness);
  const [model = "", efforts = new Set()] =
    choices.entries().next().value || [];
  return {
    harness,
    model,
    thinking: efforts.has("medium") ? "medium" : [...efforts][0] || "",
  };
}

export function providerOnline(provider) {
  return provider.lastSeen > Date.now() - 90000;
}
