// Workers AI text models with structured output. The API determines both the
// schema envelope and where the assistant's final answer is returned.
export const cloudModels = [
  ["@cf/meta/llama-3.3-70b-instruct-fp8-fast"],
  ["@cf/openai/gpt-oss-120b", "responses", "low", "medium", "high"],
  ["@cf/openai/gpt-oss-20b", "responses", "low", "medium", "high"],
  ["@cf/zai-org/glm-5.3", "chat", "low", "high", "max"],
  ["@cf/zai-org/glm-4.7-flash", "chat"],
  [
    "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
    "chat",
    "none",
    "low",
    "high",
    "max",
  ],
  ["@cf/qwen/qwen3.8-27b", "chat", "low", "medium", "xhigh"],
  [
    "@cf/thinkingmachines/inkling-2-small",
    "chat",
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "max",
  ],
  ["@cf/google/gemma-4-26b-a4b-it", "chat"],
  ["@cf/meta/llama-4-scout-17b-16e-instruct"],
  ["@cf/qwen/qwen2.5-coder-32b-instruct"],
].map(([model, api, ...efforts]) => ({
  model,
  api,
  efforts: ["default", ...efforts],
}));

export function hostedCatalog(hostedModel) {
  return hostedModel
    ? [{ model: hostedModel, efforts: ["default"] }]
    : cloudModels;
}
export const templateHarnesses = [
  "Hosted",
  "Codex CLI",
  "Claude Code",
  "Antigravity",
  "Ollama",
];
export const effortChoices = {
  Hosted: [
    "default",
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ],
  "Codex CLI": [
    "default",
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "ultra",
  ],
  "Claude Code": ["default", "low", "medium", "high", "xhigh", "max"],
  Antigravity: ["default", "low", "medium", "high", "xhigh", "max"],
  Ollama: ["default", "low", "medium", "high"],
};
export const mcpHarness = (harness) =>
  harness === "Claude Code" || harness === "Codex CLI";

export function supportsModel(row, t) {
  return (
    row.model === t.model &&
    (row.efforts.includes(t.effort) ||
      (t.effort === "default" &&
        (t.harness !== "Antigravity" || row.defaultEffort)))
  );
}

// A union is useful for the picker, but a single machine must be able to run
// the entire selection, including any requested MCP servers.
export function templateOptions({ providers, hostedModel }, t) {
  const devices = providers.filter((p) => !p.sample && p.harness === t.harness);
  const catalogs =
    t.harness === "Hosted"
      ? [{ models: hostedCatalog(hostedModel), mcpServers: [] }]
      : devices
          .filter((p) => !t.providerId || p.id === t.providerId)
          .map((p) => p.catalog)
          .filter(Boolean);
  const rows = catalogs.flatMap((c) => c.models);
  const models = [
    ...new Set(
      rows
        .filter(
          (r) =>
            t.harness !== "Antigravity" ||
            r.efforts.some((e) => effortChoices.Antigravity.includes(e)),
        )
        .map((r) => r.model),
    ),
  ];
  const efforts = !t.model
    ? ["default"]
    : effortChoices[t.harness].filter((effort) =>
        rows.some((r) => supportsModel(r, { ...t, effort })),
      );
  const matching = catalogs.filter(
    (c) => !t.model || c.models.some((r) => supportsModel(r, t)),
  );
  const compatible = matching.filter((c) =>
    t.mcpServers.every((name) => c.mcpServers.includes(name)),
  );
  return {
    devices,
    models,
    efforts,
    mcpServers: [...new Set(compatible.flatMap((c) => c.mcpServers))],
    valid:
      (!t.providerId || devices.some((p) => p.id === t.providerId)) &&
      efforts.includes(t.effort) &&
      (!t.mcpServers.length || compatible.length > 0),
  };
}

// These identities and prompts originated in the Bitbay agent roster.
export const starterTemplates = [
  [
    "chief",
    "Chief of Staff",
    "chief",
    "Hosted",
    "Planning & coordination",
    "Translate team intent into scoped, reviewable issues. Read the current board, surface human handoffs, and coordinate follow-up work.",
  ],
  [
    "engineer",
    "Software engineer",
    "implementation",
    "Codex CLI",
    "Software engineering",
    "Implement focused changes in the connected repository. Read the issue and its artifacts, verify your work, and leave a clear handoff for the next step.",
  ],
  [
    "design",
    "Design reviewer",
    "advice",
    "Claude Code",
    "Design & code review",
    "Turn product intent into thoughtful designs and well-reviewed code. Record design decisions and identify follow-up issues for the Chief of Staff.",
  ],
  [
    "prototyper",
    "Prototyper",
    "implementation",
    "Antigravity",
    "Prototyping & validation",
    "Develop and validate interaction prototypes. Attach findings and coordinate with the team before handing work to the next step.",
  ],
].map(([id, name, kind, harness, description, systemPrompt]) => ({
  id,
  name,
  kind,
  harness,
  description,
  systemPrompt,
  model: "",
  effort: "default",
  providerId: "",
  mcpServers: [],
  skills: [],
  revision: 1,
}));
export function templateRoster(state) {
  return state.agentTemplates || starterTemplates;
}
export const templateIcons = {
  chief: "terminal",
  advice: "design",
  implementation: "code",
};

export function templateHandle(t) {
  if (t.handle) return t.handle;
  if (!t.id.startsWith("agent-") && !t.id.startsWith("legacy-"))
    return "template-" + t.id;
  const slug = t.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32);
  return "template-" + (slug || "agent") + "-" + t.id.slice(-8);
}
