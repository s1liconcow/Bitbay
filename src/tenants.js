// The original workspace keeps its deployed object keys and provider tokens.
export const originalWorkspace = "original";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function tenantStorage(storage, workspaceId) {
  if (workspaceId === originalWorkspace) return storage;
  if (!uuid.test(workspaceId)) throw new Error("Invalid workspace identifier.");
  const prefix = "workspaces/" + workspaceId + "/";
  return {
    workspaceId,
    get: (key) => storage.get(prefix + key),
    put: (key, value, options) => storage.put(prefix + key, value, options),
    delete: (key) => storage.delete(prefix + key),
  };
}

export function runnerWorkspace(token) {
  const parts = token.split(".");
  if (
    parts.length === 3 &&
    parts[0] === "bb" &&
    uuid.test(parts[1]) &&
    /^[0-9a-f]{64}$/.test(parts[2])
  )
    return parts[1];
  return parts.length === 1 ? originalWorkspace : null;
}
