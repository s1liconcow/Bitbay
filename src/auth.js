import { createHash, timingSafeEqual } from "node:crypto";
import { clean } from "./domain.js";

const passwordHash = (password) => createHash("sha256").update(password).digest();

export function workspaceAuth(raw) {
  let accounts;
  try {
    accounts = JSON.parse(raw ?? "null");
  } catch {
    throw new Error("BITBAY_USERS must be valid JSON.");
  }
  if (
    !accounts ||
    typeof accounts !== "object" ||
    Array.isArray(accounts) ||
    Object.keys(accounts).length === 0
  )
    throw new Error("Set BITBAY_USERS to a JSON object containing workspace accounts.");

  const users = new Map();
  const ids = new Set();
  for (const [login, account] of Object.entries(accounts)) {
    const { password, name = login, id = "user-" + login } = account ?? {};
    if (
      !/^[a-zA-Z0-9._-]{1,80}$/.test(login) ||
      typeof id !== "string" ||
      !/^[a-zA-Z0-9._-]{1,128}$/.test(id) ||
      ids.has(id) ||
      typeof name !== "string" ||
      !name.trim() ||
      typeof password !== "string" ||
      !password
    )
      throw new Error("Each BITBAY_USERS account needs a password and a unique valid member ID.");
    ids.add(id);
    users.set(login, {
      hash: passwordHash(password),
      user: { id, name: clean(name, 70), verified: true },
    });
  }

  return (request) => {
    const auth = request.headers.get("Authorization")?.match(/^Basic\s+([A-Za-z0-9+/]+=*)$/i);
    if (!auth) return null;
    const value = Buffer.from(auth[1], "base64").toString("utf8");
    const split = value.indexOf(":");
    if (split < 0) return null;
    const account = users.get(value.slice(0, split));
    if (!account || !timingSafeEqual(account.hash, passwordHash(value.slice(split + 1))))
      return null;
    return account.user;
  };
}

export function devUser(request) {
  const member = clean(
    request.headers.get("x-bitbay-member") ??
      request.headers.get("x-foundry-member"),
    50,
  ).replace(/[^a-zA-Z0-9-]/g, "");
  let name =
    clean(
      request.headers.get("x-bitbay-name") ?? request.headers.get("x-foundry-name"),
      165,
    ) || "Alex Morgan";
  try {
    name = decodeURIComponent(name);
  } catch {}
  return {
    id: "local-" + (member || "preview"),
    name: name.slice(0, 55),
    verified: false,
  };
}
