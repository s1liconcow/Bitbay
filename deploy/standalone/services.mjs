import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import worker from "../../server/worker.js";
import { dispatchWork } from "../../server/background.js";
import { validTenant } from "../../server/tenants.js";

export function liveRooms() {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 512 });
  const rooms = new Map(), limits = new Map();
  function room(id) {
    if (!rooms.has(id)) rooms.set(id, { clients: new Set(), typing: new Map() });
    return rooms.get(id);
  }
  function broadcast(r, event) {
    for (const ws of r.clients) {
      if (ws.bufferedAmount > 65536) ws.terminate();
      else ws.send(event);
    }
  }
  setInterval(() => {
    for (const [id, r] of rooms) {
      for (const [k, v] of r.typing) if (v.expires <= Date.now()) r.typing.delete(k);
      if (!r.clients.size && !r.typing.size) rooms.delete(id);
    }
    for (const [k, v] of limits) if (v.until < Date.now()) limits.delete(k);
  }, 10000).unref();
  return {
    CHIEF_LIMIT: {
      limit({ key }) {
        if (!(limits.get(key)?.until > Date.now()))
          limits.set(key, { until: Date.now() + 60000, count: 0 });
        return { success: ++limits.get(key).count <= 12 };
      },
    },
    LIVE: {
      getByName(id) {
        return {
          fetch: () => new Response(null, { status: 426 }),
          changed() {
            if (rooms.has(id)) broadcast(room(id), "changed");
          },
          updateTyping(channel, thread, user) {
            const r = room(id);
            r.typing.set(JSON.stringify([channel, thread, user.id]),
              { channel, thread, id: user.id, name: user.name, expires: Date.now() + 5500 });
            broadcast(r, "typing");
          },
          readTyping(channel) {
            return [...room(id).typing.values()].filter(t => t.channel === channel && t.expires > Date.now());
          },
        };
      },
    },
    async upgrade(req, socket, head, request, env) {
      let id;
      const auth = { ...env, LIVE: { getByName(key) {
        return { fetch() { id = key; return new Response(null, { status: 204 }); } };
      } } };
      const response = await worker.fetch(request, auth);
      if (response.status !== 204 || !id) return socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      sockets.handleUpgrade(req, socket, head, ws => {
        const r = room(id);
        r.clients.add(ws);
        ws.on("close", () => r.clients.delete(ws));
        ws.on("error", () => ws.terminate());
        ws.on("message", b => { if (b.toString() === "ping") ws.send("pong"); });
      });
    },
  };
}

// Workspace work[] is the durable queue. Timers are only wakeups. Recover
// queued jobs and expired leases on leadership changes, including the crash
// window between a workspace commit and WORK.sendBatch.
export function queue(env) {
  const waiting = new Map(), running = new Set();
  let stopped = false, timer;
  function enqueue(body, at, tries = 0) {
    const id = JSON.stringify([body.tenant, body.key]);
    if (waiting.has(id) && waiting.get(id).at <= at) return;
    waiting.set(id, { body, at, tries });
  }
  function pump() {
    clearTimeout(timer);
    if (stopped || running.size >= 4) return;
    let next = Infinity;
    for (const [id, job] of waiting) {
      if (running.has(id)) continue;
      if (job.at > Date.now()) {
        next = Math.min(next, job.at);
        continue;
      }
      waiting.delete(id);
      running.add(id);
      dispatchWork(env, job.body).catch(err => {
        const delay = err.retryAfter || (err.status === 409 ? 5 : Math.min(90, 2 ** job.tries));
        enqueue(job.body, Date.now() + delay * 1000, job.tries + 1);
      }).finally(() => {
        running.delete(id);
        pump();
      });
      if (running.size >= 4) break;
    }
    if (Number.isFinite(next)) timer = setTimeout(pump, Math.min(2 ** 30, next - Date.now()));
  }
  return {
    async sendBatch(messages) {
      for (const { body, delaySeconds = 0 } of messages)
        enqueue(body, Date.now() + delaySeconds * 1000);
      setImmediate(pump);
    },
    async recover() {
      const keys = await env.GIT.keys("", "workspace.json");
      for (const key of keys) {
        if (stopped) break;
        const tenant = key === "workspace.json" ? "original" : /^(?:workspaces|demos)\/([^/]+)\/workspace\.json$/.exec(key)?.[1];
        if (!validTenant(tenant)) continue;
        const { work } = JSON.parse((await env.GIT.get(key)).body);
        for (const j of work || [])
          if (j.status === "working" || j.status === "queued")
            enqueue({ tenant, key: j.key }, Math.max(j.notBefore || 0, j.until || 0));
        pump();
      }
    },
    stop() { stopped = true; clearTimeout(timer); },
  };
}

async function post(url, key, body) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname))
    throw Error("External adapters require HTTPS");
  const response = await fetch(url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(90000),
    headers: { "Content-Type": "application/json", ...(key && { Authorization: "Bearer " + key }) },
    body: JSON.stringify(body) });
  if (!response.ok) throw Error("Adapter returned HTTP " + response.status);
  return response;
}
export function integrations(cfg) {
  return {
    OBJGIT_URL: cfg.BITBAY_OBJGIT_URL, OBJGIT_TOKEN: cfg.OBJGIT_TOKEN,
    OBJGIT_WORKSPACE: cfg.BITBAY_OBJGIT_WORKSPACE,
    GITHUB_CLIENT_ID: cfg.GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET: cfg.GITHUB_CLIENT_SECRET,
    SENDER: cfg.BITBAY_EMAIL_FROM || "access@bitbay.invalid",
    MAIL_SENDER: cfg.BITBAY_MAIL_SENDER, MAILBOXES: cfg.BITBAY_MAILBOXES,
    EMAIL: {
      async send(m) {
        if (cfg.BITBAY_MAIL_URL) {
          const r = await post(cfg.BITBAY_MAIL_URL, cfg.BITBAY_MAIL_KEY,
            { ...m, from: m.from.name + " <" + m.from.email + ">" });
          return r.json();
        }
        const dir = join(cfg.DATA, "outbox");
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(join(dir, Date.now() + "-" + randomUUID() + ".json"), JSON.stringify(m),
          { mode: 0o600, flag: "wx" });
      },
    },
    ...(cfg.BITBAY_AI_URL && {
      HOSTED_MODEL: cfg.BITBAY_AI_MODEL,
      AI: {
        async run(model, input) {
          const r = await post(cfg.BITBAY_AI_URL, cfg.BITBAY_AI_KEY,
            { ...input, model: cfg.BITBAY_AI_MODEL || model, stream: false });
          const result = await r.json();
          return { response: result.choices[0].message.content, usage: result.usage };
        },
      },
    }),
  };
}
