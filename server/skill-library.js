import { Buffer } from "node:buffer";
import { starterTemplates } from "../public/templates.js";
import { starterSkills } from "../public/skills.js";
import { GitStore } from "./git.js";
import { guides } from "./skill-guides.js";
import sources from "./skill-sources.json" with { type: "json" };

const readme = `# Workspace skills

Each folder includes a standalone Bitbay adaptation in SKILL.md, the original
instructions in UPSTREAM.md and the project's license. The adaptations link
to the specific upstream versions and fit the runner's 16 KiB file limit.

${starterSkills.map((s) => `- [${s.name}](${s.path}) · [Upstream](${s.source})`).join("\n")}

In Agent templates, edit a template and select the skills to load. Saving pins
the selected Markdown to a commit. After editing a guide, use the template's
revision control to adopt the new version. Existing sessions keep their pins.

Add your own guide in a folder with a SKILL.md file, then choose Add Git skill.
Bitbay supplies the text to the agent. Install any tools or engines you need
separately on your provider.
`;

// Identical content and time give concurrent first readers the same pins.
const created = Date.UTC(2026, 11, 12);
let defaultLibrary;

// Cache only public seed data. No tenant storage or mutable refs are shared.
async function buildLibrary(id) {
  const objects = [];
  const db = new GitStore({ put: (...args) => objects.push(args) }, id);
  const files = {};
  for (const [path, text] of Object.entries({
    "README.md": readme,
    ...guides,
    ...sources,
  }))
    files[path] = {
      mode: "100644",
      oid: await db.save("blob", Buffer.from(text)),
    };
  const commit = await db.commit(
    files,
    null,
    "Bitbay",
    "Add workspace skills",
    created,
  );
  return { commit, files, objects };
}

export async function stageSkillLibrary(storage, state) {
  if (state.repos.some((r) => r.skillLibrary)) return;
  let id = "skills";
  for (let n = 1; state.repos.some((r) => r.id === id); n++)
    id = n === 1 ? "bitbay-skills" : "bitbay-skills-" + n;

  // Opening an untouched board (including a public demo) stays read-only.
  // Flush immutable objects before publishing their refs on the first write.
  const { commit, files, objects } = await (id === "skills"
    ? (defaultLibrary ??= buildLibrary(id))
    : buildLibrary(id));
  state.repos.push({
    id,
    name: id,
    description:
      "Agent skills for interface design, pixel art games and service reliability",
    skillLibrary: true,
    refs: { main: commit },
    keys: [],
    created,
  });
  // A saved roster, including explicitly empty selections, belongs to its owner.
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
  return () => Promise.all(objects.map((args) => storage.put(...args)));
}
