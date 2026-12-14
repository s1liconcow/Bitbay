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

// Workflow mentions have stable routing IDs. In particular, @design reviews a
// candidate while @template-design is the independently delegated consultant.
export const workflowAgents = [
  { id: "chief", templateId: "chief", icon: "terminal" },
  { id: "developer", templateId: "developer", icon: "code" },
  { id: "security", templateId: "security", icon: "shield" },
  { id: "design", templateId: "design-review", icon: "design" },
  { id: "qa", templateId: "qa", icon: "checks" },
  { id: "release", templateId: "release", icon: "cloud" },
];
export const workflowAgent = (t) =>
  workflowAgents.find((a) => a.templateId === t.id);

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
  [
    "developer",
    "Developer",
    "implementation",
    "Hosted",
    "Build delivery candidates and produce artifacts.",
    "Implement the requested change, verify the acceptance criteria and report the files changed, checks performed and any remaining risks.",
  ],
  [
    "security",
    "Security engineer",
    "advice",
    "Hosted",
    "Review proposed changes for security risks.",
    "Perform a defensive static security review of this candidate's changes. Look for concrete authorization, data handling or injection regressions.",
  ],
  [
    "design-review",
    "Product design reviewer",
    "advice",
    "Hosted",
    "Check usability and accessibility.",
    "Review product design, usability and accessibility of changes relevant to the issue. A backend-only change can pass without UI work.",
  ],
  [
    "qa",
    "QA reviewer",
    "advice",
    "Hosted",
    "Check correctness, tests and acceptance criteria.",
    "Review correctness, actual test evidence and the acceptance criteria. Distinguish inspection from tests that were executed.",
  ],
  [
    "release",
    "Release engineer",
    "advice",
    "Hosted",
    "Plan safe rollouts, publish approved work and monitor its impact.",
    "Explain release readiness, approval status, deployment results and measured impact. Identify missing evidence and the next step for the operator.",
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
  ...(id === "developer" ? { autoRoute: true } : {}),
}));
export function templateRoster(state) {
  const saved = state.agentTemplates;
  if (!saved) return starterTemplates;
  const missing = starterTemplates.filter(
    (t) => !saved.some((s) => s.id === t.id),
  );
  if (!missing.length) return saved;
  // Preserve saved IDs, names, revisions and pins, even if a member already
  // created a custom role with the same display name as a new starter.
  const names = new Set(saved.map((t) => t.name.toLowerCase()));
  return saved.concat(
    missing.map((t) => {
      let name = t.name;
      for (let n = 1; names.has(name.toLowerCase()); n++)
        name = t.name + (n === 1 ? " (built-in)" : " (built-in " + n + ")");
      names.add(name.toLowerCase());
      return { ...structuredClone(t), name };
    }),
  );
}
export function roleTemplate(state, role) {
  const id = ["deploy", "monitor"].includes(role) ? "release" : role;
  const agent = workflowAgents.find((a) => a.id === id);
  return agent && templateRoster(state).find((t) => t.id === agent.templateId);
}
export function orderedTemplates(state) {
  const roster = templateRoster(state);
  return [
    ...workflowAgents.map((a) => roster.find((t) => t.id === a.templateId)),
    ...roster.filter((t) => !workflowAgent(t)),
  ];
}
export const templateIcons = {
  chief: "terminal",
  advice: "design",
  implementation: "code",
};

export function templateHandle(t) {
  const agent = workflowAgent(t);
  if (agent) return agent.id;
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
