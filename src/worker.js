import { workspaceAuth } from "./auth.js";
import { filenameMetadata, storedFilename } from "./object-metadata.js";
import { renderPage } from "./page.js";
import { handleApi, publicAssetPath, signInResponse } from "./server.js";

function r2Storage(bucket) {
  return {
    async get(key) {
      const object = await bucket.get(key);
      if (!object) return null;
      return {
        body: object.body,
        etag: object.httpEtag,
        contentType: object.httpMetadata?.contentType,
        filename: storedFilename(object.customMetadata),
      };
    },
    async put(key, value, { ifMatch, ifNoneMatch, contentType, filename }) {
      const onlyIf = new Headers();
      if (ifMatch) onlyIf.set("If-Match", ifMatch);
      if (ifNoneMatch) onlyIf.set("If-None-Match", ifNoneMatch);
      const object = await bucket.put(key, value, {
        onlyIf,
        httpMetadata: { contentType },
        customMetadata: filenameMetadata(filename),
      });
      return object ? { etag: object.httpEtag } : null;
    },
  };
}

export default {
  async fetch(request, env) {
    let user;
    try {
      user = workspaceAuth(env.BITBAY_USERS)(request);
    } catch (error) {
      console.error(JSON.stringify({
        message: "Workspace sign-in configuration is invalid",
        error: error.name,
      }));
      return new Response("Workspace sign-in is unavailable.", {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const url = new URL(request.url);
    const workspace = { storage: r2Storage(env.BITBAY_BUCKET), user };
    if (url.pathname.startsWith("/api/")) return handleApi(request, workspace);
    if (!user) return signInResponse();
    if (request.method !== "GET" && request.method !== "HEAD")
      return new Response("Not found", { status: 404 });

    url.pathname = publicAssetPath(url.pathname);
    const asset = await env.ASSETS.fetch(new Request(url, { method: request.method }));
    const page = url.pathname === "/index.html" && asset.ok;
    const headers = new Headers(asset.headers);
    let body = asset.body;
    if (page) {
      for (const header of ["Content-Length", "Content-Encoding", "ETag", "Last-Modified"])
        headers.delete(header);
      if (request.method === "GET")
        body = await renderPage(await asset.text(), workspace);
    }
    headers.set("Cache-Control", page ? "private, no-store" : "private, no-cache");
    headers.set("Referrer-Policy", "same-origin");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(body, { status: asset.status, headers });
  },
};
