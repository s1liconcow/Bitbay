import { demoReports } from "./demo.js";
import { requiredFiles, missingFiles } from "./requirements.js";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { byId, check } from "./domain.js";
import { readState, transact } from "./state.js";
import { GitStore, validPath, boundedBytes } from "./git.js";
export const digest = (bytes) =>
  createHash("sha256").update(bytes).digest("hex");
export function imageType(bytes) {
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
    return "image/jpeg";
  if (
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  return null;
}
export async function putEvidence(storage, name, input, kind = "file") {
  check(typeof name === "string" && validPath(name), "Invalid artifact name.");
  const bytes = Buffer.from(input);
  check(
    bytes.length <= 20 * 1024 * 1024,
    "Artifacts are limited to 20 MB.",
    413,
  );
  const sha = digest(bytes),
    mime =
      imageType(bytes) ||
      (/\.(txt|md|log|json|csv)$/i.test(name)
        ? "text/plain"
        : "application/octet-stream");
  await storage.put("delivery/blobs/" + sha, bytes, {
    ifNoneMatch: "*",
  });
  return {
    id: crypto.randomUUID(),
    name,
    sha,
    size: bytes.length,
    mime,
    kind: mime.startsWith("image/") ? "screenshot" : kind,
    at: Date.now(),
  };
}
async function stored(storage, sha) {
  const obj = await storage.get("delivery/blobs/" + sha);
  check(obj, "Artifact content was not found.", 404);
  return obj;
}
export async function providerArtifact(storage, cred, req, url, verify) {
  const run = url.searchParams.get("run"),
    lease = req.headers.get("X-Run-Lease"),
    name = url.searchParams.get("name");
  check(validPath(name), "Invalid artifact name.");
  const valid = (s) => {
    const r = verify(s, cred, run, lease);
    return r;
  };
  valid((await readState(storage)).state);
  const bytes = await boundedBytes(req, 20 * 1024 * 1024),
    file = await putEvidence(storage, name, bytes);
  const res = await transact(storage, null, (s) => {
    const r = valid(s);
    const list = (r.artifacts || []).filter((a) => a.name !== name);
    check(
      list.length < 16 &&
        list.reduce((sum, a) => sum + a.size, 0) + file.size <=
          40 * 1024 * 1024,
      "Session artifact limit reached.",
      413,
    );
    const prior = r.artifacts?.find(
      (a) => a.name === name && a.sha === file.sha,
    );
    if (prior) return { id: prior.id };
    r.artifacts = [...list, file];
    return { id: file.id };
  });
  return res.result;
}
// Resolve legacy artifacts too. Never serve an uploaded MIME declaration
// verbatim. Text is escaped in the viewer and HTML has a separate sandbox.
function previewType(file) {
  if (["image/png", "image/jpeg", "image/webp"].includes(file.mime)) return file.mime;
  if (/\.html?$/i.test(file.name)) return "text/html";
  if (file.mime === "text/plain" || /\.(txt|mdx?|log|jsonl?|csv|tsv|xml|svg|css|[cm]?[jt]sx?|py|go|sql|rs|sh|ya?ml|toml|diff|patch)$/i.test(file.name))
    return "text/plain";
  return null;
}
export async function artifactResponse(storage, id, preview) {
  const { state } = await readState(storage);
  const file = [...state.runs, ...(state.work || []).filter((w) => w.kind === "chief")]
    .flatMap((r) => r.artifacts || [])
    .find((a) => a.id === id);
  check(file, "Artifact not found.", 404);
  const obj = storage.demo && file.sample && Object.hasOwn(demoReports, file.name)
    ? { body: demoReports[file.name] }
    : await stored(storage, file.sha);
  const inline = preview && previewType(file);
  return new Response(obj.body, {
    headers: {
      "Content-Type": inline || "application/octet-stream",
      "Content-Disposition":
        (inline ? "inline" : "attachment") +
        "; filename*=UTF-8''" +
        encodeURIComponent(file.name.split("/").at(-1)),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
      "Referrer-Policy": "no-referrer",
    },
  });
}
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function crc32(bytes) {
  let n = 0xffffffff;
  for (const v of bytes) n = crcTable[(n ^ v) & 255] ^ (n >>> 8);
  return (n ^ 0xffffffff) >>> 0;
}
// ZIP's stored method preserves binary bytes and does not require a ZIP dependency.
function zip(entries) {
  const files = [],
    central = [];
  let offset = 0,
    total = 0;
  for (const [name, bytes] of entries) {
    const n = Buffer.from(name),
      crc = crc32(bytes),
      h = Buffer.alloc(30),
      d = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x800, 6);
    h.writeUInt16LE(33, 12);
    h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(bytes.length, 18);
    h.writeUInt32LE(bytes.length, 22);
    h.writeUInt16LE(n.length, 26);
    d.writeUInt32LE(0x02014b50);
    d.writeUInt16LE(20, 4);
    h.copy(d, 6, 4, 28);
    d.writeUInt32LE(offset, 42);
    files.push(h, n, bytes);
    central.push(d, n);
    offset += h.length + n.length + bytes.length;
    total += d.length + n.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(total, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...central, end]);
}
export async function packageRelease(storage, i, run, builder, reviews = []) {
  const db = new GitStore(storage, run.repo),
    files = await db.files(run.head),
    entries = [],
    inventory = [];
  check(
    !builder.check || (builder.check.passed && builder.check.head === run.head),
    "The provider acceptance check did not pass on the approved commit. Request a revision.",
    409,
  );
  const missing = missingFiles(
    requiredFiles(i, builder.steers),
    files,
    builder.artifacts,
  );
  check(
    !missing.length,
    "The approved candidate is missing required files: " +
      missing.join(", ") +
      ". Request a revision.",
    409,
  );
  let size = 0;
  for (const [name, f] of Object.entries(files)) {
    const { body } = await db.object(f.oid);
    size += body.length;
    check(size <= 32 * 1024 * 1024, "Release source exceeds 32 MB.", 413);
    entries.push(["source/" + name, body]);
    inventory.push({ name, oid: f.oid, size: body.length });
  }
  for (const a of builder.artifacts || []) {
    const obj = await stored(storage, a.sha);
    entries.push([
      "artifacts/" + a.name,
      Buffer.from(await new Response(obj.body).arrayBuffer()),
    ]);
  }
  const evidence = [];
  for (const r of reviews) {
    const a = r.artifacts?.[0];
    if (!a) continue;
    const obj = await stored(storage, a.sha);
    const file = "reviews/" + r.role + ".md";
    entries.push([
      file,
      Buffer.from(await new Response(obj.body).arrayBuffer()),
    ]);
    evidence.push({
      role: r.role,
      session: r.id,
      verdict: r.verdict,
      head: r.head,
      file,
      sha: a.sha,
    });
  }
  const id = "rel-" + run.id.slice(4);
  const manifest = {
    id,
    issue: i.id,
    repo: run.repo,
    head: run.head,
    cycle: run.cycle,
    approvedBy: i.flow.approval.name,
    ...(builder.check ? { providerCheck: builder.check } : {}),
    reviews: evidence,
    ...(run.steers?.length
      ? {
          releaseNotes: run.steers.map((note) => ({
            by: note.by,
            text: note.text,
          })),
        }
      : {}),
    source: inventory,
    artifacts: (builder.artifacts || []).map(({ name, sha, size }) => ({
      name,
      sha,
      size,
    })),
  };
  entries.push([
    "release.json",
    Buffer.from(JSON.stringify(manifest, null, 2)),
  ]);
  const archive = zip(entries),
    sha = digest(archive);
  await storage.put("delivery/blobs/" + sha, archive, {
    ifNoneMatch: "*",
  });
  return {
    id,
    repo: run.repo,
    issue: i.id,
    head: run.head,
    cycle: run.cycle,
    created: Date.now(),
    sha,
    size: archive.length,
    files: inventory.length,
    artifacts: manifest.artifacts.length,
    downloads: 0,
    errors: 0,
  };
}
export async function releaseDownload(storage, id, repoName, method) {
  const { state } = await readState(storage);
  if (id === "latest")
    id = byId(state.repos, repoName, "Repository").latestRelease;
  const release = byId(state.releases || [], id, "Release"),
    obj = await storage.get("delivery/blobs/" + release.sha);
  if (method !== "HEAD")
    await transact(storage, null, (s) => {
      const r = byId(s.releases, id, "Release");
      if (obj) r.downloads++;
      else r.errors++;
      return {};
    });
  check(obj, "Release package is unavailable.", 503);
  return new Response(method === "HEAD" ? null : obj.body, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition":
        'attachment; filename="' +
        release.repo +
        "-" +
        release.head.slice(0, 10) +
        '.zip"',
      "Content-Length": String(release.size),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
export async function sampleImpact(storage, release) {
  const start = Date.now(),
    obj = await storage.get("delivery/blobs/" + release.sha);
  const sha =
    obj && digest(Buffer.from(await new Response(obj.body).arrayBuffer()));
  return {
    at: Date.now(),
    available: !!obj,
    integrity: sha === release.sha,
    latencyMs: Date.now() - start,
    downloads: release.downloads,
    errors: release.errors,
  };
}
