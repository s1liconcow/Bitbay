import { effortChoices, starterTemplates } from "../public/templates.js";

const ids = new Map([
  ["chief", "chief"],
  ["codex", "engineer"],
  ["claude", "design"],
  ["antigravity", "prototyper"],
]);
const harnesses = new Map([
  ["builtin", "Hosted"],
  ["built-in", "Hosted"],
  ["codex", "Codex CLI"],
  ["claude", "Claude Code"],
  ["claude code", "Claude Code"],
  ["agy", "Antigravity"],
  ["antigravity", "Antigravity"],
  ["ollama", "Ollama"],
]);
export const legacyTemplateId = (id) => ids.get(id) || "legacy-" + id;

// Upgraded boards can already have workspace.json with the previous roster.
// Reading it must recover the same identities as a board opened for the first time.
export function restoreLegacyTemplates(state) {
  if (state.agentTemplates || !state.roles?.length) return state;
  const original = new Set(ids.values());
  const roster = new Map(
    starterTemplates.filter((t) => original.has(t.id)).map((t) => [t.id, t]),
  );
  for (const role of state.roles) {
    if (!role?.id || !role.name) continue;
    const id = legacyTemplateId(role.id),
      starter = roster.get(id);
    const harness =
      harnesses.get(
        String(role.harness || role.provider || "").toLowerCase(),
      ) ||
      starter?.harness ||
      "Codex CLI";
    const model =
      role.useProviderDefaults || role.model === "Workspace planner"
        ? ""
        : role.model || "";
    const level = String(role.thinking || "default")
      .toLowerCase()
      .replace(/^standard$/, "medium");
    const identity = {
      id,
      name: role.name,
      description: role.description || role.role || starter?.description || "",
      kind: starter?.kind || "advice",
      harness,
      systemPrompt:
        role.prompt ||
        starter?.systemPrompt ||
        "Review the assigned work and report your findings.",
      model,
      effort:
        model && effortChoices[harness].includes(level) ? level : "default",
      providerId: "",
      mcpServers: [],
      skills: [],
      revision: 1,
    };
    if (id === "chief" && harness !== "Hosted") {
      // Keep a previously local chief available with its original model.
      // Channel coordination uses the hosted workspace tools.
      roster.set("legacy-chief-local", {
        ...identity,
        id: "legacy-chief-local",
        name: role.name + " (local)",
        kind: "advice",
      });
      Object.assign(identity, {
        harness: "Hosted",
        model: "",
        effort: "default",
      });
    }
    roster.set(id, identity);
  }
  state.agentTemplates = [...roster.values()];
  return state;
}
