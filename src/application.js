import { handleAccess, isAccessPath } from "./access.js";
import { devUser, handleAuth, isAuthPath } from "./auth.js";
import { identify } from "./auth-store.js";
import { originalWorkspace, tenantStorage } from "./tenants.js";
import { Problem } from "./domain.js";
import { jsonResponse } from "./http.js";
import { renderLandingPage, renderPage } from "./page.js";
import { handleApi, publicAssetPath } from "./server.js";

const publicAssets = new Set([
  "/landing.css",
  "/landing.js",
  "/brand/handoff-640.webp",
  "/brand/handoff-1120.webp",
  "/identity.js",
  "/identity.css",
  "/permissions.js",
  "/style.css",
  "/favicon.svg",
  "/brand/bitbay.svg",
  "/fonts/inter.woff2",
  "/fonts/plex-mono-latin.woff2",
]);
const identityPages = new Map([
  ["/login", "login"],
  ["/signup", "signup"],
  ["/accept-invite", "invite"],
  ["/account", "account"],
  ["/settings/access", "access"],
]);
const identityPolicy =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

function redirect(path) {
  return new Response(null, {
    status: 302,
    headers: { Location: path, "Cache-Control": "private, no-store" },
  });
}

export async function serveApplication(request, options) {
  const url = new URL(request.url);
  const path = url.pathname;
  const { storage, publicFile, development } = options;
  const origin = options.origin ?? url.origin;
  const context = {
    ...options,
    request,
    origin,
    workspaceId: url.searchParams.get("workspace"),
  };
  if (url.origin !== origin)
    return new Response("Use the configured workspace address.", {
      status: 421,
    });
  try {
    if (request.method === "POST" && path.startsWith("/api/runner/"))
      return await handleApi(request, { storage });
    if (!development && isAuthPath(path))
      return await handleAuth(context, path);
    if (!development && isAccessPath(path))
      return await handleAccess(context, path);
    if (["GET", "HEAD"].includes(request.method) && publicAssets.has(path))
      return await serveAsset(request, publicFile, path);
    const user = development ? devUser(request) : await identify(context);
    const workspace = {
      storage: user
        ? tenantStorage(storage, user.workspaceId ?? originalWorkspace)
        : storage,
      user,
    };
    if (path.startsWith("/api/")) return await handleApi(request, workspace);
    if (!["GET", "HEAD"].includes(request.method))
      return new Response("Not found", { status: 404 });

    const screen = identityPages.get(path);
    if (screen && !development) {
      if (["login", "signup"].includes(screen) && user)
        return redirect("/" + url.search);
      if (["account", "access"].includes(screen) && !user)
        return redirect("/login" + url.search);
      return await serveAsset(request, publicFile, "/identity.html", {
        transform: (html) =>
          html.replace('data-screen=""', `data-screen="${screen}"`),
        policy: identityPolicy,
      });
    }
    const assetPath = publicAssetPath(path);
    if (!user) {
      if (assetPath === "/index.html" && context.workspaceId)
        return redirect("/login" + url.search);
      if (assetPath === "/index.html")
        return await serveAsset(request, publicFile, "/landing.html", {
          transform: renderLandingPage,
          policy: identityPolicy,
        });
      return redirect("/login" + url.search);
    }
    if (assetPath === "/identity.html" || assetPath === "/landing.html")
      return new Response("Not found", { status: 404 });
    return await serveAsset(
      request,
      publicFile,
      assetPath,
      assetPath === "/index.html"
        ? {
            transform: (html) => renderPage(html, workspace),
            policy: "base-uri 'none'; frame-ancestors 'none'",
          }
        : undefined,
    );
  } catch (error) {
    if (
      ["ENOENT", "ENOTDIR", "EISDIR"].includes(error.code) ||
      error instanceof URIError
    )
      return new Response("Not found", { status: 404 });
    if (!(error instanceof Problem))
      console.error(
        JSON.stringify({ message: "Bitbay request failed", error: error.name }),
      );
    return jsonResponse(
      {
        error:
          error instanceof Problem
            ? error.message
            : "The workspace could not complete this request. Try again.",
      },
      error instanceof Problem ? error.status : 500,
      { "Referrer-Policy": "no-referrer" },
    );
  }
}

async function serveAsset(request, publicFile, path, page) {
  const asset = await publicFile(request, path);
  const headers = new Headers(asset.headers);
  let body = asset.body;
  if (page && asset.ok) {
    for (const name of [
      "Content-Length",
      "Content-Encoding",
      "ETag",
      "Last-Modified",
    ])
      headers.delete(name);
    headers.set("Content-Security-Policy", page.policy);
    if (request.method === "GET")
      body = await page.transform(await asset.text());
  }
  headers.set(
    "Cache-Control",
    page ? "private, no-store" : "private, no-cache",
  );
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(body, { status: asset.status, headers });
}
