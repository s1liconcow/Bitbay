import { DurableObject } from "cloudflare:workers";
import { initializeMemory, memoryOperation } from "./memory-store.js";
import { mailOperation } from "./mail-store.js";
export class WorkspaceLive extends DurableObject {
  mail(request) {
    const storage = this.ctx.storage;
    const sql = (query, ...args) => storage.sql.exec(query, ...args).toArray();
    return storage.transactionSync(() => mailOperation(sql, request));
  }
  memory(request) {
    const storage = this.ctx.storage;
    const sql = (query, ...args) => storage.sql.exec(query, ...args).toArray();
    if (!this.memoryReady) {
      storage.transactionSync(() => initializeMemory(sql));
      this.memoryReady = true;
    }
    return storage.transactionSync(() => memoryOperation(sql, request));
  }
  async fetch(req) {
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      return new Response("WebSocket required", { status: 426 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }
  typing = new Map();
  updateTyping(channel, thread, user) {
    const now = Date.now();
    for (const [key, entry] of this.typing)
      if (entry.expires <= now) this.typing.delete(key);
    this.typing.set(JSON.stringify([channel, thread, user.id]), {
      channel,
      thread,
      name: user.name,
      id: user.id,
      expires: now + 5500,
    });
    this.broadcast("typing");
  }
  readTyping(channel) {
    return [...this.typing.values()].filter(
      (item) => item.channel === channel && item.expires > Date.now(),
    );
  }
  changed() {
    this.broadcast("changed");
  }
  broadcast(event) {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(event);
      } catch {
        ws.close(1011, "Reconnect");
      }
    }
  }
  webSocketMessage(ws, message) {
    if (message === "ping") ws.send("pong");
  }
  webSocketClose(ws, code, reason) {
    if (code === 1000 || (code >= 3000 && code <= 4999)) ws.close(code, reason);
    else ws.close();
  }
  webSocketError(ws) {
    ws.close(1011, "Reconnect");
  }
}
