import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { Miniflare, Response } from "miniflare";
import config from "../cloudflare.config.ts";
import { editAuth, randomToken, tokenHash } from "../server/auth-store.js";
import { appStorage } from "../server/tenants.js";

// Use the actual Worker fetch implementation. A Node mock of fetch accepts
// options that workerd can reject before contacting the provider.
test("Bitbay's Worker starts Cloudflare OAuth and refuses redirects during token exchange", async t => {
  const { entrypoint, compatibilityDate, compatibilityFlags } = config.worker;
  const { outputFiles } = await build({
    entryPoints: [entrypoint], bundle: true, write: false, format: "esm",
    conditions: ["worker", "browser"], external: ["node:*", "cloudflare:workers"],
  });
  const calls = [];
  const provider = "https://mcp.cloudflare.com";
  const mf = new Miniflare({
    cf: false, enableDevRegistry: false,
    workers: [{
      config: {
        name: "bitbay", compatibilityDate, compatibilityFlags,
        manifest: { mainModule: "worker.mjs", modules: {
          "worker.mjs": { type: "esm", contents: outputFiles[0].contents },
        } },
        env: {
          GIT: { type: "r2", name: "oauth-test" },
          BITBAY_AUTH_SECRET: { type: "text", value: randomToken() },
        },
      },
      dev: { outboundService: { type: "fetcher", handler(request) {
        calls.push(request.url);
        if (request.url === provider + "/register")
          return Response.json({ client_id: "bitbay-client" }, { status: 201 });
        if (request.url === provider + "/token")
          return Response.redirect("https://elsewhere.example/token", 307);
        return new Response(null, { status: 400 });
      } } },
    }],
  });
  t.after(() => mf.dispose());
  const origin = "https://bitbay.example", session = randomToken();
  const storage = appStorage({ GIT: await mf.getR2Bucket("GIT") });
  await editAuth({ storage }, (auth, at) => {
    auth.members.push({ id: "admin", name: "Admin", email: "admin@example.test" });
    auth.memberships.push({ id: "admin", accountId: "admin", role: "admin", workspaceId: "original" });
    auth.sessions.push({ memberId: "admin", origin, hash: tokenHash(session), expires: at + 60000 });
  });
  const headers = { Cookie: "__Host-bitbay-session=" + session, Origin: origin, "X-Bitbay-Request": "1" };
  const start = await mf.dispatchFetch(origin + "/api/oauth/start", {
    method: "POST", headers,
    body: JSON.stringify({ kind: "cloudflare", appAccess: { sqlite: true, objects: true } }),
  });
  const result = await start.json();
  assert.equal(start.status, 200, result.error);
  const url = new URL(result.url);
  assert.equal(url.origin + url.pathname, provider + "/authorize");
  assert.equal(url.searchParams.get("client_id"), "bitbay-client");
  assert.equal(url.searchParams.get("redirect_uri"), origin + "/oauth/cloudflare/callback");
  const callback = await mf.dispatchFetch(url.searchParams.get("redirect_uri") +
    "?state=" + encodeURIComponent(url.searchParams.get("state")) + "&code=fixture-code", { headers });
  assert.equal(callback.status, 200);
  assert.doesNotMatch(await callback.text(), /Access approved|fixture-code|elsewhere/);
  assert.deepEqual(calls, [provider + "/register", provider + "/token"]);
  const status = await mf.dispatchFetch(origin + "/api/oauth/status", {
    method: "POST", headers, body: JSON.stringify({ kind: "cloudflare", flow: result.flow }),
  });
  assert.equal((await status.json()).status, "failed");
});
