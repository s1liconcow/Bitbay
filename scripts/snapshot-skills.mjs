// Maintenance only. Review updated guides and licenses before committing the
// snapshot. Building Bitbay and starting a workspace never contact upstream.
import { writeFile } from "node:fs/promises";
import { starterSkills } from "../public/skills.js";

const files = {};
for (const { id, repo, ref, folder, license } of starterSkills) {
  if (!license) continue;
  const paths = { "UPSTREAM.md": folder + "/SKILL.md", LICENSE: license };
  if (id === "game-feel") paths.NOTICE = "NOTICE";
  if (id === "verify-local")
    paths["references/rust-toolbox.md"] =
      folder + "/references/rust-toolbox.md";
  for (const [path, source] of Object.entries(paths)) {
    const url = `https://raw.githubusercontent.com/${repo}/${ref}/${source}`;
    const response = await fetch(url);
    if (!response.ok) throw Error(url + " returned " + response.status);
    files[id + "/" + path] = await response.text();
  }
}
await writeFile(
  new URL("../server/skill-sources.json", import.meta.url),
  JSON.stringify(files, null, 2) + "\n",
);
