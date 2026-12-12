import { build } from "esbuild";
import { mkdir, cp, rm } from "node:fs/promises";
await mkdir("dist", { recursive: true });
await rm("dist/assets", { force: true, recursive: true });
await cp("public", "dist/assets", { recursive: true });
await cp("cli/internal/provider/runner.mjs", "dist/assets/bitbay-provider.mjs");
await build({
  entryPoints: ["web/app.jsx"],
  outfile: "dist/assets/app.js",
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
await build({
  entryPoints: ["server/cloud-worker.js"],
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
