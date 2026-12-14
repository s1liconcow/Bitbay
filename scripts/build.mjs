import emojiData from "@emoji-mart/data" with { type: "json" };
import { emojiCatalog } from "../web/emoji.js";
import { build } from "esbuild";
import { mkdir, cp, rm, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { version, directory, targets, installer } from "./cli-release.mjs";
await mkdir("dist", { recursive: true });
await rm("dist/assets", { force: true, recursive: true });
await cp("public", "dist/assets", { recursive: true });
await cp("cli/internal/provider/runner.mjs", "dist/assets/bitbay-provider.mjs");
for (const file of ["bitbay-ssh.py", "release-targets.md"])
  await cp("cli/rollout/" + file, "dist/assets/" + file);
await build({
  entryPoints: ["cli/rollout/index.mjs"],
  outfile: "dist/assets/bitbay-release.mjs",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  minify: true,
});
// Deployments bundle verified binaries. Lightweight Node-only builds use the
// same version on the official Bitbay host and still log in to this workspace.
const bundled = existsSync(directory);
if (bundled) {
  const dest = `dist/assets/cli/v${version}`;
  await mkdir(dest, { recursive: true });
  const checksums = await readFile(directory + "/checksums.txt", "utf8");
  const archives = {};
  for (const { archive } of targets) {
    const bytes = await readFile(directory + "/" + archive);
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (!checksums.split("\n").includes(hash + "  " + archive))
      throw Error("CLI checksum mismatch for " + archive);
    archives[archive] = hash;
    await writeFile(dest + "/" + archive, bytes);
  }
  await writeFile(dest + "/checksums.txt", checksums);
  await writeFile("dist/assets/cli/latest.json", JSON.stringify({ version, archives }) + "\n");
}
for (const file of ["install.sh", "install.ps1"]) {
  await writeFile("dist/assets/" + file, await installer(file, bundled));
}
await build({
  entryPoints: ["web/app.jsx", "web/cli.jsx"],
  outdir: "dist/assets",
  define: { BITBAY_EMOJI_DATA: JSON.stringify(emojiCatalog(emojiData)) },
  banner: { js: "/* @emoji-mart/data\n" + await readFile("node_modules/@emoji-mart/data/LICENSE", "utf8") + "*/" },
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2022",
  jsxFactory: "h",
  jsxFragment: "Fragment",
  jsx: "automatic",
  jsxImportSource: "preact",
  legalComments: "none",
});
// A Worker version uploaded with keep_assets can refresh the workspace UI
// while retaining the existing CLI archives and installer assets.
const embedUI = process.env.BITBAY_EMBED_UI === "1";
await build({
  entryPoints: ["server/cloud-worker.js"],
  define: embedUI ? {
    BITBAY_EMBEDDED_UI: JSON.stringify({
      "/landing.html": await readFile("dist/assets/landing.html", "utf8"),
      "/landing.css": await readFile("dist/assets/landing.css", "utf8"),
      "/landing.js": await readFile("dist/assets/landing.js", "utf8"),
      "/index.html": await readFile("dist/assets/index.html", "utf8"),
      "/identity.html": await readFile("dist/assets/identity.html", "utf8"),
      "/identity.js": await readFile("dist/assets/identity.js", "utf8"),
      "/cli.html": await readFile("dist/assets/cli.html", "utf8"),
      "/branding.js": await readFile("dist/assets/branding.js", "utf8"),
      "/workflow.js": await readFile("dist/assets/workflow.js", "utf8"),
      "/themes.css": await readFile("dist/assets/themes.css", "utf8"),
      "/team.js": await readFile("dist/assets/team.js", "utf8"),
      "/rollouts.js": await readFile("dist/assets/rollouts.js", "utf8"),
      "/bitbay-release.mjs": await readFile("dist/assets/bitbay-release.mjs", "utf8"),
      "/bitbay-ssh.py": await readFile("dist/assets/bitbay-ssh.py", "utf8"),
      "/release-targets.md": await readFile("dist/assets/release-targets.md", "utf8"),
      "/templates.js": await readFile("dist/assets/templates.js", "utf8"),
      "/app.js": await readFile("dist/assets/app.js", "utf8"),
      "/app.css": await readFile("dist/assets/app.css", "utf8"),
      "/collaboration.css": await readFile("dist/assets/collaboration.css", "utf8"),
    }),
  } : {},
  outfile: "dist/worker.mjs",
  bundle: true,
  format: "esm",
  platform: "browser",
  conditions: ["worker", "browser"],
  external: ["node:*", "cloudflare:workers"],
  target: "es2022",
  minify: true,
  legalComments: "none",
});
