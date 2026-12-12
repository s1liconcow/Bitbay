import { readFile } from "node:fs/promises";

export const version = process.env.BITBAY_VERSION ||
  (await readFile("cli/cmd/bitbay/VERSION", "utf8")).trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Use a semantic CLI version.");

export const directory = `dist/cli/v${version}`;
export const targets = ["darwin", "linux", "windows"].flatMap((os) =>
  ["arm64", "amd64"].map((arch) => {
    const stem = `bitbay_${version}_${os}_${arch}`;
    return { os, arch, stem, archive: stem + (os === "windows" ? ".zip" : ".tar.gz") };
  }),
);

export async function installer(file, bundled) {
  const source = await readFile("public/" + file, "utf8");
  return source
    .replaceAll("__BITBAY_VERSION__", version)
    .replaceAll("__BITBAY_DOWNLOAD_ORIGIN__", bundled ? "__BITBAY_ORIGIN__" : "https://bitbay.dchalloner.workers.dev");
}
