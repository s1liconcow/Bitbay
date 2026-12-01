import { serveApplication } from "./application.js";
import { filenameMetadata, storedFilename } from "./object-metadata.js";

function r2Storage(bucket) {
  return {
    delete: (key) => bucket.delete(key),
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
  fetch(request, env) {
    return serveApplication(request, {
      storage: r2Storage(env.BITBAY_BUCKET),
      origin: env.BITBAY_ORIGIN || undefined,
      owner: env.BITBAY_OWNER,
      emailSecret: env.BITBAY_AUTH_SECRET,
      ip: request.headers.get("CF-Connecting-IP") ?? "unknown",
      sendMail: env.EMAIL && env.BITBAY_EMAIL_FROM && (async (message) => {
        await env.EMAIL.send({ from: { email: env.BITBAY_EMAIL_FROM, name: "bitbay" }, ...message });
      }),
      publicFile(request, path) {
        const target = new URL(request.url);
        target.pathname = path;
        target.search = "";
        return env.ASSETS.fetch(new Request(target, { method: request.method }));
      },
    });
  },
};
