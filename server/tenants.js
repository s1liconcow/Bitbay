import { check } from "./domain.js";
import { objGitBackend } from "./objgit.js";
export const originalWorkspace = "original";
export const validTenant = (id) =>
  typeof id === "string" &&
  (id === originalWorkspace ||
    /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|demo-[a-f0-9]{64})$/.test(
      id,
    ));
export function appStorage(env) {
  check(!env.OBJGIT_WORKSPACE || validTenant(env.OBJGIT_WORKSPACE), "Invalid ObjGit workspace.", 503);
  return {
    ...r2Storage(env.GIT, env.MEMORY || env.LIVE),
    objgit: objGitBackend(env),
  };
}
export function r2Storage(bucket, rooms) {
  return {
    rooms,
    async get(key) {
      const o = await bucket.get(key);
      return o && { body: o.body, etag: o.httpEtag, size: o.size };
    },
    async put(
      key,
      value,
      { ifMatch, ifNoneMatch, contentType = "application/octet-stream" } = {},
    ) {
      const onlyIf = new Headers();
      if (ifMatch) onlyIf.set("If-Match", ifMatch);
      if (ifNoneMatch) onlyIf.set("If-None-Match", ifNoneMatch);
      const o = await bucket.put(key, value, {
        onlyIf,
        httpMetadata: { contentType },
      });
      return o && { etag: o.httpEtag };
    },
  };
}
export function tenantStorage(storage, workspaceId) {
  check(validTenant(workspaceId), "Invalid workspace address.", 404);
  const demo = workspaceId.startsWith("demo-");
  const prefix = workspaceId === originalWorkspace
    ? ""
    : (demo ? "demos/" : "workspaces/") + workspaceId + "/";
  return {
    workspaceId,
    demo,
    objgit: storage.objgit?.(workspaceId),
    memory: storage.rooms
      ? (operation) => storage.rooms.getByName(workspaceId).memory(operation)
      : null,
    get: (key) => storage.get(prefix + key),
    put: (key, data, options) => storage.put(prefix + key, data, options),
  };
}
