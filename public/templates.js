// These identities and prompts originated in the Bitbay agent roster.
export const cloudModels = [
  "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "@cf/qwen/qwen3-30b-a3b-fp8",
];
export const templateHarnesses = [
  "Hosted",
  "Codex CLI",
  "Claude Code",
  "Antigravity",
  "Ollama",
];
export const effortChoices = {
  Hosted: ["default"],
  "Codex CLI": ["default", "low", "medium", "high", "xhigh", "max", "ultra"],
  "Claude Code": ["default", "low", "medium", "high", "xhigh", "max"],
  Antigravity: ["default", "low", "medium", "high", "xhigh", "max"],
  Ollama: ["default", "low", "medium", "high"],
};
export const mcpHarness = (harness) =>
  harness === "Claude Code" || harness === "Codex CLI";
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
  if (!t.id.startsWith("agent-") && !t.id.startsWith("legacy-")) return "template-" + t.id;
  const slug = t.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32);
  return "template-" + (slug || "agent") + "-" + t.id.slice(-8);
}
