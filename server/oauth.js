// Fixed endpoints from the providers' MCP protected-resource and authorization
// server metadata. Never follow redirects with an authorization code or token.
import { createHash } from "node:crypto";
import { check, Problem, byId } from "./domain.js";
import { cookieHash, identify, randomToken } from "./auth-store.js";
import { tenantStorage, validTenant } from "./tenants.js";
import { hasRole } from "../public/permissions.js";
import { key, seal, unseal } from "./secrets.js";
import { readState, transact } from "./state.js";
import { bodyOf, jsonResponse, mutationOrigin } from "./http.js";
import { cloudflareAccounts } from "./cloudflare.js";
import { boundedBytes } from "./git.js";

const providers = {
  github: {
    resource: "https://api.githubcopilot.com/mcp",
    issuer: "https://github.com/login/oauth",
    token: "https://github.com/login/oauth/access_token",
    scope: "repo",
  },
  cloudflare: {
    resource: "https://mcp.cloudflare.com/mcp",
    issuer: "https://mcp.cloudflare.com",
    token: "https://mcp.cloudflare.com/token",
    scope: "offline_access user:read account:read workers-scripts.edit",
  },
};
const expired = "Authorization expired or already used. Connect again.";
const denied = "Access was not granted. Connect again to try another account.";
const callback = (ctx, kind) => ctx.origin + "/oauth/" + kind + "/callback";
const encrypt = (value, k) => seal(JSON.stringify(value), k);
const decrypt = (value, k) => JSON.parse(unseal(value, k).toString());
const flowKey = (ctx, storage, id) => key(ctx, storage.workspaceId, "oauth/" + id);
const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://github.com",
};

async function remote(ctx, url, body, extra = {}) {
  try {
    const res = await (ctx.oauthFetch || fetch)(url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
      headers: {
        "User-Agent": "Bitbay", Accept: "application/json",
        "Content-Type": body instanceof URLSearchParams ? "application/x-www-form-urlencoded" : "application/json",
        ...extra,
      },
      body: body instanceof URLSearchParams ? body.toString() : JSON.stringify(body),
    });
    if (!res.ok) throw Error();
    if (res.status === 202 || res.status === 204) return {};
    const text = (await boundedBytes(res, 128 * 1024)).toString();
    const data = res.headers.get("content-type")?.includes("text/event-stream")
      ? text.split(/\r?\n/).filter(l => l.startsWith("data:")).map(l => JSON.parse(l.slice(5))).find(v => v.id === body.id)
      : JSON.parse(text);
    if (!data || data.error || data.result?.isError) throw Error();
    return { data, session: res.headers.get("mcp-session-id") };
  } catch {
    throw new Problem("Could not verify access with the provider. Reconnect and check permissions.", 422);
  }
}

// The GitHub MCP identity check is read-only. Branch sync still uses smart
// HTTP with the approved GitHub credential to preserve exact Git objects.
async function githubIdentity(ctx, token) {
  const version = "2025-06-18";
  const auth = { Authorization: "Bearer " + token, Accept: "application/json, text/event-stream" };
  const call = (method, params, id) => remote(ctx, providers.github.resource,
    { jsonrpc: "2.0", method, params, id }, auth);
  const init = await call("initialize", {
    protocolVersion: version, capabilities: {}, clientInfo: { name: "bitbay", version: "1" },
  }, 1);
  if (init.session) auth["Mcp-Session-Id"] = init.session;
  auth["MCP-Protocol-Version"] = init.data.result?.protocolVersion || version;
  await call("notifications/initialized", {});
  const { data } = await call("tools/call", { name: "get_me", arguments: {} }, 2);
  check(data.id === 2 && data.result?.content?.length, denied, 422);
}

async function exchange(ctx, kind, client, grant) {
  const provider = providers[kind];
  const params = new URLSearchParams({ client_id: client.clientId, ...grant });
  if (client.clientSecret) params.set("client_secret", client.clientSecret);
  if (kind === "cloudflare") params.set("resource", provider.resource);
  const { data } = await remote(ctx, provider.token, params);
  check(typeof data.access_token === "string" && /^[\x21-\x7e]{8,16384}$/.test(data.access_token) &&
    (!data.token_type || data.token_type.toLowerCase() === "bearer"), denied, 422);
  if (client.appAccess && typeof data.scope === "string") {
    const granted = data.scope.split(/\s+/);
    check((!client.appAccess.sqlite || granted.includes("d1.write")) &&
      (!client.appAccess.objects || granted.includes("workers-r2.write")),
      "Cloudflare did not grant the selected storage permissions. Reauthorize to try again.", 422);
  }
  const lifetime = Number(data.expires_in);
  return {
    ...client, token: data.access_token, refresh: data.refresh_token || client.refresh,
    expires: lifetime > 0 ? Date.now() + lifetime * 1000 : null,
  };
}
export async function openCredentials(ctx, storage, connection, k) {
  const current = decrypt(connection.secret, k);
  if (!current.expires || current.expires > Date.now() + 60000) return current;
  check(current.refresh, "Access expired. Reconnect this integration.", 409);
  const next = await exchange(ctx, connection.kind, current, {
    grant_type: "refresh_token", refresh_token: current.refresh,
  });
  const secret = encrypt(next, k);
  await transact(storage, null, s => {
    const c = byId(s.integrations, connection.id, "Integration");
    check(c.secret === connection.secret, "Connection changed. Please retry.", 409);
    c.secret = secret;
    return {};
  });
  connection.secret = secret;
  return next;
}

function admin(user) {
  check(user?.workspaceId && hasRole(user, "admin"), "Workspace admin access is required.", 403);
}
function findFlow(s, ctx, user, id, kind) {
  const item = s.oauthPending?.find(f => f.id === id);
  check(item && item.expires > Date.now() && item.kind === kind &&
    item.user === user.id && item.session === cookieHash(ctx, "session") && item.origin === ctx.origin, expired, 409);
  return item;
}
function authorize(ctx, state, kind, client, verifier) {
  const provider = providers[kind];
  const params = new URLSearchParams({
    client_id: client.clientId, response_type: "code", redirect_uri: callback(ctx, kind),
    state, code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  if (kind === "cloudflare") {
    params.set("resource", provider.resource);
    params.set("scope", provider.scope +
      (client.appAccess.sqlite ? " d1.write" : "") +
      (client.appAccess.objects ? " workers-r2.write" : ""));
  } else if (!client.slug) params.set("scope", provider.scope);
  return provider.issuer + "/authorize?" + params;
}

export async function oauthRequest(ctx, { storage, user }, path) {
  check(ctx.request.method === "POST", "Use POST.", 405);
  mutationOrigin(ctx.request, ctx.origin);
  admin(user);
  const { kind, flow, appAccess } = await bodyOf(ctx.request, 2048);
  check(typeof kind === "string" && Object.hasOwn(providers, kind), "Choose GitHub or Cloudflare.");
  const { state: s } = await readState(storage);
  if (path === "/api/oauth/status") {
    const f = findFlow(s, ctx, user, flow, kind);
    return jsonResponse({ status: f.status, accounts: f.accounts, error: f.error });
  }
  const id = randomToken(), state = storage.workspaceId + "." + id;
  const verifier = randomToken(), session = cookieHash(ctx, "session");
  let client;
  if (kind === "cloudflare") {
    const { data } = await remote(ctx, providers.cloudflare.issuer + "/register", {
      client_name: "Bitbay", client_uri: ctx.origin,
      redirect_uris: [callback(ctx, kind)], grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"], token_endpoint_auth_method: "none",
    });
    check(typeof data.client_id === "string" && data.client_id, "Cloudflare registration failed.", 502);
    client = { clientId: data.client_id, appAccess: {
      sqlite: appAccess?.sqlite === true,
      objects: appAccess?.objects === true,
    } };
  } else if (ctx.githubClientId && ctx.githubClientSecret) {
    client = { clientId: ctx.githubClientId, clientSecret: ctx.githubClientSecret };
  } else {
    const app = s.githubApps?.find(a => a.user === user.id && a.origin === ctx.origin);
    if (app) client = decrypt(app.secret, flowKey(ctx, storage, "app/" + user.id));
  }
  const secret = encrypt({ client, verifier }, flowKey(ctx, storage, id));
  await transact(storage, null, draft => {
    const active = (draft.oauthPending || []).filter(f => f.expires > Date.now());
    check(active.length < 24, "Too many connection attempts. Try again in a few minutes.", 429);
    draft.oauthPending = [...active, {
      id, kind, session, user: user.id, origin: ctx.origin, expires: Date.now() + 15 * 60_000,
      status: client ? "pending" : "register", secret,
    }];
    return {};
  });
  const url = client ? authorize(ctx, state, kind, client, verifier)
    : ctx.origin + "/oauth/github/register?state=" + state;
  return jsonResponse({ url, flow: id });
}

// GitHub does not offer dynamic OAuth client registration. An installation
// without a shared OAuth app can create a private GitHub App via its manifest.
// GitHub collects the owner's approval and repository selection.
function manifestPage(ctx, state, id) {
  const manifest = {
    name: "Bitbay-" + id.slice(0, 10), url: ctx.origin, public: false,
    redirect_url: ctx.origin + "/oauth/github/manifest",
    setup_url: ctx.origin + "/oauth/github/installed",
    callback_urls: [callback(ctx, "github")],
    hook_attributes: { active: false },
    default_permissions: { contents: "write", metadata: "read" },
  };
  const encoded = JSON.stringify(manifest).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<","&lt;");
  return new Response(`<!doctype html><meta charset="utf-8"><title>Connect GitHub to Bitbay</title>
    <h1>Set up GitHub for Bitbay</h1>
    <p>Create a private GitHub App once for this workspace. On GitHub, choose the repositories Bitbay can read and write, then approve access. Workspace admins can sync the linked branch.</p>
    <form method="post" action="https://github.com/settings/apps/new?state=${state}">
      <input type="hidden" name="manifest" value="${encoded}">
      <button>Create private app on GitHub</button>
    </form>`, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
}
const redirect = location => new Response(null, { status: 303, headers: { ...headers, Location: location } });
const finish = message => new Response(message + " You can close this tab and return to Bitbay.", {
  headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
});

export async function oauthCallback(ctx, kind, step) {
  check(ctx.request.method === "GET", "Use GET.", 405);
  const q = new URL(ctx.request.url).searchParams;
  const state = q.get("state") || "";
  const [workspaceId, id, ...extra] = state.split(".");
  check(!extra.length && validTenant(workspaceId) && !workspaceId.startsWith("demo-") &&
    /^[\w-]{43}$/.test(id), expired, 409);
  const user = await identify({ ...ctx, workspaceId });
  admin(user);
  const storage = tenantStorage(ctx.storage, workspaceId);
  const k = flowKey(ctx, storage, id);
  if (step === "register") {
    const f = findFlow((await readState(storage)).state, ctx, user, id, kind);
    check(kind === "github" && f.status === "register", expired, 409);
    return manifestPage(ctx, state, id);
  }
  const expected = { callback: "pending", manifest: "register", installed: "install" }[step];
  const { result } = await transact(storage, null, s => {
    const f = findFlow(s, ctx, user, id, kind);
    check(f.status === expected && (step === "callback" || kind === "github"), expired, 409);
    f.status = "verifying";
    return { secret: f.secret };
  });
  const update = async (fields, app) => transact(storage, null, s => {
    const f = findFlow(s, ctx, user, id, kind);
    check(f.status === "verifying", expired, 409);
    Object.assign(f, fields);
    if (app) {
      const secret = encrypt(app, flowKey(ctx, storage, "app/" + user.id));
      s.githubApps = (s.githubApps || []).filter(a => a.user !== user.id || a.origin !== ctx.origin);
      s.githubApps.push({ user: user.id, origin: ctx.origin, secret });
    }
    return {};
  });
  try {
    const { client, verifier } = decrypt(result.secret, k);
    const code = q.get("code");
    check(!q.has("error") && (!q.has("iss") || q.get("iss") === providers[kind].issuer), denied);
    if (step === "installed") {
      check(/^\d+$/.test(q.get("installation_id")), denied);
      await update({ status: "pending" }, client);
      return redirect(authorize(ctx, state, kind, client, verifier));
    }
    check(code && code.length <= 4096, denied);
    if (step === "manifest") {
      check(/^[\w-]+$/.test(code), denied);
      const { data } = await remote(ctx, "https://api.github.com/app-manifests/" + code + "/conversions", {});
      check(data.client_id && data.client_secret && /^[\w-]+$/.test(data.slug), denied);
      const client = { clientId: data.client_id, clientSecret: data.client_secret, slug: data.slug };
      await update({ status: "install", secret: encrypt({ client, verifier }, k) });
      return redirect("https://github.com/apps/" + data.slug + "/installations/new?state=" + state);
    }
    const grant = await exchange(ctx, kind, client, {
      grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: callback(ctx, kind),
    });
    const accounts = kind === "cloudflare" ? await cloudflareAccounts(ctx, grant.token) : undefined;
    if (kind === "github") await githubIdentity(ctx, grant.token);
    await update({ status: "ready", accounts, secret: encrypt(grant, k) });
    return finish("Access approved.");
  } catch (e) {
    const error = e instanceof Problem ? e.message : denied;
    await update({ status: "failed", secret: null, error });
    return finish(error);
  }
}

export async function oauthGrant(ctx, storage, user, kind, id) {
  const get = s => {
    const f = findFlow(s, ctx, user, id, kind);
    check(f.status === "ready", expired, 409);
    return f;
  };
  const flow = get((await readState(storage)).state);
  return {
    credentials: decrypt(flow.secret, flowKey(ctx, storage, id)),
    accounts: flow.accounts,
    consume(s) {
      get(s);
      s.oauthPending = s.oauthPending.filter(f => f.id !== id);
    },
  };
}
