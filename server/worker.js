import { oauthCallback, oauthRequest } from "./oauth.js";
import { appendTrace, readTrace, traceEnabled } from "./run-trace.js";
import { cliCredential, handleCli } from "./cli.js";
import { memoryCommand } from "./memory.js";
import {
  providerArtifact,
  artifactResponse,
  releaseDownload,
} from "./evidence.js";
import { verifyProviderSession } from "./operations.js";
import { brandHtml, workspaceLogo } from "./branding.js";
import { workspacePath } from "../public/permissions.js";
import { getChannel } from "./chat.js";
import { directory, privateReceipt } from "./chief.js";
import { wake, signal, consume } from "./background.js";
import { uploadFile, downloadFile } from "./files.js";
import { Buffer } from "node:buffer";
import { isAuthPath, handleAuth } from "./auth.js";
import { isAccessPath, handleAccess } from "./access.js";
import { identify, randomToken, tokenHash, workspaceClosed } from "./auth-store.js";
import { appStorage, tenantStorage, validTenant } from "./tenants.js";
import { Problem, check, field } from "./domain.js";
import { bodyOf, jsonResponse, mutationOrigin } from "./http.js";
import { readState, publicState } from "./state.js";
import { repoView, transport } from "./git.js";
import { configureIntegration, receiveIntegration } from "./integrations.js";
import { launchPreview } from "./cloudflare.js";
import { mailboxFor } from "./mail.js";
import { handleMail, incomingEmail } from "./mail-api.js";
import {
  command,
  credentials,
  providerWork,
  authorizeGit,
} from "./operations.js";
const identityPages = {
  "/login": "login",
  "/signup": "signup",
  "/account": "account",
  "/accept-invite": "invite",
  "/settings/access": "access",
};
const sessionName = "__Host-relaydeck-demo";
// Browsers (especially mobile Safari) probe the beginning and end of the MP4.
// Some asset adapters ignore Range. Stream full playback and slice only the
// bundled walkthrough when a partial response is needed.
async function walkthroughResponse(request, asset, headers) {
  headers.set("Accept-Ranges", "bytes");
  const range = request.headers.get("Range");
  const match = range && /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (request.method !== "GET" || asset.status !== 200 || !match ||
      (!match[1] && !match[2]) || request.headers.has("If-Range"))
    return new Response(asset.body, { status: asset.status, headers });

  let file;
  const size = Number(headers.get("Content-Length")) || (file = await asset.blob()).size;
  const start = match[1] ? Number(match[1]) : Math.max(size - Number(match[2]), 0);
  const end = !match[1] || !match[2] ? size - 1 : Math.min(Number(match[2]), size - 1);
  if (start > end) {
    headers.set("Content-Range", "bytes */" + size);
    headers.delete("Content-Length");
    if (!file) await asset.body.cancel();
    return new Response(null, { status: 416, headers });
  }
  headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  headers.set("Content-Length", String(end - start + 1));
  const body = start === 0 && end === size - 1
    ? file || asset.body
    : (file || await asset.blob()).slice(start, end + 1);
  return new Response(body, { status: 206, headers });
}

function demoContext(ctx) {
  const raw = ctx.request.headers
    .get("Cookie")
    ?.split(/;\s*/)
    .find((c) => c.startsWith(sessionName + "="))
    ?.slice(sessionName.length + 1);
  let [token, stamp] = String(raw || "").split(".");
  const now = Date.now();
  let cookie;
  if (
    !/^[A-Za-z0-9_-]{43}$/.test(token) ||
    !Number.isFinite(+stamp) ||
    +stamp < now - 86400000 ||
    +stamp > now
  ) {
    token = randomToken();
    stamp = String(now);
    cookie =
      sessionName +
      "=" +
      token +
      "." +
      stamp +
      "; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400";
  }
  const id = "demo-" + tokenHash(token + "." + stamp),
    storage = tenantStorage(ctx.storage, id);
  storage.demoTime = +stamp;
  return {
    storage,
    user: {
      id: "demo-operator",
      name: "Demo operator",
      role: "operator",
      workspaceId: id,
      demo: true,
    },
    cookie,
  };
}
async function main(request, env, execution) {
  const url = new URL(request.url),
    p = url.pathname,
    origin = env.ALIAS_ORIGIN && url.origin === env.ALIAS_ORIGIN ? env.ALIAS_ORIGIN : env.ORIGIN || url.origin,
    storage = appStorage(env);
  check(origin === url.origin, "Use the workspace’s canonical address.", 421);
  const ctx = {
    request,
    ai: env.AI,
    trace: env.TRACE_URL ? env : null,
    slackFetch: env.slackFetch,
    githubFetch: env.githubFetch,
    oauthFetch: env.oauthFetch,
    githubClientId: env.GITHUB_CLIENT_ID,
    githubClientSecret: env.GITHUB_CLIENT_SECRET,
    cloudflareFetch: env.cloudflareFetch,
    origin,
    storage,
    emailSecret: env.AUTH_SECRET || env.BITBAY_AUTH_SECRET,
    ip: request.headers.get("CF-Connecting-IP") || "local",
    workspaceId: url.searchParams.get("workspace"),
    sendMail:
      env.EMAIL &&
      ((msg) =>
        env.EMAIL.send({
          from: { email: env.SENDER, name: "Bitbay" },
          ...msg,
        })),
  };
  const oauth = /^\/oauth\/(github|cloudflare)\/(callback|register|manifest|installed)$/.exec(p);
  if (oauth) return oauthCallback(ctx, oauth[1], oauth[2]);
  if (isAuthPath(p)) return handleAuth(ctx, p);
  if (isAccessPath(p)) {
    ctx.changed = (id) => env.LIVE?.getByName(id).changed();
    return handleAccess(ctx, p);
  }
  async function serviceTenant(id) {
    const tenant = tenantStorage(storage, id);
    check(!(await workspaceClosed(storage, id)), "Workspace unavailable.", 403);
    return tenant;
  }
  if (p.startsWith("/hooks/")) {
    const hook =
      /^\/hooks\/(slack|linear)\/([a-z0-9-]+)\/([a-f0-9-]{36})$/.exec(p);
    check(
      hook && validTenant(hook[2]) && !hook[2].startsWith("demo-"),
      "Integration not found.",
      404,
    );
    const tenant = await serviceTenant(hook[2]);
    const response = await receiveIntegration(ctx, tenant, hook[3], hook[1]);
    const after = async () => {
      await wake(env, tenant, execution);
      await signal(env, tenant);
    };
    if (execution) execution.waitUntil(after());
    else await after();
    return response;
  }
  if (p.startsWith("/git/")) {
    const m = /^\/git\/([^/]+)\/([a-z0-9-]+)\.git\/(.+)$/.exec(p);
    check(m && validTenant(m[1]), "Repository not found.", 404);
    const header = request.headers.get("Authorization") || "";
    if (!header.startsWith("Basic "))
      return new Response("Use a repository credential.", {
        status: 401,
        headers: { "WWW-Authenticate": 'Basic realm="Bitbay Git"' },
      });
    const token =
        Buffer.from(header.slice(6), "base64").toString().split(":")[1] || "",
      tenant = await serviceTenant(m[1]);
    return transport(
      request,
      tenant,
      m[2],
      m[3],
      await authorizeGit(tenant, m[2], token, ctx),
    );
  }
  if (p === "/api/cli" || p === "/api/cli/artifact") {
    const cred = cliCredential((request.headers.get("Authorization") || "").replace(/^Bearer /, ""));
    const tenant = await serviceTenant(cred.tenant);
    const response = await handleCli(request, tenant, ctx, cred);
    if (request.method === "POST") {
      const update = async () => { await wake(env, tenant, execution); await signal(env, tenant); };
      if (execution) execution.waitUntil(update()); else await update();
    }
    return response;
  }
  if (p.startsWith("/api/provider/")) {
    check(request.method === "POST", "Use POST.", 405);
    const action = p.slice(14);
    const c = credentials(
      (request.headers.get("Authorization") || "").replace(/^Bearer /, ""),
      action === "pair" ? "rdc" : "rdp",
    );
    const tenant = await serviceTenant(c.tenant);
    if (action === "release-archive") {
      const { state } = await readState(tenant);
      const r = verifyProviderSession(
        state,
        c,
        url.searchParams.get("run"),
        request.headers.get("X-Run-Lease"),
      );
      check(
        r.role === "deploy" && r.releaseId,
        "Release provider session required.",
        403,
      );
      return releaseDownload(tenant, r.releaseId, r.repo, "POST");
    }
    if (action === "artifact") {
      const file = await providerArtifact(tenant, c, request, url, verifyProviderSession);
      await signal(env, tenant);
      return jsonResponse(file, 201);
    }
    const body = await bodyOf(request, ["claim", "finish", "heartbeat"].includes(action) ? 65536 : 24000);
    if (action === "trace")
      return jsonResponse(await appendTrace(env, tenant, c, body));
    if (action === "claim")
      body.streamed = body.protocol >= 3 && traceEnabled(env, tenant);
    const result = await providerWork(tenant, c, action, body);
    const update = async () => {
      if (action === "finish") await wake(env, tenant, execution);
      if (action !== "claim" || result.job || result.catalogChanged)
        await signal(env, tenant);
    };
    if (execution) execution.waitUntil(update());
    else await update();
    return jsonResponse(result);
  }
  if (p.startsWith("/api/")) {
    const user = await identify(ctx);
    check(user || !ctx.workspaceId, "Sign in to this workspace.", 401);
    if (user && !user.workspaceId) {
      check(p === "/api/state" && request.method === "GET", "Choose a workspace first.", 403);
      return jsonResponse({ user, state: null, live: false });
    }
    const current = user
      ? { user, storage: tenantStorage(storage, user.workspaceId) }
      : demoContext(ctx);
    const headers = current.cookie ? { "Set-Cookie": current.cookie } : {};
    if (p === "/api/oauth/start" || p === "/api/oauth/status")
      return oauthRequest(ctx, current, p);
    if (p === "/api/email") return handleMail(ctx, env, current);
    if (p === "/api/memory/query" || p === "/api/memory/checkout") {
      check(request.method === "POST", "Use POST.", 405);
      mutationOrigin(request, origin);
      const body = await bodyOf(request, 4096);
      const search = p === "/api/memory/query";
      const { query, kind, repo, run, issue, limit } = body;
      const args = search
        ? { query, kind, repo, run, issue, limit }
        : { id: field(body.id, "a memory entry ID", 120), through: body.through };
      const { state } = await readState(current.storage);
      const result = await memoryCommand(
        ctx, current.storage, state, current.user, null,
        search ? "memory.query" : "memory.checkout", args,
      );
      return jsonResponse(result, 200, headers);
    }
    const trace = /^\/api\/runs\/([a-zA-Z0-9_-]{1,120})\/trace$/.exec(p);
    if (trace && request.method === "GET")
      return jsonResponse(await readTrace(env, current.storage, trace[1], url.searchParams.get("offset") || "0"), 200, headers);
    if (p.startsWith("/api/branding/logo/") && request.method === "GET")
      return workspaceLogo(current.storage, p.slice("/api/branding/logo/".length));
    if (p.startsWith("/api/artifacts/") && request.method === "GET")
      return artifactResponse(
        current.storage,
        p.slice(15),
        url.searchParams.get("preview") === "1",
      );
    if (
      p.startsWith("/api/releases/") &&
      ["GET", "HEAD"].includes(request.method)
    )
      return releaseDownload(
        current.storage,
        p.slice(14),
        url.searchParams.get("repo"),
        request.method,
      );
    if (p === "/api/cloudflare/preview" && request.method === "GET") {
      const { state } = await readState(current.storage);
      return jsonResponse(await launchPreview(current.storage, state, url.searchParams.get("issue")));
    }
    if (p === "/api/live") {
      check(
        env.LIVE && request.headers.get("Origin") === origin,
        "Live connection unavailable.",
        403,
      );
      return env.LIVE.getByName(current.storage.workspaceId).fetch(request);
    }
    if (p === "/api/typing") {
      check(["GET", "POST"].includes(request.method), "Use GET or POST.", 405);
      const channel = url.searchParams.get("channel"),
        { state } = await readState(current.storage);
      getChannel(state, channel, current.user);
      if (!env.LIVE) return jsonResponse({ typing: [] }, 200, headers);
      const room = env.LIVE.getByName(current.storage.workspaceId);
      if (request.method === "POST") {
        mutationOrigin(request, origin);
        check(current.user.role !== "viewer", "Your role allows reading.", 403);
        const thread = url.searchParams.get("thread") || "";
        check(
          !thread ||
            state.messages.some(
              (m) => m.id === thread && !m.parent && m.channel === channel,
            ),
          "Thread not found.",
          404,
        );
        await room.updateTyping(channel, thread, {
          id: current.user.id,
          name: current.user.name,
        });
        return jsonResponse({}, 200, headers);
      }
      return jsonResponse(
        {
          typing: (await room.readTyping(channel)).filter(
            (t) => t.id !== current.user.id,
          ),
        },
        200,
        headers,
      );
    }
    if (p === "/api/files" && request.method === "POST") {
      mutationOrigin(request, origin);
      return jsonResponse(
        await uploadFile(
          request,
          current.storage,
          current.user,
          url.searchParams.get("channel"),
        ),
        201,
        headers,
      );
    }
    if (p.startsWith("/api/files/") && request.method === "GET")
      return downloadFile(current.storage, current.user, p.slice(11));
    if (p.startsWith("/api/chief/private/") && request.method === "GET")
      return jsonResponse(
        {
          results: await privateReceipt(
            ctx,
            current.storage,
            current.user,
            p.slice(19),
          ),
        },
        200,
        headers,
      );
    if (p === "/api/state" && request.method === "GET") {
      const { state } = await readState(current.storage);
      if (
        (state.work || []).some(
          (w) =>
            ((w.status === "queued" && !(w.notBefore > Date.now())) ||
              (w.status === "working" && w.until < Date.now())) &&
            Date.now() - w.at > 120000 &&
            (!w.enqueued || Date.now() - w.enqueued > 120000),
        )
      ) {
        const repair = wake(env, current.storage, execution);
        if (execution) execution.waitUntil(repair);
        else await repair;
      }
      return jsonResponse(
        {
          user: current.user,
          live: !!env.LIVE,
          state: publicState(
            state,
            current.user,
            await directory(ctx, current.storage),
            env.HOSTED_MODEL,
          ),
        },
        200,
        headers,
      );
    }
    if (p === "/api/command" && request.method === "POST") {
      mutationOrigin(request, origin);
      const payload = await bodyOf(request, 210000);
      if (payload.type === "integration.connect" && payload.kind === "email")
        ctx.mailbox = mailboxFor(env, current.storage.workspaceId);
      const people = await directory(ctx, current.storage);
      if (
        payload.type === "message.post" &&
        current.user.demo &&
        env.CHIEF_LIMIT &&
        (payload.askChief ||
          /@(?:chief|cos|developer|design|security|release|qa|worker-|template-)\b|^\/(?:chief|brief|dispatch|issue|delegate)\b/i.test(
            payload.body || "",
          ) ||
          (payload.parent &&
            (await readState(current.storage)).state.messages.some(
              (m) => m.id === payload.parent && (m.chiefThread || m.chief),
            )))
      ) {
        const allowed = await env.CHIEF_LIMIT.limit({ key: ctx.ip });
        check(
          allowed.success,
          "Please wait a minute before asking the chief again.",
          429,
        );
      }
      const v =
        typeof payload.type === "string" &&
        payload.type.startsWith("integration.")
          ? await configureIntegration(
              ctx,
              current.storage,
              current.user,
              payload,
            )
          : await command(current.storage, current.user, payload, people, null, env.HOSTED_MODEL);
      if ((v.state.work || []).some((w) => w.status === "queued"))
        await wake(env, current.storage, execution, { origin });
      if (payload.type !== "channel.read") {
        const sent = signal(env, current.storage);
        if (sent && execution) execution.waitUntil(sent);
        else await sent;
      }

      return jsonResponse(
        {
          result: v.result,
          state: publicState(
            (v.state.work || []).some((w) => w.status === "queued")
              ? (await readState(current.storage)).state
              : v.state,
            current.user,
            people,
            env.HOSTED_MODEL,
          ),
        },
        200,
        headers,
      );
    }
    if (p === "/api/repository" && request.method === "GET") {
      const q = url.searchParams;
      return jsonResponse(
        await repoView(
          current.storage,
          q.get("id"),
          q.get("branch") || "main",
          q.get("path"),
          q.get("compare") === "1",
          q.get("session"),
        ),
        200,
        headers,
      );
    }
    throw new Problem("Endpoint not found.", 404);
  }
  check(["HEAD", "GET"].includes(request.method), "Method not allowed.", 405);
  let page = p, pageUser;
  if (Object.hasOwn(identityPages, p)) {
    pageUser = await identify(ctx);
    if (pageUser && ["/login", "/signup"].includes(p))
      return Response.redirect(origin + workspacePath("/app", pageUser.workspaceId), 302);
    if (pageUser && !pageUser.workspaceId && p === "/settings/access")
      return Response.redirect(origin + "/app", 302);
    if (!pageUser && ["/account", "/settings/access"].includes(p))
      return Response.redirect(origin + workspacePath("/login", ctx.workspaceId), 302);
    page = "/identity.html";
  }
  if (p === "/") page = ctx.workspaceId ? "/index.html" : "/landing.html";
  if (p === "/app" || p === "/app/") page = "/index.html";
  if (p === "/cli" || p === "/cli/") page = "/cli.html";
  if (p === "/relaydeck-provider.mjs") page = "/bitbay-provider.mjs";
  const assetURL = new URL(request.url);
  assetURL.pathname = page;
  assetURL.search = "";
  const embedded = typeof BITBAY_EMBEDDED_UI !== "undefined" && BITBAY_EMBEDDED_UI[page];
  const asset = embedded
    ? new Response(request.method === "HEAD" ? null : embedded, {
        headers: {
          "Content-Type": page.endsWith(".html")
            ? "text/html; charset=utf-8"
            : page.endsWith(".css") ? "text/css" : "text/javascript",
        },
      })
    : await env.ASSETS.fetch(new Request(assetURL, {
        method: request.method,
        headers: page === "/walkthrough.mp4" && request.headers.has("Range") && !request.headers.has("If-Range")
          ? { Range: request.headers.get("Range") }
          : undefined,
      }));
  const h = new Headers(asset.headers);
  let body = asset.body;
  if (page === "/cli/latest.json") h.set("Cache-Control", "no-store");
  if (["/release-targets.md", "/bitbay-ssh.py"].includes(page))
    h.set("Content-Type", "text/plain; charset=utf-8");
  if (asset.ok && ["/install.sh", "/install.ps1"].includes(page)) {
    // Only interpolate the validated origin, never query parameters or workspace data.
    check(/^https?:\/\/[a-z0-9.\-:\[\]]+$/i.test(origin), "Invalid installer origin.", 400);
    h.set("Content-Type", "text/plain; charset=utf-8");
    h.set("Cache-Control", "no-store");
    for (const key of ["ETag", "Content-Length", "Content-Encoding"]) h.delete(key);
    if (request.method === "GET")
      body = (await asset.text()).replaceAll("__BITBAY_ORIGIN__", origin);
  }
  if (page.endsWith(".html")) {
    h.set("Cache-Control", "private, no-store");
    h.set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self' " +
        origin.replace(/^http/, "ws") +
        "; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    if (request.method === "GET" && ["/index.html", "/identity.html"].includes(page) && asset.ok) {
      let html = await asset.text();
      if (page === "/identity.html") {
        html = html.replace('data-screen=""', 'data-screen="' + (identityPages[p] || "login") + '"');
      } else {
        try {
          pageUser = await identify(ctx);
        } catch (error) {
          // The shell can still render the sign-in or workspace-access prompt.
          if (!(error instanceof Problem && error.status === 403)) throw error;
        }
      }
      let tenant;
      if (pageUser?.workspaceId && p !== "/accept-invite") {
        tenant = tenantStorage(storage, pageUser.workspaceId);
      } else if (!pageUser && page === "/index.html" && !ctx.workspaceId) {
        const demo = demoContext(ctx);
        if (!demo.cookie) tenant = demo.storage;
      }
      if (tenant) html = brandHtml(html, (await readState(tenant)).state.branding, tenant.workspaceId);
      body = html;
      for (const k of ["ETag", "Content-Length", "Content-Encoding"])
        h.delete(k);
    }
  }
  h.set("Referrer-Policy", "no-referrer");
  h.set("X-Content-Type-Options", "nosniff");
  if (page === "/walkthrough.mp4" && asset.ok)
    return walkthroughResponse(request, asset, h);
  return new Response(body, { status: asset.status, headers: h });
}
export default {
  email: incomingEmail,
  queue: consume,
  async fetch(request, env, execution) {
    try {
      return await main(request, env, execution);
    } catch (e) {
      if (!(e instanceof Problem))
        console.error(
          JSON.stringify({
            event: "request_error",
            name: e.name,
            message: String(e.message).slice(0, 350),
          }),
        );
      return jsonResponse(
        {
          error:
            e instanceof Problem
              ? e.message
              : "Bitbay could not complete this request.",
        },
        e instanceof Problem ? e.status : 500,
      );
    }
  },
};
