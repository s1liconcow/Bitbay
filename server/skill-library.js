import { Buffer } from "node:buffer";
import { starterTemplates } from "../public/templates.js";
import { starterSkills } from "../public/skills.js";
import { Problem } from "./domain.js";
import { GitStore, indexSkills, reachable } from "./git.js";
import { guides } from "./skill-guides.js";
import sources from "./skill-sources.json" with { type: "json" };

const version = 2;
const description =
  "Agent skills for planning, development, design, games and testing";
// Only replace an unmodified index from the original three-guide release.
const originalReadme = "ba52317c6450fc26ef57229a697eff54053639c2";
const originalHead = "13a206e7df9c7e491cc303a74b2af776127193d9";

function readme(skills) {
  return `# Workspace skills

Each SKILL.md is a standalone Bitbay guide. Follow the author link for the
specific version of the source project. Where included, UPSTREAM.md contains
the unmodified original instructions under the accompanying LICENSE. Only
SKILL.md is loaded. Install tools separately on the provider.

| Guide | Source author | Tools or context | Original included |
| --- | --- | --- | --- |
${skills.map((s) => `| [${s.name}](${s.path}) | [${s.author}](${s.source}) | ${s.tools} | ${s.license ? "Yes" : "No"} |`).join("\n")}

In Agent templates, edit a template and select the skills to load. Saving pins
the selected Markdown to a commit. After editing a guide, choose Use latest
on that skill to adopt the new version. Existing sessions keep their pins.

Add your own guide in a folder with a SKILL.md file, then choose Add Git skill.
`;
}

// Identical content and time give concurrent readers the same pins.
const created = Date.UTC(2026, 11, 12);
let defaultLibrary;

async function buildLibrary(id, storage, library) {
  const objects = [];
  const db = new GitStore(
    {
      get: (key) => storage.get(key),
      put: (...args) => objects.push(args),
    },
    id,
  );
  const parent = library?.refs.main ?? null;
  const files = parent ? await db.files(parent) : {};
  const occupied = new Set(
    Object.keys(files).map((path) => path.split("/")[0]),
  );
  const previous = library ? (library.skillLibraryVersion ?? 1) : 0;
  const conflicts = new Set(library?.skillConflicts);
  const additions = new Set();
  for (const skill of starterSkills) {
    if ((skill.since ?? 1) <= previous) continue;
    // Leave a user's existing folder (including its license) entirely alone.
    if (occupied.has(skill.id)) conflicts.add(skill.id);
    else additions.add(skill.id);
  }
  async function add(path, text) {
    files[path] = {
      mode: "100644",
      oid: await db.save("blob", Buffer.from(text)),
    };
  }
  for (const [path, text] of Object.entries({ ...guides, ...sources })) {
    if (additions.has(path.split("/")[0])) await add(path, text);
  }
  const index = files["README.md"];
  if (!parent || (index?.oid === originalReadme && index.mode === "100644")) {
    const listed = starterSkills.filter(
      (s) => !conflicts.has(s.id) && files[s.path],
    );
    await add("README.md", readme(listed));
  }
  const commit = await db.commit(
    files,
    parent,
    "Bitbay",
    parent ? "Expand workspace skills" : "Add workspace skills",
    created,
  );
  // An edited repository may be close to the Git transfer limit. Check it
  // before moving main so an automatic upgrade never breaks an existing clone.
  if (parent && parent !== originalHead) await reachable(db, [commit]);
  return { commit, files, objects, conflicts: [...conflicts] };
}

export async function stageSkillLibrary(storage, state) {
  const library = state.repos.find((r) => r.skillLibrary);
  if (library && (library.skillLibraryVersion ?? 1) >= version) return;
  let id = library?.id ?? "skills";
  if (!library) {
    for (let n = 1; state.repos.some((r) => r.id === id); n++)
      id = n === 1 ? "bitbay-skills" : "bitbay-skills-" + n;
  }

  // Cache only public seed data. Never reuse an existing tenant's Git tree.
  let staged;
  try {
    staged = await (!library && id === "skills"
      ? (defaultLibrary ??= buildLibrary(id))
      : buildLibrary(id, storage, library));
  } catch (error) {
    // An unsupported or oversized Git tree must not stop the board from loading.
    if (library && error instanceof Problem) return;
    throw error;
  }
  const { commit, files, objects, conflicts } = staged;
  const repo = library ?? {
    id,
    name: id,
    skillLibrary: true,
    refs: {},
    keys: [],
    created,
  };
  if (!library) state.repos.push(repo);
  if (
    !library ||
    repo.description ===
      "Agent skills for interface design, pixel art games and service reliability"
  )
    repo.description = description;
  repo.skillLibraryVersion = version;
  if (conflicts.length) repo.skillConflicts = conflicts;
  repo.refs.main = commit;
  indexSkills(repo, files);

  // A saved roster, including explicitly empty selections, belongs to its owner.
  if (!library)
    state.agentTemplates ??= starterTemplates.map((template) => ({
      ...template,
      skills: starterSkills
        .filter((skill) => skill.template === template.id)
        .map(({ path }) => ({
          repo: id,
          path,
          commit,
          blob: files[path].oid,
          bytes: Buffer.byteLength(guides[path]),
        })),
    }));
  // Opening an untouched board stays read-only. Flush immutable objects before
  // publishing their refs in the workspace's conditional write.
  return () => Promise.all(objects.map((args) => storage.put(...args)));
}
