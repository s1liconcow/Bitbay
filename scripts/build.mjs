import {
  readFile,
  writeFile,
  mkdir,
  readdir,
  copyFile,
} from "node:fs/promises";
import { extname, join, relative } from "node:path";
const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
const assets = {};
async function collect(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collect(path);
      continue;
    }
    const bytes = await readFile(path),
      ext = extname(path),
      binary = ext === ".woff2";
    assets["/" + relative("public", path).replaceAll("\\", "/")] = [
      mime[ext] || "text/plain",
      binary ? bytes.toString("base64") : bytes.toString("utf8"),
      binary,
    ];
  }
}
await collect("public");
const modules = [];
for (const file of ["src/seed.js", "src/domain.js", "src/server.js"])
  modules.push(
    (await readFile(file, "utf8"))
      .replace(/^import\s+[^;]*;\s*/gm, "")
      .replace(/^export /gm, ""),
  );
modules.push("const ASSETS = " + JSON.stringify(assets) + ";");
modules.push(`export default { async fetch(request,env) {
  const url=new URL(request.url);
  if(url.pathname.startsWith("/api/")) return handleApi(request,env);
  const asset=ASSETS[url.pathname==="/"?"/index.html":url.pathname];
  if(!asset||!["GET","HEAD"].includes(request.method))return new Response("Not found",{status:404});
  const body=asset[2]?Uint8Array.from(atob(asset[1]),c=>c.charCodeAt(0)):asset[1];
  return new Response(request.method==="HEAD"?null:body,{headers:{"Content-Type":asset[0],"Cache-Control":"private, no-cache","X-Content-Type-Options":"nosniff","Referrer-Policy":"same-origin"}});
}};`);
await mkdir("dist/server", { recursive: true });
await mkdir("dist/.openai", { recursive: true });
await writeFile("dist/server/index.js", modules.join("\n\n"));
await copyFile(".openai/hosting.json", "dist/.openai/hosting.json");
console.log(
  "Built the Foundry Worker with " +
    Object.keys(assets).length +
    " embedded assets.",
);
