import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { starterTemplates, templateHandle, templateRoster } from "../public/templates.js";
import { agentDirectory, explicitAgents } from "../public/team.js";

// The original chat handles and Slack IDs are independent of the template IDs.
const routes = new Map([
  ...["chief", "developer", "security", "design", "qa", "release"].map(id => [id, id]),
  ...["engineer", "design", "prototyper"].map(id => ["template-" + id, "template:" + id]),
  ["template-custom", "template:custom"],
]);
const original = starterTemplates.filter(t => ["chief", "engineer", "design", "prototyper"].includes(t.id));
let saved = [...original, { ...original[1], id: "custom", name: "Release engineer", revision: 5 }];
const witnesses = new Set();
for await (const line of createInterface({ input: process.stdin })) {
  const { request_id, action } = JSON.parse(line);
  if (action?.id === "reload") {
    saved = JSON.parse(JSON.stringify(templateRoster({ agentTemplates: saved }))).reverse();
    witnesses.add("reloaded");
  } else if (action) {
    saved = templateRoster({ agentTemplates: saved }).map(t =>
      t.id === action.key
        ? { ...t, name: t.id + "-" + t.revision, description: "Edited " + t.id, revision: t.revision + 1 }
        : t);
    witnesses.add("renamed");
  }
  const roster = templateRoster({ agentTemplates: saved });
  const directory = agentDirectory([], roster);
  const handles = roster.map(t => t.kind === "chief" ? "chief" : templateHandle(t));
  const covered = handles.length === routes.size && new Set(handles).size === routes.size &&
    [...routes.keys()].every(handle => handles.includes(handle));
  if (covered) witnesses.add("upgrade");
  const identity = directory.length === routes.size && directory.every(a => {
    const t = roster[handles.indexOf(a.handle)];
    const config = { agentIds: { [a.id]: "U123" } };
    return a.id === routes.get(a.handle) && a.name === t?.name && a.purpose === t.description &&
      explicitAgents("@" + a.handle, [], null, roster).join() === a.id &&
      explicitAgents("<@U123>", [], config, roster).join() === a.id;
  });
  const preserved = saved.every(t => JSON.stringify(t) === JSON.stringify(roster.find(x => x.id === t.id))) &&
    new Set(roster.map(t => t.name.toLowerCase())).size === roster.length;
  const observation = roster.map((t, i) => [t.id, handles[i], t.name, t.revision]);
  console.log(JSON.stringify({
    protocol: 1, request_id, observation, terminal: false,
    state: createHash("sha256").update(JSON.stringify({ saved, observation })).digest("hex"),
    enabled: [{ kind: "schedule", id: "reload" },
      ...roster.map(t => ({ kind: "workload", id: "rename-" + t.id, key: t.id }))],
    witnesses: [...witnesses].sort(),
    checks: [
      { id: "templates.coverage", ok: covered, signature: "missing_or_duplicate_handle" },
      { id: "templates.identity", ok: identity, signature: "chat_identity_mismatch" },
      { id: "templates.preserve", ok: preserved, signature: "overwritten_template" },
    ],
  }));
}
