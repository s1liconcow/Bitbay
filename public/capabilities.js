export const PLANNER_MODEL = "Workspace planner";
export const localHarnesses = ["codex", "claude", "agy"];

export function isPlanner(role) {
  return role?.id === "chief" && role.model === PLANNER_MODEL;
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
      entry.model === role.model && entry.efforts.includes(role.thinking),
  );
}

export function modelChoices(providers, roleId) {
  const models = new Map();
  if (roleId === "chief") models.set(PLANNER_MODEL, new Set(["default"]));
  for (const provider of providers) {
    if (provider.roleId && provider.roleId !== roleId) continue;
    for (const { model, efforts } of provider.capabilities) {
      if (!models.has(model)) models.set(model, new Set());
      for (const effort of efforts) models.get(model).add(effort);
    }
  }
  return models;
}

export function providerOnline(provider) {
  return provider.lastSeen > Date.now() - 90000;
}
