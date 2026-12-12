import { DurableObject } from "cloudflare:workers";
export { WorkspaceLive } from "../../../server/live-room.js";

// Only the Cloud Run service subnet can reach this listener. The web app
// authenticates the workspace before forwarding a socket or a typing request.
export class ChiefLimit extends DurableObject {
  take() {
    const minute = Math.floor(Date.now() / 60000);
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      sql.exec(
        "CREATE TABLE IF NOT EXISTS quota (id INTEGER PRIMARY KEY, minute INTEGER, hits INTEGER)",
      );
      const { hits } = sql
        .exec(
          "INSERT INTO quota VALUES (1, ?, 1) ON CONFLICT(id) DO UPDATE SET hits = CASE WHEN minute = excluded.minute THEN hits + 1 ELSE 1 END, minute = excluded.minute RETURNING hits",
          minute,
        )
        .one();
      return { success: hits <= 12 };
    });
  }
}
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path === "/healthz") return new Response("ok");
    const limit = /^\/limit\/([0-9a-f]{64})$/.exec(path);
    if (limit && request.method === "POST")
      return Response.json(await env.LIMIT.getByName(limit[1]).take());
    const match =
      /^\/rooms\/([a-z0-9-]{1,80})\/(socket|changed|typing|list|memory)$/.exec(path);
    if (!match) return new Response(null, { status: 404 });
    const room = env.LIVE.getByName(match[1]);
    if (match[2] === "socket") return room.fetch(request);
    if (request.method !== "POST") return new Response(null, { status: 405 });
    if (match[2] === "memory")
      return Response.json(await room.memory(await request.json()));
    if (match[2] === "changed") await room.changed();
    else {
      const { channel, thread, user } = await request.json();
      if (match[2] === "list")
        return Response.json(await room.readTyping(channel));
      await room.updateTyping(channel, thread, user);
    }
    return new Response(null, { status: 204 });
  },
};
