import { build } from "esbuild";
import { copyFile, readFile, readdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { brotliCompressSync } from "node:zlib";

await copyFile(process.execPath, "payload/node");
await copyFile("../../node_modules/@cloudflare/workerd-linux-64/bin/workerd", "payload/workerd");
const { metafile } = await build({
  entryPoints: ["app.mjs"], outfile: "payload/app.cjs",
  platform: "node", target: "node24", format: "cjs",
  bundle: true, minify: true, legalComments: "eof", metafile: true,
  define: {
    BITBAY_BINDINGS: JSON.stringify(await readFile("bindings.js", "utf8")),
    "process.env.WS_NO_BUFFER_UTIL": "true",
    "process.env.WS_NO_UTF_8_VALIDATE": "true",
  },
});

// Compress immutable UI files once. Never compress responses with secrets
// or the installer and branded pages that the Worker rewrites per request.
const br = {};
for (const file of await readdir("../../dist/assets")) {
  if (!/\.(m?js|css)$/.test(file)) continue;
  const raw = await readFile("../../dist/assets/" + file);
  if (raw.length > 1024) br["/" + file] = brotliCompressSync(raw).toString("base64");
}
await writeFile("payload/br.json", JSON.stringify(br));

const notices = [
  "Node.js " + process.version + " (notices from v24.22.3)",
  await readFile("licenses/node.txt", "utf8"),
  "workerd 1.20261201.1, Copyright Cloudflare, Inc.",
  await readFile("licenses/workerd.txt", "utf8"),
];
function go(cwd, ...args) {
  return execFileSync("go", args, { cwd, encoding: "utf8" }).trim();
}
notices.push("Go", await readFile(join(go(".", "env", "GOROOT"), "LICENSE"), "utf8"));
const modules = new Map();
for (const cwd of [".", "../../cli"]) {
  const rows = go(cwd, "list", "-deps", "-f",
    "{{with .Module}}{{if .Version}}{{.Path}}@{{.Version}}\t{{.Dir}}{{end}}{{end}}",
    cwd === "." ? "." : "./cmd/bitbay");
  for (const row of rows.split("\n")) {
    const [name, dir] = row.split("\t");
    if (dir) modules.set(name, dir);
  }
}
for (const file of Object.keys(metafile.inputs)) {
  const module = /^(.+node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(file);
  if (module) modules.set(module[2], module[1]);
}
for (const name of ["preact", "lucide-preact", "@emoji-mart/data", "@modelcontextprotocol/sdk", "ws"])
  modules.set(name, "../../node_modules/" + name);
for (const [name, dir] of [...modules].sort()) {
  notices.push(name);
  for (const file of (await readdir(dir)).sort())
    if (/^(licen[sc]e|copying|notice)(\.(md|txt))?$/i.test(file))
      notices.push(await readFile(join(dir, file), "utf8"));
}
await writeFile("payload/NOTICES.txt", notices.join("\n\n"));
