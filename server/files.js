import { demoReports } from "./demo.js";
import { check, byId } from "./domain.js";
import { hasRole } from "../public/permissions.js";
import { getChannel } from "./chat.js";
import { readState, transact } from "./state.js";
import { boundedBytes } from "./git.js";
export async function uploadFile(request, storage, user, channel) {
  check(hasRole(user, "operator"), "Your role cannot upload files.", 403);
  const { state } = await readState(storage);
  getChannel(state, channel, user);
  check(
    (state.uploads || []).length < (storage.demo ? 50 : 1500),
    "Workspace file limit reached.",
    409,
  );
  const name =
    decodeURIComponent(request.headers.get("X-Filename") || "attachment")
      .replace(/[\r\n\\/\x00-\x1f]/g, "_")
      .slice(0, 160) || "attachment";
  const bytes = await boundedBytes(request, 5 * 1024 * 1024);
  check(bytes.length, "Choose a nonempty file.");
  const id = crypto.randomUUID();
  await storage.put("chat-files/" + id, new Uint8Array(bytes), {
    ifNoneMatch: "*",
  });
  const meta = { id, channel, owner: user.id, name, size: bytes.length };
  await transact(storage, null, (s) => {
    getChannel(s, channel, user);
    (s.uploads ||= []).push(meta);
    return {};
  });
  return { id, name, size: bytes.length };
}
export async function downloadFile(storage, user, id) {
  const { state } = await readState(storage),
    f = byId(state.uploads || [], id, "File");
  getChannel(state, f.channel, user);
  check(
    f.owner === user.id ||
      state.messages.some(
        (m) => !m.deleted && m.files?.some((x) => x.id === id),
      ),
    "File is not shared.",
    403,
  );
  const obj = storage.demo && f.sample && Object.hasOwn(demoReports, f.name)
    ? { body: demoReports[f.name] }
    : await storage.get("chat-files/" + id);
  check(obj, "File not found.", 404);
  return new Response(obj.body, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(f.size),
      "Content-Disposition":
        "attachment; filename*=UTF-8''" + encodeURIComponent(f.name),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
