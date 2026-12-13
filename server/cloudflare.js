import { createHash } from "node:crypto";
import { byId, check, field, Problem } from "./domain.js";
import { boundedBytes, GitStore, validPath } from "./git.js";

const endpoint = "https://mcp.cloudflare.com/mcp";
const protocol = "2026-07-28";
const denied = "Check the Cloudflare account and Workers Scripts edit permission. Reconnect Cloudflare if access expired.";

// Cloudflare's stateless Streamable HTTP transport. Only Bitbay's fixed
// operations can be invoked. Never forward a remote error or tool transcript.
async function execute(ctx, { accountId, token }, code) {
  const id = crypto.randomUUID();
  try {
    const response = await (ctx.cloudflareFetch || fetch)(endpoint, {
      method: "POST",
      // Reject redirects below without forwarding the account token.
      redirect: "manual",
      signal: AbortSignal.timeout(90000),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": protocol,
        "Mcp-Method": "tools/call",
        "Mcp-Name": "execute",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: {
          name: "execute",
          arguments: { account_id: accountId, code },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": protocol,
            "io.modelcontextprotocol/clientInfo": { name: "bitbay", version: "1.0" },
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    });
    check(![401, 403].includes(response.status), denied, 422);
    check(response.status !== 429, "Cloudflare rate limit reached. Try again shortly.", 429);
    check(response.status !== 413, "The site exceeds Cloudflare MCP’s request limit.", 413);
    check(response.ok, "Cloudflare MCP is unavailable. Try again shortly.", 502);
    const text = (await boundedBytes(response, 64000)).toString();
    const frames = response.headers.get("content-type")?.includes("text/event-stream")
      ? text
          .split(/\r?\n\r?\n/)
          .map((frame) =>
            frame
              .split(/\r?\n/)
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5))
              .join("\n"),
          )
          .filter(Boolean)
      : [text];
    const reply = frames.map((v) => JSON.parse(v)).find((v) => v.id === id);
    const result = reply?.result;
    const content = result?.content?.find((item) => item.type === "text")?.text;
    if (result?.isError) {
      if (/HTTP 40[13]\b/.test(content)) throw new Problem(denied, 422);
      if (/HTTP 404\b.*subdomain|subdomain.*HTTP 404\b/i.test(content))
        throw new Problem("Set up your workers.dev subdomain in Cloudflare first.", 422);
      throw new Problem(
        "Cloudflare MCP could not complete the Workers request.",
        /HTTP (429|5\d\d)\b/.test(content) ? 503 : 422,
      );
    }
    check(
      reply?.jsonrpc === "2.0" && !reply.error && content,
      "Cloudflare MCP returned an invalid response.",
      502,
    );
    return JSON.parse(content);
  } catch (e) {
    if (e instanceof Problem) throw e;
    throw new Problem("Could not reach Cloudflare MCP or read its response.", 502);
  }
}

export async function cloudflareAccounts(ctx, token) {
  const result = await execute(ctx, { token }, `async () => {
    const res = await cloudflare.request({method:"GET", path:"/accounts", query:{per_page:50}});
    return res.result.map(a => ({id:a.id, name:a.name}));
  }`);
  check(Array.isArray(result) && result.length, "No accessible Cloudflare accounts.", 422);
  return result.map(({ id, name }) => {
    check(/^[0-9a-f]{32}$/.test(id), "Invalid Cloudflare account.", 502);
    return { id, name: String(name).slice(0, 120) };
  });
}

export async function verifyCloudflare(ctx, credentials) {
  check(
    /^[0-9a-f]{32}$/.test(credentials.accountId),
    "Enter the 32-character Cloudflare account ID.",
  );
  check(credentials.clientId || /^[\w.-]{16,500}$/.test(credentials.token), "Enter a Cloudflare API token.");
  const info = await execute(
    ctx,
    credentials,
    `async () => {
    const r = await cloudflare.request({method:"GET", path:"/accounts/"+accountId+"/workers/subdomain"});
    return {subdomain: r.result.subdomain};
  }`,
  );
  check(
    typeof info?.subdomain === "string" &&
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(info.subdomain),
    "Set up your workers.dev subdomain in Cloudflare first.",
    422,
  );
  return info.subdomain;
}

const hash = (value) => createHash("sha256").update(value).digest("hex");
export function cloudflareTarget(storage, s, repo, b) {
  const connection = byId(s.integrations || [], b.cloudflare, "Cloudflare connection");
  check(
    !storage.demo && !repo.skillLibrary && connection.kind === "cloudflare" && !b.provider,
    "Choose a project repository and one release target.",
  );
  const directory = field(b.directory, "the public folder", 160).replace(/\/$/, "");
  check(
    directory === "." || (validPath(directory) && !privatePath(directory)),
    "Enter a repository folder such as public or dist, or . for the root.",
  );
  check(/^[a-z0-9][a-z0-9-]*$/.test(repo.id), "Choose a repository with a valid Worker name.");
  if (repo.cloudflare?.connection === connection.id && repo.cloudflare.directory === directory)
    return repo.cloudflare;
  const suffix = hash(storage.workspaceId + "/" + repo.id).slice(0, 12);
  const worker = "bitbay-" + repo.id.slice(0, 40) + "-" + suffix;
  return {
    id: crypto.randomUUID(),
    connection: connection.id,
    directory,
    worker,
    url: "https://" + worker + "." + connection.subdomain + ".workers.dev/",
  };
}

const types = {
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  webmanifest: "application/manifest+json",
  wasm: "application/wasm",
  png: "image/png",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  svg: "image/svg+xml",
  webp: "image/webp",
  avif: "image/avif",
  gif: "image/gif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  mp4: "video/mp4",
  webm: "video/webm",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
};
const privatePath = (path) =>
  /(^|\/)(\.|node_modules(?:\/|$)|(?:package(?:-lock)?|credentials|secrets?|tsconfig|wrangler)\.json$)/i.test(
    path,
  );

// The root of a repository often includes server code. Only top-level web
// files and conventional asset folders are eligible there.
function publicEntries(tree, directory) {
  const prefix = directory === "." ? "" : directory + "/";
  const entries = [];
  for (const [path, file] of Object.entries(tree)) {
    if (!path.startsWith(prefix) || privatePath(path) || !["100644", "100755"].includes(file.mode))
      continue;
    const name = path.slice(prefix.length);
    if (!prefix) {
      if (
        name.includes("/") &&
        !/^(assets|static|images|fonts|css|js|media|audio|img)\//.test(name)
      )
        continue;
      if (/^(server|worker|_worker|config|.*\.config)\.[cm]?js$/i.test(name)) continue;
      if (/^[^/]+\.json$/i.test(name) && name !== "manifest.json") continue;
    }
    const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
    if (!Object.hasOwn(types, ext)) continue;
    entries.push({ path, name, oid: file.oid, mime: types[ext] });
  }
  check(
    entries.some((e) => e.name === "index.html"),
    "Commit " + prefix + "index.html or change the Cloudflare public folder.",
    422,
  );
  return entries;
}

export async function launchPreview(storage, state, issue) {
  const flow = byId(state.issues, issue, "Issue").flow;
  const repo = byId(state.repos, flow?.repo, "Repository");
  const head = flow.candidate?.head;
  check(repo.cloudflare && head, "No Cloudflare launch is configured for this issue.", 409);
  const tree = await new GitStore(storage, repo.id).files(head);
  const paths = publicEntries(tree, repo.cloudflare.directory).map((e) => e.path);
  return { head, targetId: repo.cloudflare.id, paths };
}

async function siteFiles(db, head, directory) {
  const tree = await db.files(head);
  const manifest = {},
    assets = {};
  let total = 0;
  for (const { name, oid, mime } of publicEntries(tree, directory)) {
    const { body } = await db.object(oid);
    total += body.length;
    // Code Mode's 4 MiB request also needs the manifest and base64 overhead.
    check(total <= 2 * 1024 * 1024, "Cloudflare launches support up to 2 MiB of web assets.", 413);
    const key = hash(oid + ":" + mime).slice(0, 32);
    manifest["/" + name] = { hash: key, size: body.length };
    assets[key] = { mime, base64: body.toString("base64") };
  }
  check(manifest["/index.html"].size, "The public index.html file is empty.", 422);
  return { manifest, assets };
}

// Code Mode runs this fixed program at Cloudflare. All repository bytes are
// base64 data. Upload credentials stay inside this single MCP tool call.
export async function launchCloudflare(ctx, credentials, db, release) {
  const site = release.cloudflare;
  const files = await siteFiles(db, release.head, site.directory);
  const tag = release.id + "-" + hash(site.directory).slice(0, 8);
  const input = JSON.stringify({ ...files, worker: site.worker, url: site.url, tag });
  const result = await execute(
    ctx,
    credentials,
    `async () => {
    const {worker, url, tag, manifest, assets} = ${input};
    const root = "/accounts/" + accountId + "/workers", path = root + "/scripts/" + worker;
    const call = async (method, path, body) => (await cloudflare.request({method, path, body})).result;
    const {subdomain} = await call("GET", root + "/subdomain");
    if (url !== "https://" + worker + "." + subdomain + ".workers.dev/") return {changed:true};
    let current;
    try {
      current = await call("GET", path + "/settings");
    } catch (e) {
      if (!String(e).includes("HTTP 404") || !String(e).includes("10007")) throw e;
    }
    if (current && !current.tags?.includes(worker)) return {collision:true};
    if (current?.annotations?.["workers/tag"] !== tag) {
      const session = await call("POST", path + "/assets-upload-session", {manifest});
      let jwt = session.buckets.length ? null : session.jwt;
      for (const bucket of session.buckets) {
        const body = new FormData();
        for (const key of bucket) {
          const asset = assets[key];
          body.append(key, new Blob([asset.base64], {type:asset.mime}), key);
        }
        const upload = await cloudflare.request({
          method:"POST", path:root + "/assets/upload", query:{base64:true}, body,
          headers:{Authorization:"Bearer " + session.jwt}
        });
        if (upload.result?.jwt) jwt = upload.result.jwt;
      }
      if (!jwt) throw Error("Incomplete asset upload");
      const metadata = {
        compatibility_date:"2026-07-28", assets:{jwt}, tags:[worker],
        annotations:{"workers/tag":tag}
      };
      const form = new FormData();
      form.append("metadata", new Blob([JSON.stringify(metadata)], {type:"application/json"}));
      await call("PUT", path, form);
    }
    const route = await call("POST", path + "/subdomain", {enabled:true, previews_enabled:false});
    const {deployments} = await call("GET", path + "/deployments");
    return {enabled:route.enabled, deploymentId:deployments[0]?.id};
  }`,
  );
  check(!result?.changed, "The workers.dev subdomain changed. Reconnect Cloudflare.", 409);
  check(!result?.collision, "An unrelated Worker is already using this site address.", 409);
  check(
    result?.enabled === true &&
      typeof result.deploymentId === "string" &&
      /^[0-9a-f-]{32,36}$/.test(result.deploymentId),
    "Cloudflare did not confirm the deployment.",
    502,
  );
  return {
    deploymentId: result.deploymentId,
    url: site.url,
    summary: "Launched " + Object.keys(files.manifest).length + " web files at " + site.url,
  };
}

export async function probeCloudflare(ctx, release) {
  const start = Date.now();
  let status = 0;
  try {
    const response = await (ctx.cloudflareFetch || fetch)(release.cloudflare.url, {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    status = response.status;
  } catch {}
  const latencyMs = Date.now() - start;
  return {
    healthy: status >= 200 && status < 300,
    metrics: { status, latencyMs },
    summary:
      "Cloudflare site " +
      (status ? "returned HTTP " + status : "did not respond") +
      " in " +
      latencyMs +
      " ms.",
  };
}
