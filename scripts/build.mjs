import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

await rm("dist", { recursive: true, force: true });
await mkdir("dist");
for (const path of ["src", "public", "package.json", "package-lock.json"])
  await cp(path, join("dist", path), { recursive: true });

console.log("Built the bitbay Node application in dist/.");
