import { releaseRunner } from "./rollouts.js";
import {
  roleTemplate,
  templateHandle,
  templateIcons,
  orderedTemplates,
  workflowAgent,
  workflowAgents,
} from "./templates.js";

function member(t) {
  const agent = workflowAgent(t);
  return {
    id: agent?.id || "template:" + t.id,
    templateId: t.id,
    name: t.name,
    handle: templateHandle(t),
    icon: agent?.icon || templateIcons[t.kind],
    purpose: t.description,
  };
}
export const team = workflowAgents.map((a) => member(roleTemplate({}, a.id)));
export const reviewers = ["security", "design", "qa"];
export const agentName = (id, state = {}) =>
  roleTemplate(state, id)?.name || "Agent";
export const phaseNames = {
  waiting: "Waiting for repository",
  designing: "Creating mockups",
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
export function agentDirectory(providers = [], templates) {
  return [
    ...orderedTemplates({ agentTemplates: templates }).map(member),
    ...providers.filter(p => p.harness !== releaseRunner).map((p) => ({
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
export function explicitAgents(text, providers = [], config, templates) {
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
