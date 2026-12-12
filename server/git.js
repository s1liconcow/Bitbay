import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { inflateSync, deflateSync } from "node:zlib";
import { byId, check, Problem } from "./domain.js";
import { event, readState, transact } from "./state.js";
import { starterFiles } from "./seed.js";
import { librarySkills } from "../public/skills.js";

export const zero = "0".repeat(40);
const sha1 = (b) => createHash("sha1").update(b).digest("hex");
const maxBytes = 8 * 1024 * 1024;
// A GitHub pack can hold many revisions of the same files as compact deltas.
// Bound the expanded history separately from the wire and single-object limits.
const maxHistoryBytes = 16 * 1024 * 1024;
const maxObjects = 1200;
export const validPath = (p) =>
  typeof p === "string" &&
  p.length <= 240 &&
  !/[\\\x00-\x1f\x7f]/.test(p) &&
  p
    .split("/")
    .every((x) => x && x !== "." && x !== ".." && !/^\.git$/i.test(x));
const objectKey = (repo, oid) =>
  "git/" + repo + "/objects/" + oid.slice(0, 2) + "/" + oid.slice(2);
const oidRE = /^[a-f0-9]{40}$/;
const types = ["", "commit", "tree", "blob", "tag"];
const fullObject = (type, body) =>
  Buffer.concat([
    Buffer.from(type + " " + body.length + "\0"),
    Buffer.from(body),
  ]);
export class GitStore {
  constructor(storage, repo) {
    this.storage = storage;
    this.repo = repo;
    this.cache = new Map();
  }
  async save(type, bytes) {
    const body = Buffer.from(bytes),
      raw = fullObject(type, body),
      oid = sha1(raw);
    if (!this.cache.has(oid)) {
      await this.storage.put(
        objectKey(this.repo, oid),
        new Uint8Array(deflateSync(raw)),
        { ifNoneMatch: "*" },
      );
      this.cache.set(oid, { type, body });
    }
    return oid;
  }
  async object(oid) {
    check(oidRE.test(oid), "Invalid Git object.", 400);
    if (this.cache.has(oid)) return this.cache.get(oid);
    const obj = await this.storage.get(objectKey(this.repo, oid));
    check(obj, "Git object not found.", 404);
    const b = inflateSync(
      Buffer.from(await new Response(obj.body).arrayBuffer()),
      { maxOutputLength: maxBytes + 128 },
    );
    const nul = b.indexOf(0),
      type = b.subarray(0, nul).toString().split(" ")[0],
      value = { type, body: b.subarray(nul + 1) };
    this.cache.set(oid, value);
    return value;
  }
  async entryAt(head, path) {
    check(validPath(path), "Invalid repository path.");
    const commit = await this.object(head);
    check(commit.type === "commit", "A commit is required.");
    let entry = { mode: "40000", oid: commitLinks(commit.body).tree };
    for (const name of path.split("/")) {
      if (entry?.mode !== "40000") return null;
      const tree = await this.object(entry.oid);
      check(tree.type === "tree", "Invalid Git tree.");
      entry = treeEntries(tree.body).find((e) => e.name === name);
    }
    return entry || null;
  }
  async files(head) {
    const commit = await this.object(head);
    check(commit.type === "commit", "A commit is required.");
    const out = {};
    const walk = async (tree, prefix, depth) => {
      check(depth < 40, "Git tree is too deep.");
      const obj = await this.object(tree);
      check(obj.type === "tree", "Invalid Git tree.");
      for (const entry of treeEntries(obj.body)) {
        const path = prefix + entry.name;
        check(validPath(path), "Unsupported file name.");
        if (entry.mode === "40000")
          await walk(entry.oid, path + "/", depth + 1);
        else
          Object.defineProperty(out, path, {
            value: { oid: entry.oid, mode: entry.mode },
            enumerable: true,
            configurable: true,
            writable: true,
          });
        check(
          Object.keys(out).length <= 1200,
          "Repository exceeds the MVP file limit.",
          413,
        );
      }
    };
    await walk(commitLinks(commit.body).tree, "", 0);
    return out;
  }
  async commit(files, parent, author, message, at = Date.now()) {
    const root = new Map();
    for (const [path, entry] of Object.entries(files)) {
      check(validPath(path), "Invalid repository path.");
      const parts = path.split("/");
      let dir = root;
      for (const part of parts.slice(0, -1)) {
        if (!dir.has(part)) dir.set(part, new Map());
        dir = dir.get(part);
        check(dir instanceof Map, "A file already occupies that directory.");
      }
      const name = parts.at(-1);
      check(!dir.has(name), "A directory already occupies that path.");
      dir.set(name, entry);
    }
    const writeTree = async (dir) => {
      const entries = [];
      for (const [name, entry] of dir) {
        const sub = entry instanceof Map,
          mode = sub ? "40000" : entry.mode,
          oid = sub ? await writeTree(entry) : entry.oid;
        entries.push({
          sort: Buffer.from(name + (sub ? "/" : "")),
          data: Buffer.concat([
            Buffer.from(mode + " " + name + "\0"),
            Buffer.from(oid, "hex"),
          ]),
        });
      }
      entries.sort((a, b) => Buffer.compare(a.sort, b.sort));
      return this.save("tree", Buffer.concat(entries.map((e) => e.data)));
    };
    const tree = await writeTree(root),
      identity =
        author.replace(/[<>\r\n]/g, "") +
        " <workspace@bitbay.local> " +
        Math.floor(at / 1000) +
        " +0000";
    const headers = [
      "tree " + tree,
      ...(parent ? ["parent " + parent] : []),
      "author " + identity,
      "committer " + identity,
    ];
    return this.save(
      "commit",
      Buffer.from(headers.join("\n") + "\n\n" + message.trim() + "\n"),
    );
  }
  async history(head, limit = 30) {
    const list = [];
    while (head && list.length < limit) {
      const c = await this.object(head),
        s = c.body.toString(),
        a = /^author (.+?) <[^>]*> (\d+) /m.exec(s);
      list.push({
        oid: head,
        author: a?.[1] || "Git author",
        at: Number(a?.[2] || 0) * 1000,
        message: s.split("\n\n").slice(1).join("\n\n").trim(),
      });
      head = commitLinks(c.body).parents[0];
    }
    return list;
  }
}
function treeEntries(b) {
  const entries = [];
  for (let i = 0; i < b.length;) {
    const space = b.indexOf(32, i),
      nul = b.indexOf(0, space + 1);
    check(
      space > i && nul > space && nul + 21 <= b.length,
      "Invalid Git tree.",
    );
    entries.push({
      mode: b.subarray(i, space).toString(),
      name: b.subarray(space + 1, nul).toString(),
      oid: b.subarray(nul + 1, nul + 21).toString("hex"),
    });
    i = nul + 21;
  }
  return entries;
}
function commitLinks(b) {
  const lines = b.toString().split("\n\n", 1)[0].split("\n");
  const tree = lines[0]?.slice(5),
    parents = lines
      .filter((l) => l.startsWith("parent "))
      .map((l) => l.slice(7));
  check(
    lines[0]?.startsWith("tree ") &&
      oidRE.test(tree) &&
      parents.every((x) => oidRE.test(x)),
    "Invalid Git commit.",
  );
  return { tree, parents };
}
export async function ensureRepo(storage, id) {
  const { state, publishSkills } = await readState(storage),
    r = byId(state.repos, id, "Repository");
  if (r.skillLibrary && publishSkills) {
    const initialized = await transact(storage, null, () => true);
    return byId(initialized.state.repos, id, "Repository");
  }
  if (r.refs.main) return r;
  const db = new GitStore(storage, id),
    files = {};
  for (const [path, source] of Object.entries(starterFiles(id)))
    files[path] = {
      oid: await db.save("blob", Buffer.from(source)),
      mode: "100644",
    };
  let head = await db.commit(
    files,
    null,
    "Bitbay",
    "Initialize " + id,
    r.created,
  );
  if (storage.demo && id === "vector-api") {
    files["src/validate.js"] = {
      mode: "100644",
      oid: await db.save(
        "blob",
        Buffer.from(
          'export function validRequestId(id) {\n  return typeof id === "string" && /^[a-z0-9-]{1,96}$/i.test(id);\n}\n',
        ),
      ),
    };
    head = await db.commit(
      files,
      head,
      "Maya Chen",
      "Tighten validation on edge requests",
      r.created + 3600000,
    );
  }
  const pending = state.runs.find(
    (run) =>
      run.sample && run.repo === id && run.status === "Review" && run.branch,
  );
  let reviewHead;
  if (pending) {
    const readme =
      starterFiles(id)["README.md"] +
      "\nThe events endpoint returns a text/event-stream response.\n";
    files["README.md"] = {
      mode: "100644",
      oid: await db.save("blob", Buffer.from(readme)),
    };
    files["src/events.js"] = {
      mode: "100644",
      oid: await db.save(
        "blob",
        Buffer.from(
          'export function eventStream(stream) {\n  return new Response(stream, {\n    headers: { "Content-Type": "text/event-stream" },\n  });\n}\n',
        ),
      ),
    };
    reviewHead = await db.commit(
      files,
      head,
      "Claude",
      "Add streaming to the events API",
      r.created + 7200000,
    );
  }
  const result = await transact(storage, null, (s) => {
    const repo = byId(s.repos, id, "Repository");
    if (repo.refs.main) return undefined;
    repo.refs.main = head;
    if (pending && reviewHead) {
      const run = s.runs.find((run) => run.id === pending.id);
      if (run?.status === "Review") {
        repo.refs[run.branch] = reviewHead;
        run.head = reviewHead;
        run.base = head;
      }
    }
    return true;
  });
  return byId(result.state.repos, id, "Repository");
}
export async function repoView(
  storage,
  id,
  branch,
  path,
  compare = false,
  session = null,
) {
  const repo = await ensureRepo(storage, id);
  let baseHead = repo.refs.main,
    head = Object.hasOwn(repo.refs, branch) && repo.refs[branch];
  if (session) {
    const run = byId((await readState(storage)).state.runs, session, "Session");
    check(
      run.repo === id && run.head && run.base,
      "Session comparison not found.",
      404,
    );
    head = run.head;
    baseHead = run.base;
  }
  check(head, "Branch not found.", 404);
  const db = new GitStore(storage, id),
    files = await db.files(head),
    result = {
      repo: id,
      branch,
      head,
      refs: repo.refs,
      files: Object.keys(files).sort(),
      commits: await db.history(head),
    };
  const content = async (entry) => {
    if (!entry) return "";
    if (!["100644", "100755"].includes(entry.mode)) return null;
    const { body } = await db.object(entry.oid);
    if (body.length > 180000 || body.includes(0)) return null;
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(body);
    } catch {
      return null;
    }
  };
  if (path && !compare) {
    check(Object.hasOwn(files, path), "File not found.", 404);
    result.content = await content(files[path]);
  }
  if (compare) {
    const base = await db.files(baseHead);
    const paths = [
      ...new Set([...Object.keys(base), ...Object.keys(files)]),
    ].filter(
      (k) => base[k]?.oid !== files[k]?.oid || base[k]?.mode !== files[k]?.mode,
    );
    result.changes = paths.map((path) => ({
      path,
      status: !base[path] ? "Added" : !files[path] ? "Deleted" : "Modified",
    }));
    if (path || paths[0]) {
      const selected = path || paths[0];
      check(paths.includes(selected), "Changed file not found.", 404);
      result.diff = {
        path: selected,
        before: await content(base[selected]),
        after: await content(files[selected]),
      };
    }
  }
  return result;
}
// Compare the selected file with main, even if unrelated files have changed.
// The head lets readers ignore a stale index after any other ref update.
export function indexSkills(repo, files) {
  repo.skillIndex = {
    head: repo.refs.main,
    blobs: Object.fromEntries(
      librarySkills(repo)
        .filter((s) => ["100644", "100755"].includes(files[s.path]?.mode))
        .map((s) => [s.path, files[s.path].oid]),
    ),
  };
}
export async function editFile(storage, user, b) {
  const current = await readState(storage);
  const prior = current.state.receipts.find(
    (receipt) => receipt.id === b.requestId,
  );
  if (prior) return { state: current.state, result: prior.result };
  const r = await ensureRepo(storage, b.repo),
    branch = b.branch || "main";
  check(
    !branch.startsWith("runs/"),
    "Agent review branches are read-only in the editor.",
    403,
  );
  check(
    Object.hasOwn(r.refs, branch) && r.refs[branch] === b.base,
    "Branch has changed. Reopen the file and try again.",
    409,
  );
  check(
    validPath(b.path) &&
      typeof b.content === "string" &&
      Buffer.byteLength(b.content) <= 180000,
    "Choose a text file under 180 KB.",
  );
  const db = new GitStore(storage, r.id),
    files = await db.files(b.base);
  check(
    !Object.hasOwn(files, b.path) ||
      ["100644", "100755"].includes(files[b.path].mode),
    "This file type cannot be edited.",
  );
  const blob = await db.save("blob", Buffer.from(b.content));
  Object.defineProperty(files, b.path, {
    value: { oid: blob, mode: files[b.path]?.mode || "100644" },
    enumerable: true,
    configurable: true,
  });
  const head = await db.commit(files, b.base, user.name, b.message);
  return transact(storage, b.requestId, (s) => {
    const repo = byId(s.repos, b.repo, "Repository");
    check(
      repo.refs[branch] === b.base,
      "Branch has changed. Reopen the file and try again.",
      409,
    );
    repo.refs[branch] = head;
    if (repo.skillLibrary && branch === "main") indexSkills(repo, files);
    event(
      s,
      "git",
      user.name,
      "committed to " + branch,
      b.message,
      repo.name,
      repo.id,
    );
    return { head };
  });
}
export async function reachable(db, heads, skip = []) {
  const seen = new Set(skip),
    todo = heads.slice(),
    objects = [];
  let total = 0;
  while (todo.length) {
    const oid = todo.pop();
    if (seen.has(oid)) continue;
    seen.add(oid);
    check(
      objects.length < maxObjects,
      "Git history exceeds 1,200 objects.",
      413,
    );
    const obj = await db.object(oid);
    total += obj.body.length;
    check(total <= maxHistoryBytes, "Git history exceeds 16 MiB.", 413);
    objects.push({ oid, ...obj });
    if (obj.type === "commit") {
      const l = commitLinks(obj.body);
      todo.push(l.tree, ...l.parents);
    }
    if (obj.type === "tree")
      todo.push(
        ...treeEntries(obj.body)
          .filter((e) => e.mode !== "160000")
          .map((e) => e.oid),
      );
  }
  return objects;
}
async function ancestor(db, old, head) {
  const seen = new Set(),
    todo = [head];
  while (todo.length && seen.size <= maxObjects) {
    const oid = todo.pop();
    if (oid === old) return true;
    if (seen.has(oid)) continue;
    seen.add(oid);
    const c = await db.object(oid);
    todo.push(...commitLinks(c.body).parents);
  }
  return false;
}
export const pkt = (s) => {
  const b = Buffer.from(s);
  return Buffer.concat([
    Buffer.from((b.length + 4).toString(16).padStart(4, "0")),
    b,
  ]);
};
export const flush = Buffer.from("0000");
export function unpackLines(b) {
  let i = 0;
  const lines = [];
  while (i + 4 <= b.length) {
    const hdr = b.subarray(i, i + 4).toString();
    check(/^[0-9a-f]{4}$/i.test(hdr), "Invalid Git packet.");
    const n = parseInt(hdr, 16);
    i += 4;
    if (n === 0) break;
    check(n >= 4 && i + n - 4 <= b.length, "Incomplete Git packet.");
    lines.push(
      b
        .subarray(i, i + n - 4)
        .toString()
        .replace(/\n$/, ""),
    );
    i += n - 4;
  }
  return { lines, offset: i };
}
function makePack(objects) {
  const header = Buffer.alloc(12);
  header.write("PACK");
  header.writeUInt32BE(2, 4);
  header.writeUInt32BE(objects.length, 8);
  const chunks = [header];
  let total = 0;
  for (const { type, body } of objects) {
    total += body.length;
    check(total <= maxHistoryBytes, "Git history exceeds 16 MiB.", 413);
    let size = body.length,
      byte = (types.indexOf(type) << 4) | (size & 15);
    size = Math.floor(size / 16);
    const h = [];
    while (size) {
      h.push(byte | 128);
      byte = size & 127;
      size = Math.floor(size / 128);
    }
    h.push(byte);
    chunks.push(Buffer.from(h), deflateSync(body));
  }
  const data = Buffer.concat(chunks);
  return Buffer.concat([data, Buffer.from(sha1(data), "hex")]);
}
function applyDelta(base, delta) {
  let i = 0;
  const next = () => {
    check(i < delta.length, "Incomplete Git delta.");
    return delta[i++];
  };
  const size = () => {
    let n = 0,
      m = 1,
      v;
    do {
      v = next();
      n += (v & 127) * m;
      m *= 128;
      check(m <= 2 ** 42, "Invalid delta size.");
    } while (v & 128);
    return n;
  };
  check(size() === base.length, "Invalid delta base.");
  const target = size();
  check(target <= maxBytes, "Git object too large.", 413);
  const out = Buffer.alloc(target);
  let at = 0;
  while (i < delta.length) {
    const code = next();
    if (code & 128) {
      let offset = 0,
        len = 0;
      for (let bit = 0; bit < 4; bit++)
        if (code & (1 << bit)) offset += next() * 256 ** bit;
      for (let bit = 0; bit < 3; bit++)
        if (code & (16 << bit)) len += next() * 256 ** bit;
      len ||= 65536;
      check(
        offset + len <= base.length && at + len <= target,
        "Invalid delta copy.",
      );
      base.copy(out, at, offset, offset + len);
      at += len;
    } else {
      check(
        code > 0 && i + code <= delta.length && at + code <= target,
        "Invalid delta insert.",
      );
      delta.copy(out, at, i, i + code);
      at += code;
      i += code;
    }
  }
  check(at === target, "Invalid delta length.");
  return out;
}
async function readPack(db, b, expandedLimit = maxBytes) {
  check(
    b.length >= 32 &&
      b.toString("ascii", 0, 4) === "PACK" &&
      [2, 3].includes(b.readUInt32BE(4)) &&
      sha1(b.subarray(0, -20)) === b.subarray(-20).toString("hex"),
    "Invalid Git pack.",
  );
  const count = b.readUInt32BE(8);
  check(count <= maxObjects, "Git transfer exceeds 1,200 objects.", 413);
  let i = 12,
    total = 0;
  const entries = [],
    offsets = new Map(),
    ids = new Map();
  for (let n = 0; n < count; n++) {
    const offset = i,
      v = b[i++],
      type = (v >> 4) & 7;
    let length = v & 15,
      byte = v,
      scale = 16;
    while (byte & 128) {
      check(i < b.length - 20 && scale < 2 ** 36, "Invalid pack header.");
      byte = b[i++];
      length += (byte & 127) * scale;
      scale *= 128;
    }
    check(
      length <= maxBytes && length <= expandedLimit - total,
      "Git data exceeds the object or transfer size limit.",
      413,
    );
    let base = null;
    if (type === 6) {
      let d = b[i++],
        dist = d & 127;
      while (d & 128) {
        check(i < b.length - 20, "Invalid delta offset.");
        d = b[i++];
        dist = (dist + 1) * 128 + (d & 127);
      }
      base = offset - dist;
    } else if (type === 7) {
      base = b.subarray(i, i + 20).toString("hex");
      i += 20;
    } else check(type >= 1 && type <= 4, "Unsupported Git object.");
    const inflated = inflateSync(b.subarray(i, -20), {
      info: true,
      maxOutputLength: Math.max(1, length),
    });
    const data = inflated.buffer;
    i += inflated.engine.bytesWritten;
    check(
      data.length === length && i <= b.length - 20,
      "Invalid packed object.",
    );
    total += length;
    const entry = { offset, type, base, data };
    entries.push(entry);
    offsets.set(offset, entry);
  }
  check(i === b.length - 20, "Invalid pack boundary.");
  const resolved = new Set();
  // Count resolved object bytes independently of the encoded delta program.
  total = 0;
  while (resolved.size < entries.length) {
    const prev = resolved.size;
    for (const e of entries) {
      if (resolved.has(e)) continue;
      let type = types[e.type],
        body = e.data;
      if (e.base !== null) {
        let ref =
          typeof e.base === "number"
            ? offsets.get(e.base)?.value
            : ids.get(e.base);
        if (!ref && typeof e.base === "string") {
          try {
            ref = await db.object(e.base);
          } catch (err) {
            if (err.status !== 404) throw err;
          }
        }
        if (!ref) continue;
        type = ref.type;
        body = applyDelta(ref.body, body);
      }
      total += body.length;
      check(total <= expandedLimit, "Expanded Git history exceeds " + expandedLimit / 1048576 + " MiB.", 413);
      const oid = await db.save(type, body);
      e.value = db.cache.get(oid);
      e.data = null;
      ids.set(oid, e.value);
      resolved.add(e);
    }
    check(resolved.size > prev, "Missing Git delta base.");
  }
}
// A full fetch (no "have" lines) needs no local delta bases. Validate the
// entire advertised history before writing objects or publishing a ref.
export async function importPack(storage, repo, pack, head, previous) {
  const writes = new Map();
  const db = new GitStore({
    get: async () => null,
    put: (key, ...args) => writes.set(key, args),
  }, repo);
  let objects, files;
  try {
    await readPack(db, pack, maxHistoryBytes);
    objects = await reachable(db, [head]);
    files = await db.files(head);
  } catch (e) {
    if (e instanceof Problem && e.status === 413) throw e;
    throw new Problem("GitHub sent incomplete or unsupported Git data.", 422);
  }
  if (previous) {
    check(await ancestor(db, previous, head),
      "Pull would overwrite Bitbay commits. Push first or merge the branches in Git.", 409);
    const known = new Set((await reachable(db, [previous])).map(o => o.oid));
    objects = objects.filter(o => !known.has(o.oid));
  }
  for (let i = 0; i < objects.length; i += 6) {
    await Promise.all(objects.slice(i, i + 6).map(({ oid }) => {
      const key = objectKey(repo, oid);
      return storage.put(key, ...writes.get(key));
    }));
  }
  return files;
}

export async function exportPack(storage, repo, head, previous) {
  const db = new GitStore(storage, repo);
  const known = [];
  if (previous) {
    check(await ancestor(db, previous, head),
      "Push would overwrite GitHub commits. Pull first or merge the branches in Git.", 409);
    // Stop at GitHub's existing tip and skip unchanged files without loading
    // the whole remote history or fetching every blob from R2.
    const files = await db.files(previous);
    known.push(previous, ...Object.values(files).map(f => f.oid));
  }
  const pack = makePack(await reachable(db, [head], known));
  check(pack.length <= maxBytes, "GitHub push exceeds 8 MiB.", 413);
  return pack;
}

export async function boundedBytes(request, limit = maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body || []) {
    size += chunk.length;
    check(size <= limit, "Request is too large.", 413);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
const gitResponse = (b, type) =>
  new Response(b, {
    headers: { "Content-Type": type, "Cache-Control": "no-store" },
  });
export async function transport(request, storage, repoId, path, auth) {
  const repo = await ensureRepo(storage, repoId),
    db = new GitStore(storage, repoId),
    url = new URL(request.url);
  if (request.method === "GET" && path === "info/refs") {
    const service = url.searchParams.get("service");
    if (!service)
      return gitResponse(
        Object.entries(repo.refs)
          .map(([k, v]) => v + "\trefs/heads/" + k + "\n")
          .join(""),
        "text/plain",
      );
    check(
      ["git-upload-pack", "git-receive-pack"].includes(service),
      "Unsupported Git service.",
    );
    const pull = service === "git-upload-pack";
    check(pull || auth.write, "Read-only repository credential.", 403);
    const lines = [pkt("# service=" + service + "\n"), flush];
    if (pull)
      lines.push(
        pkt(
          repo.refs.main +
            " HEAD\0symref=HEAD:refs/heads/main agent=bitbay/1\n",
        ),
      );
    Object.entries(repo.refs).forEach(([k, v], i) =>
      lines.push(
        pkt(
          v +
            " refs/heads/" +
            k +
            (!pull && !i ? "\0report-status ofs-delta agent=bitbay/1" : "") +
            "\n",
        ),
      ),
    );
    return gitResponse(
      Buffer.concat([...lines, flush]),
      "application/x-" + service + "-advertisement",
    );
  }
  if (request.method === "GET" && path === "HEAD")
    return gitResponse("ref: refs/heads/main\n", "text/plain");
  if (
    request.method === "GET" &&
    /^objects\/[0-9a-f]{2}\/[0-9a-f]{38}$/.test(path)
  ) {
    const o = await storage.get("git/" + repoId + "/" + path);
    check(o, "Object not found.", 404);
    return gitResponse(o.body, "application/octet-stream");
  }
  if (request.method === "GET" && path === "objects/info/packs")
    return gitResponse("\n", "text/plain");
  check(request.method === "POST", "Git endpoint not found.", 404);
  const bytes = await boundedBytes(request),
    { lines, offset } = unpackLines(bytes);
  if (path === "git-upload-pack") {
    const wants = lines
      .filter((l) => l.startsWith("want "))
      .map((l) => l.split(" ")[1]);
    check(
      wants.length && wants.every((h) => Object.values(repo.refs).includes(h)),
      "Unknown Git ref.",
    );
    const done = bytes.subarray(offset).includes(Buffer.from("done\n"));
    const response = done
      ? Buffer.concat([pkt("NAK\n"), makePack(await reachable(db, wants))])
      : pkt("NAK\n");
    return gitResponse(response, "application/x-git-upload-pack-result");
  }
  check(
    path === "git-receive-pack" && auth.write,
    "Push is not permitted.",
    403,
  );
  // Before streaming a push larger than http.postBuffer, Git probes receive-pack
  // with a single flush packet. The ref command and pack arrive in the next POST.
  if (bytes.equals(flush))
    return gitResponse(null, "application/x-git-receive-pack-result");
  check(lines.length === 1, "Push one branch at a time.");
  const [old, head, ref] = lines[0].split("\0")[0].split(" ");
  const branch = ref?.slice(11);
  check(ref?.startsWith("refs/heads/"), "Invalid branch.");
  check(
    branch &&
      /^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,100}$/.test(branch) &&
      !branch.includes("..") &&
      !branch.includes("//") &&
      !branch.endsWith("/") &&
      !Object.hasOwn(Object.prototype, branch),
    "Invalid branch.",
  );
  check(
    oidRE.test(old) && oidRE.test(head) && head !== zero,
    "Branch deletion is unavailable.",
  );
  check(
    auth.branch ? auth.branch === branch : !branch.startsWith("runs/"),
    "Agent review branches are reserved for their active run.",
    403,
  );
  try {
    if (bytes.length > offset) await readPack(db, bytes.subarray(offset));
    check(
      (await db.object(head)).type === "commit",
      "Branch must point to a commit.",
    );
    await reachable(db, [head]);
    if (old !== zero)
      check(await ancestor(db, old, head), "Non-fast-forward update.", 409);
    if (auth.base)
      check(
        await ancestor(db, auth.base, head),
        "Review must descend from the assigned base commit.",
        409,
      );
    const skillFiles =
      repo.skillLibrary && branch === "main" && (await db.files(head));
    await transact(storage, null, (s) => {
      auth.recheck?.(s);
      const r = byId(s.repos, repoId, "Repository");
      check(
        (Object.hasOwn(r.refs, branch) ? r.refs[branch] : zero) === old,
        "Branch changed. Fetch and retry.",
        409,
      );
      r.refs[branch] = head;
      if (skillFiles) indexSkills(r, skillFiles);
      event(
        s,
        "git",
        auth.name,
        "pushed to " + branch,
        "Updated " + r.name + " at " + head.slice(0, 7),
        r.name,
        r.id,
      );
      return true;
    });
    return gitResponse(
      Buffer.concat([pkt("unpack ok\n"), pkt("ok " + ref + "\n"), flush]),
      "application/x-git-receive-pack-result",
    );
  } catch (e) {
    const message =
      e instanceof Problem ? e.message : "Invalid or unsupported Git pack.";
    return gitResponse(
      Buffer.concat([
        pkt("unpack " + message + "\n"),
        pkt("ng " + ref + " " + message + "\n"),
        flush,
      ]),
      "application/x-git-receive-pack-result",
    );
  }
}
