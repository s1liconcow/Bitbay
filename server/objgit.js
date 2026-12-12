import { Buffer } from "node:buffer";
import { check, Problem } from "./domain.js";
import { boundedBytes, flush, pkt, unpackLines, zero } from "./git-wire.js";

// ObjGit's stock authorizer permits anonymous access. Only the private gateway
// gets the service credential. Never forward a Git client's URL or headers.
export function objGitBackend(env) {
  const { OBJGIT_URL: url, OBJGIT_TOKEN: token, OBJGIT_WORKSPACE: workspace } = env;
  if (!url && !token && !workspace) return;
  const endpoint = URL.canParse(url) && new URL(url);
  const local = endpoint && ["127.0.0.1", "[::1]", "localhost"].includes(endpoint.hostname);
  check(
    endpoint && !endpoint.username && !endpoint.password && !endpoint.search &&
      !endpoint.hash && endpoint.pathname === "/" &&
      (endpoint.protocol === "https:" || (local && endpoint.protocol === "http:")) &&
      (local || token?.trim()),
    "Configure a private HTTPS ObjGit origin and gateway token.", 503,
  );
  return (tenant) => {
    if (workspace && tenant !== workspace) return;
    return (repo) => {
      check(/^[a-z0-9][a-z0-9-]*$/.test(repo), "Invalid ObjGit repository.");
      const base = endpoint.origin + "/" + tenant + "/" + repo + ".git/";
      return client(base, token, env.objgitFetch || fetch);
    };
  };
}

const upstreamError = () => new Problem("ObjGit did not confirm the Git transfer. Please retry.", 502);
const receive = "git-receive-pack";
const upload = "git-upload-pack";
function client(base, token, send) {
  async function request(service, body) {
    const type = "application/x-" + service;
    const accept = type + (body ? "-result" : "-advertisement");
    const headers = { Accept: accept };
    if (token) headers.Authorization = "Bearer " + token;
    if (body) headers["Content-Type"] = type + "-request";
    try {
      const res = await send(base + (body ? service : "info/refs?service=" + service), {
        method: body ? "POST" : "GET", headers, body,
        redirect: "manual", signal: AbortSignal.timeout(45000),
      });
      if (res.status !== 200 || res.headers.get("content-type")?.split(";")[0] !== accept) {
        await res.body?.cancel();
        if (res.status === 404 && service === upload) return null;
        throw upstreamError();
      }
      // A full pack can exceed the expanded history limit by its framing.
      return await boundedBytes(res, (service === upload ? 17 : 2) * 1024 * 1024);
    } catch {
      throw upstreamError();
    }
  }

  async function exists(ref, head) {
    const bytes = await request(receive);
    const preamble = unpackLines(bytes);
    const { lines, offset } = unpackLines(bytes.subarray(preamble.offset));
    if (preamble.lines[0] !== "# service=" + receive ||
        !lines[0]?.split("\0")[1]?.split(" ").includes("report-status") ||
        offset + preamble.offset !== bytes.length || !bytes.subarray(-4).equals(flush))
      throw upstreamError();
    const found = lines.map(line => line.split("\0")[0]).find(line => line.slice(41) === ref);
    if (found && found !== head + " " + ref) throw upstreamError();
    return !!found;
  }

  return {
    async fetchPack(wants) {
      const bytes = await request(upload, Buffer.concat([
        ...wants.map(oid => pkt("want " + oid + "\n")), flush, pkt("done\n"),
      ]));
      // objgitd returns 404 for an absent repo and an empty RPC result for
      // a missing want. Neither is confirmation that a write succeeded.
      if (!bytes?.length) return null;
      const nak = pkt("NAK\n");
      if (!bytes.subarray(0, nak.length).equals(nak)) throw upstreamError();
      return bytes.subarray(nak.length);
    },
    async push(head, pack) {
      // Logical branch names and approvals move together in workspace.json.
      // Concurrent or interrupted attempts can only create immutable tips.
      const ref = "refs/heads/bitbay/" + head;
      if (await exists(ref, head)) return;
      const bytes = await request(receive, Buffer.concat([
        pkt(zero + " " + head + " " + ref + "\0report-status\n"), flush, pack,
      ]));
      const { lines, offset } = unpackLines(bytes);
      if (lines.length === 2 && lines[0] === "unpack ok" && lines[1] === "ok " + ref &&
          offset === bytes.length && bytes.subarray(-4).equals(flush)) return;
      // Another initializer may have published the exact same commit.
      if (!await exists(ref, head)) throw upstreamError();
    },
  };
}
