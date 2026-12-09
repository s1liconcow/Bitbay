import { templateHandle, templateIcons } from "./templates.js";
export const team = [
  {
    id: "chief",
    name: "Chief of Staff",
    handle: "chief",
    icon: "terminal",
    purpose: "Turn channel decisions into work",
  },
  {
    id: "developer",
    name: "Developer",
    handle: "developer",
    icon: "code",
    purpose: "Implement work and produce artifacts",
  },
  {
    id: "security",
    name: "Security reviewer",
    handle: "security",
    icon: "shield",
    purpose: "Review the proposed changes for security risks",
  },
  {
    id: "design",
    name: "Design reviewer",
    handle: "design",
    icon: "design",
    purpose: "Review behavior, usability and accessibility",
  },
  {
    id: "qa",
    name: "QA reviewer",
    handle: "qa",
    icon: "checks",
    purpose: "Review correctness, tests and acceptance criteria",
  },
  {
    id: "release",
    name: "Release engineer",
    handle: "release",
    icon: "cloud",
    purpose: "Publish approved work and monitor its impact",
  },
];
export const reviewers = ["security", "design", "qa"];
export const agentName = (id) =>
  team.find(
    (a) => a.id === (["monitor", "deploy"].includes(id) ? "release" : id),
  )?.name || "Agent";
export const phaseNames = {
  waiting: "Waiting for repository",
  building: "Building",
  reviewing: "In specialist review",
  approval: "Awaiting LGTM",
  changes: "Changes requested",
  shipping: "Shipping",
  monitoring: "Monitoring impact",
  shipped: "Shipped",
  blocked: "Needs attention",
  cancelled: "Cancelled",
};
export const providerHandle = (p) =>
  "worker-" +
  p.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") +
  "-" +
  p.id.slice(-5);
export function agentDirectory(providers = [], templates = []) {
  return [
    ...team,
    ...templates
      .filter((t) => t.kind !== "chief")
      .map((t) => ({
        id: "template:" + t.id,
        name: t.name,
        handle: templateHandle(t),
        icon: templateIcons[t.kind],
        purpose: t.description,
      })),
    ...providers.map((p) => ({
      id: "provider:" + p.id,
      name: p.name,
      handle: providerHandle(p),
      icon: "terminal",
      purpose: p.harness,
    })),
  ];
}
export function mentionPattern(name) {
  const escaped = Array.from(name, (c) =>
    "^$.*+?()[]{}|\\".includes(c) ? "\\" + c : c,
  ).join("");
  return new RegExp(
    "(?<![\\p{L}\\p{N}_@])@" + escaped + "(?![\\p{L}\\p{N}_-])",
    "giu",
  );
}
export function explicitAgents(text, providers = [], config, templates = []) {
  const ids = new Set(),
    s = String(text || "");
  for (const a of agentDirectory(providers, templates)) {
    const re = new RegExp(
      "(?:^|[^a-z0-9_])@" + a.handle + "(?=$|[^a-z0-9_-])",
      "i",
    );
    if (re.test(s)) ids.add(a.id);
  }
  if (/(?:^|\s)@(?:cos|chief-of-staff)\b/i.test(s)) ids.add("chief");
  for (const [id, slack] of Object.entries(config?.agentIds || {}))
    if (
      s.includes("<@" + slack + ">") ||
      s.includes("<!subteam^" + slack + ">") ||
      s.includes("<!subteam^" + slack + "|")
    )
      ids.add(id);
  if (config?.botUser && s.includes("<@" + config.botUser + ">"))
    ids.add("chief");
  return [...ids];
}
