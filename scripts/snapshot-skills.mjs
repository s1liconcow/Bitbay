// Maintenance only. Review updated guides and licenses before committing the
// snapshot. Building Bitbay and starting a workspace never contact upstream.
import { writeFile } from "node:fs/promises";

const sources = [
  [
    "pbakaus/impeccable",
    "d5d8b7526ed8818e8715ae446ed60dc3d949c900",
    ".agents/skills/impeccable",
  ],
  [
    "xikhar/pixelcore",
    "d6ed15e496217985402e6ef0f6c37bb6d35d7b42",
    "skills/pixelcore",
  ],
  [
    "s1liconcow/verify-local",
    "bc9203e25b5e1164aac88346faa6bcfda32dc078",
    "skills/verify-local",
  ],
];
const files = {};
for (const [repo, ref, folder] of sources) {
  const name = repo.split("/")[1];
  const paths = { "UPSTREAM.md": folder + "/SKILL.md", LICENSE: "LICENSE" };
  if (name === "verify-local")
    paths["references/rust-toolbox.md"] =
      folder + "/references/rust-toolbox.md";
  for (const [path, source] of Object.entries(paths)) {
    const url = `https://raw.githubusercontent.com/${repo}/${ref}/${source}`;
    const response = await fetch(url);
    if (!response.ok) throw Error(url + " returned " + response.status);
    files[name + "/" + path] = await response.text();
  }
}
await writeFile(
  new URL("../server/skill-sources.json", import.meta.url),
  JSON.stringify(files, null, 2) + "\n",
);
