import { routeAddress, queueApproval } from "./address.js";
import { agentDirectory, mentionPattern } from "../public/team.js";
import { readAuth } from "./auth-store.js";
import { Buffer } from "node:buffer";
import { check, byId, Problem } from "./domain.js";
import { event, transact, readState } from "./state.js";
import { askChief, queueWork } from "./chat.js";

const links = (c) => [
  { remote: c.remoteChannel, channel: c.channel },
  ...(c.links || []),
];
export const slackLink = (config, channel) =>
  links(config).find((l) => l.channel === channel);
export async function slackCall(ctx, token, method, params = {}) {
  const fetcher = ctx.slackFetch || fetch;
  const read = [
    "users.info",
    "users.lookupByEmail",
    "users.conversations",
    "conversations.info",
    "conversations.history",
    "conversations.replies",
    "files.getUploadURLExternal",
    "files.info",
  ].includes(method);
  const url = new URL("https://slack.com/api/" + method);
  if (read)
    for (const [key, value] of Object.entries(params))
      url.searchParams.set(key, String(value));
  const res = await fetcher(url.toString(), {
    method: read ? "GET" : "POST",
    redirect: "error",
    headers: {
      Authorization: "Bearer " + token,
      ...(!read && { "Content-Type": "application/json; charset=utf-8" }),
    },
    ...(!read && { body: JSON.stringify(params) }),
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 429) {
    const error = new Problem("Slack rate limit. Delivery will retry.", 429);
    error.retryAfter = Math.max(
      1,
      Number(res.headers.get("Retry-After")) || 60,
    );
    throw error;
  }
  check(res.ok, "Slack is temporarily unavailable.", 503);
  const v = await res.json();
  if (!v.ok) {
    if (
      ["already_reacted", "no_reaction", "already_pinned", "no_pin"].includes(
        v.error,
      )
    )
      return {};
    throw new Problem(
      "Slack " +
        method +
        " returned " +
        String(v.error || "an error").slice(0, 75) +
        ".",
      ["internal_error", "fatal_error", "ratelimited"].includes(v.error)
        ? 503
        : 422,
    );
  }
  return v;
}
function sourceUrl(team, ch, ts) {
  return (
    "https://app.slack.com/client/" +
    team +
    "/" +
    ch +
    "?message_ts=" +
    encodeURIComponent(ts)
  );
}
function imported(s, config, remote, ts) {
  return (
    s.messages.find(
      (m) =>
        m.slack?.connection === config.id &&
        m.slack.remote === remote &&
        m.slack.ts === ts,
    ) ||
    s.messages.find(
      (m) =>
        m.id === "slack-" + config.id + "-" + ts &&
        m.channel === links(config).find((l) => l.remote === remote)?.channel,
    )
  );
}
export function ingestSlack(s, config, payload, { history = false } = {}) {
  const e = payload.event;
  if (
    payload.type !== "event_callback" ||
    payload.team_id !== config.team ||
    !e
  )
    return false;
  const remote = e.channel || e.channel_id || e.item?.channel;
  let link = links(config).find((l) => l.remote === remote);
  if (
    !link &&
    config.autoJoin &&
    e.channel_type === "channel" &&
    e.type === "message" &&
    /^C[A-Z0-9]+$/.test(remote) &&
    s.channels.length < 100
  ) {
    const id = "slack-" + remote.toLowerCase();
    if (!s.channels.some((c) => c.id === id))
      s.channels.push({ id, name: remote, topic: "", slackRemote: remote });
    link = { remote, channel: id };
    (config.links ||= []).push(link);
    queueWork(s, "slack", crypto.randomUUID(), {
      connection: config.id,
      channel: id,
      op: "describe",
    });
  }
  if (!link) return false;
  const c = byId(s.channels, link.channel, "Channel");
  if (
    ["reaction_added", "reaction_removed", "pin_added", "pin_removed"].includes(
      e.type,
    )
  ) {
    const m = imported(s, config, remote, e.item?.ts || e.item?.message?.ts);
    if (!m || e.user === config.botUser) return false;
    if (e.type === "reaction_added" && e.reaction === "lgtm" && config.bot)
      queueApproval(
        s,
        m,
        { slackUser: e.user, connection: config.id },
        "slack-approval-" + m.id + "-" + e.user,
      );
    if (e.type.startsWith("pin_")) m.pinned = e.type === "pin_added";
    else if (
      /^[\w+-]{1,65}$/.test(e.reaction) &&
      !Object.hasOwn(Object.prototype, e.reaction)
    ) {
      const id = "slack:" + e.user;
      m.reactions ||= {};
      const g = (m.reactions[e.reaction] || []).filter((x) => x.id !== id);
      if (e.type === "reaction_added")
        g.push({ id, name: config.profiles?.[e.user] || e.user });
      if (g.length) m.reactions[e.reaction] = g;
      else delete m.reactions[e.reaction];
    }
    return true;
  }
  if (
    !["message", "app_mention"].includes(e.type) ||
    (e.subtype &&
      ![
        "bot_message",
        "message_changed",
        "message_deleted",
        "thread_broadcast",
        "file_share",
      ].includes(e.subtype))
  )
    return false;
  const msg = e.message || e,
    ts = e.deleted_ts || msg.ts;
  if (!/^\d+\.\d+$/.test(ts || "")) return false;
  const owned =
    (msg.user === config.botUser ||
      (msg.bot_id && msg.bot_id === config.botId)) &&
    !!config.botUser;
  const echoId =
    owned && (msg.metadata?.event_payload?.message_id || msg.client_msg_id);
  const echoFile =
    owned &&
    msg.files?.length &&
    s.messages.find(
      (m) =>
        m.channel === c.id &&
        !m.source &&
        m.slackFileIds?.includes(msg.files[0].id),
    );
  let existing =
    imported(s, config, remote, ts) ||
    (echoId && s.messages.find((m) => m.id === echoId && m.channel === c.id)) ||
    echoFile;
  const version = Number(e.event_ts || msg.edited?.ts || e.ts || ts);
  const ref = { connection: config.id, remote, ts };
  if (
    existing &&
    !existing.source &&
    (owned || e.subtype === "message_deleted")
  ) {
    existing.slack = ref;
    if (e.subtype === "message_deleted") {
      existing.deleted = true;
      existing.body = "";
      existing.files = [];
      existing.pinned = false;
      delete existing.reactions;
    }
    return true;
  }
  if (existing?.source?.version >= version) return false;
  const parentTs = msg.thread_ts && msg.thread_ts !== ts ? msg.thread_ts : null,
    parent = parentTs
      ? imported(s, config, remote, parentTs)?.id ||
        "slack-" + config.id + "-" + parentTs
      : null;
  const deleted = e.subtype === "message_deleted",
    body = deleted ? "" : String(msg.text || "").slice(0, 12000);
  const files = (msg.files || [])
    .filter((f) =>
      /^https:\/\/[a-z0-9.-]+\.slack\.com\//i.test(f.permalink || ""),
    )
    .slice(0, 10)
    .map((f) => ({
      id: f.id,
      name: String(f.title || f.name || "Slack file").slice(0, 180),
      url: f.permalink,
      size: f.size,
    }));
  if (!body && !deleted && !files.length) return false;
  const id = existing?.id || "slack-" + config.id + "-" + ts;
  const data = {
    id,
    channel: c.id,
    author: String(
      msg.user_profile?.display_name ||
        msg.username ||
        config.profiles?.[msg.user] ||
        msg.user ||
        "Slack",
    ).slice(0, 70),
    authorId: "slack:" + msg.user,
    body,
    at: Math.floor(Number(ts) * 1000),
    parent,
    slack: ref,
    files,
    deleted,
    bot: !!(msg.bot_id || msg.subtype === "bot_message"),
    broadcast: e.subtype === "thread_broadcast",
    source: { kind: "Slack", version, url: sourceUrl(config.team, remote, ts) },
    ...(msg.edited || e.subtype === "message_changed"
      ? { edited: Math.floor(version * 1000) }
      : {}),
  };
  if (msg.reactions && !existing?.reactions) {
    data.reactions = Object.fromEntries(
      msg.reactions
        .filter(
          (r) =>
            /^[a-z0-9_+-]+$/.test(r.name) &&
            !Object.hasOwn(Object.prototype, r.name),
        )
        .map((r) => [
          r.name,
          (r.users || []).map((id) => ({
            id: "slack:" + id,
            name: config.profiles?.[id] || id,
          })),
        ]),
    );
  }
  if (msg.pinned_to?.includes(remote)) data.pinned = true;
  if (config.bot && msg.user && !data.bot && !config.profiles?.[msg.user])
    queueWork(s, "slack", "profile-" + config.id + "-" + msg.user, {
      connection: config.id,
      op: "profile",
      channel: c.id,
      slackUser: msg.user,
    });
  if (existing) Object.assign(existing, data);
  else {
    check(s.messages.length < 5000, "Workspace message limit reached.", 409);
    s.messages.unshift(data);
  }
  if (!history)
    event(
      s,
      "chat",
      data.author,
      deleted
        ? "removed a Slack message"
        : existing
          ? "edited a Slack message"
          : "posted in #" + c.name,
      body.slice(0, 160),
      "#" + c.name,
      id,
    );
  if (!history && !existing && !data.bot && !deleted && config.bot) {
    const mention =
      !!config.botUser && body.includes("<@" + config.botUser + ">");
    const who = { slackUser: msg.user, connection: config.id };
    const mentions = [...body.matchAll(/<@([A-Z0-9]+)>/g)]
      .map((v) => v[1])
      .filter(
        (u) =>
          u !== config.botUser &&
          !Object.values(config.agentIds || {}).includes(u),
      );
    for (const uid of new Set(mentions)) {
      queueWork(s, "slack", "mention-" + id + "-" + uid, {
        connection: config.id,
        channel: c.id,
        op: "mention",
        slackUser: uid,
        message: id,
      });
    }
    if (!routeAddress(s, c, data, who, config) && (!mentions.length || mention))
      askChief(s, c, data, who, mention || e.type === "app_mention");
  }
  return true;
}
function slackText(config, message, base) {
  const links = [];
  const entries = [
    ...(message.actions || []),
    ...(message.card
      ? [
          { type: "issue.open", id: message.card.issue },
          { type: "run.open", id: message.card.run },
        ]
      : []),
  ];
  for (const item of entries)
    if (
      base &&
      item.id &&
      (/^(issue|run)\./.test(item.type) || item.type === "agent.delegate")
    )
      links.push(
        "<" +
          base +
          "#" +
          (item.type.startsWith("issue") ? "issues" : "runs") +
          "/" +
          encodeURIComponent(item.id) +
          "|" +
          item.id +
          ">",
      );
  let text = message.body.replace(
    /(^|\s)@(?:chief(?:[ -]of[ -]staff)?|cos)\b/gi,
    (_, space) => space + "<@" + config.botUser + ">",
  );
  for (const [id, remote] of Object.entries(config.agentIds || {})) {
    const handle = config.agentHandles?.[id] || id;
    if (handle !== "chief")
      text = text.replace(
        mentionPattern(handle),
        remote.startsWith("S")
          ? "<!subteam^" + remote + ">"
          : "<@" + remote + ">",
      );
  }
  return (
    "*" +
    message.author.replace(/[<>&*]/g, "") +
    "*" +
    (text ? "\n" + text : "") +
    (links.length ? "\n" + links.join(" · ") : "")
  );
}
async function shareFiles(ctx, storage, job, config, link, m, threadTs, api) {
  const progress = () =>
    readState(storage).then(({ state }) =>
      state.work.find((w) => w.key === job.key),
    );
  const save = async (fn) =>
    transact(storage, null, (s) => {
      fn(
        s.work.find((w) => w.key === job.key),
        byId(s.messages, m.id, "Message"),
      );
      return {};
    });
  const slots = { ...(job.fileSlots || {}) };
  for (const f of m.files) {
    if (slots[f.id]) continue;
    const slot = await api("files.getUploadURLExternal", {
      filename: f.name,
      length: f.size,
    });
    const u = new URL(slot.upload_url);
    check(
      u.protocol === "https:" &&
        u.hostname === "files.slack.com" &&
        u.pathname.startsWith("/upload/") &&
        /^F[A-Z0-9]+$/.test(slot.file_id),
      "Slack returned an invalid upload destination.",
      502,
    );
    const obj = await storage.get("chat-files/" + f.id);
    check(obj, "Shared file is unavailable.", 404);
    const bytes = await new Response(obj.body).arrayBuffer();
    const sent = await (ctx.slackFetch || fetch)(u.href, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: bytes,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    check(sent.ok, "Slack file upload failed. Delivery will retry.", 503);
    slots[f.id] = slot.file_id;
    await save((w, msg) => {
      (w.fileSlots ||= {})[f.id] = slot.file_id;
      msg.slackFileIds = Object.values(w.fileSlots);
    });
  }
  const first = slots[m.files[0].id];
  async function sharedTs() {
    try {
      const { file } = await api("files.info", { file: first });
      const entries = [
        ...(file?.shares?.public?.[link.remote] || []),
        ...(file?.shares?.private?.[link.remote] || []),
      ];
      return (
        entries.find((e) =>
          threadTs
            ? e.thread_ts === threadTs
            : !e.thread_ts || e.thread_ts === e.ts,
        )?.ts || entries[0]?.ts
      );
    } catch (e) {
      if (e.message.includes("file_not_found")) return;
      throw e;
    }
  }
  const current = await progress();
  let ts = current.shareAttempted && (await sharedTs());
  if (!ts && !current.filesCompleted) {
    await save((w) => {
      w.shareAttempted = true;
    });
    try {
      const result = await api("files.completeUploadExternal", {
        files: m.files.map((f) => ({ id: slots[f.id], title: f.name })),
        channel_id: link.remote,
        initial_comment: slackText(
          config,
          m,
          ctx.origin + "/app?workspace=" + storage.workspaceId,
        ),
        ...(threadTs ? { thread_ts: threadTs } : {}),
      });
      ts = result.ts;
    } catch (e) {
      if (!e.message.includes("already_complete")) throw e;
    }
    await save((w) => {
      w.filesCompleted = true;
    });
  }
  ts ||= await sharedTs();
  if (!ts) {
    const { state } = await readState(storage);
    ts = byId(state.messages, m.id, "Message").slack?.ts;
  }
  check(ts, "Waiting for Slack to confirm the file message.", 503);
  await save((w, msg) => {
    msg.slack = { connection: config.id, remote: link.remote, ts };
  });
}
export async function deliverSlack(ctx, storage, job, token, historyToken) {
  const { state } = await readState(storage),
    config = byId(state.integrations || [], job.connection, "Slack connection"),
    link = slackLink(config, job.channel);
  check(link, "Slack channel mapping was removed.", 404);
  const api = (method, b) => slackCall(ctx, token, method, b);
  if (job.op === "discover") {
    if (!config.autoJoin) return;
    const page = await api("users.conversations", {
      types: "public_channel",
      exclude_archived: true,
      limit: 100,
      ...(job.cursor && { cursor: job.cursor }),
    });
    return transact(storage, null, (s) => {
      const current = byId(s.integrations, config.id, "Integration");
      for (const remote of page.channels || []) {
        if (
          remote.is_private ||
          remote.is_archived ||
          s.channels.length >= 100 ||
          s.integrations.some(
            (c) =>
              c.kind === "slack" &&
              c.team === config.team &&
              links(c).some((l) => l.remote === remote.id),
          )
        )
          continue;
        const id = "slack-" + remote.id.toLowerCase();
        if (s.channels.some((c) => c.id === id)) continue;
        s.channels.push({
          id,
          name: String(remote.name).slice(0, 80),
          topic: String(remote.topic?.value || "").slice(0, 250),
          slackRemote: remote.id,
        });
        (current.links ||= []).push({ remote: remote.id, channel: id });
      }
      if (page.response_metadata?.next_cursor)
        queueWork(s, "slack", crypto.randomUUID(), {
          op: "discover",
          cursor: page.response_metadata.next_cursor,
          connection: config.id,
          channel: config.channel,
        });
      return {};
    });
  }
  if (job.op === "mention") {
    const remote = (await api("users.info", { user: job.slackUser })).user;
    if (
      !remote ||
      remote.is_bot ||
      remote.deleted ||
      remote.team_id !== config.team
    )
      return;
    const auth = (await readAuth(ctx))?.state,
      account = auth?.members.find(
        (a) => a.email === remote.profile?.email?.toLowerCase(),
      );
    const seat = auth?.memberships.find(
      (m) =>
        m.accountId === account?.id &&
        !m.removed &&
        m.workspaceId === storage.workspaceId,
    );
    if (!seat) return;
    return transact(storage, null, (s) => {
      const m = byId(s.messages, job.message, "Message");
      (m.slackMentionNames ||= {})[job.slackUser] = account.name;
      m.mentions = [...new Set([...(m.mentions || []), seat.id])];
      const c = byId(s.integrations, config.id, "Integration");
      (c.profiles ||= {})[job.slackUser] = account.name;
      return {};
    });
  }
  if (job.op === "profile") {
    const person = (await api("users.info", { user: job.slackUser })).user,
      name = String(
        person?.profile?.display_name ||
          person?.real_name ||
          person?.name ||
          job.slackUser,
      ).slice(0, 70);
    return transact(storage, null, (s) => {
      const c = byId(s.integrations, config.id, "Integration");
      (c.profiles ||= {})[job.slackUser] = name;
      for (const m of s.messages) {
        if (m.slack?.connection !== c.id) continue;
        if (m.authorId === "slack:" + job.slackUser) m.author = name;
        for (const group of Object.values(m.reactions || {}))
          for (const p of group)
            if (p.id === "slack:" + job.slackUser) p.name = name;
      }
      return {};
    });
  }
  if (job.op === "describe") {
    const info = await api("conversations.info", { channel: link.remote });
    check(
      !info.channel.is_private,
      "Private channels require an explicit mapping.",
      403,
    );
    return transact(storage, null, (s) => {
      const c = byId(s.channels, link.channel, "Channel");
      c.name = String(info.channel.name || c.name).slice(0, 80);
      c.topic = String(info.channel.topic?.value || "").slice(0, 250);
      return {};
    });
  }
  if (job.op === "history" || job.op === "replies") {
    const thread = job.op === "replies",
      cursorKey = link.remote + (thread ? ":" + job.ts : ""),
      cursor = config.cursors?.[cursorKey];
    if (cursor === "complete") return;
    const batch = await slackCall(
      ctx,
      thread && historyToken ? historyToken : token,
      thread ? "conversations.replies" : "conversations.history",
      {
        channel: link.remote,
        limit: 15,
        ...(cursor ? { cursor } : {}),
        ...(thread ? { ts: job.ts } : {}),
      },
    );
    return transact(storage, null, (s) => {
      const current = byId(s.integrations, job.connection, "Connection");
      for (const m of (batch.messages || []).slice().reverse()) {
        ingestSlack(
          s,
          current,
          {
            type: "event_callback",
            team_id: current.team,
            event: { ...m, type: "message", channel: link.remote },
          },
          { history: true },
        );
        if (!thread && m.reply_count > 0 && historyToken)
          queueWork(s, "slack", "history-thread-" + current.id + "-" + m.ts, {
            op: "replies",
            ts: m.ts,
            connection: current.id,
            channel: job.channel,
          });
      }
      (current.cursors ||= {})[cursorKey] =
        batch.response_metadata?.next_cursor || "complete";
      if (batch.response_metadata?.next_cursor)
        queueWork(
          s,
          "slack",
          "history-" +
            current.id +
            "-" +
            cursorKey +
            "-" +
            batch.response_metadata.next_cursor,
          {
            op: job.op,
            ts: job.ts,
            connection: current.id,
            channel: job.channel,
          },
        );
      return {};
    });
  }
  const m = byId(state.messages, job.message, "Message");
  if (["post", "edit"].includes(job.op) && m.mentions?.length) {
    const auth = (await readAuth(ctx))?.state;
    for (const id of m.mentions) {
      const seat = auth?.memberships.find(
        (x) =>
          x.id === id && !x.removed && x.workspaceId === storage.workspaceId,
      );
      const account =
        seat && auth?.members.find((a) => a.id === seat.accountId);
      if (!account) continue;
      try {
        const info = await api("users.lookupByEmail", { email: account.email });
        if (
          info.user?.id &&
          !info.user.deleted &&
          (!info.user.team_id || info.user.team_id === config.team)
        )
          m.body = m.body.replace(
            mentionPattern(account.name),
            "<@" + info.user.id + ">",
          );
      } catch (e) {
        if (!e.message.includes("users_not_found")) throw e;
      }
    }
  }
  const parent = m.parent && state.messages.find((x) => x.id === m.parent);
  const threadTs =
    parent?.slack?.ts ||
    (parent?.source?.kind === "Slack" ? parent.id.split("-").at(-1) : null);
  if (job.op === "post") {
    if (m.deleted || m.slack?.ts) return;
    if (parent && !threadTs)
      throw new Problem(
        "Waiting for Slack to deliver the parent message.",
        503,
      );
    if (m.files?.length)
      return shareFiles(ctx, storage, job, config, link, m, threadTs, api);
    const sent = await api("chat.postMessage", {
      channel: link.remote,
      text: slackText(
        config,
        m,
        ctx.origin + "/app?workspace=" + storage.workspaceId,
      ),
      client_msg_id: m.id,
      metadata: {
        event_type: "relaydeck_message",
        event_payload: { message_id: m.id },
      },
      unfurl_links: false,
      unfurl_media: false,
      ...(threadTs
        ? { thread_ts: threadTs, reply_broadcast: !!m.broadcast }
        : {}),
    });
    check(sent.ts, "Slack did not return a message timestamp.", 503);
    return transact(storage, null, (s) => {
      byId(s.messages, m.id, "Message").slack = {
        connection: config.id,
        remote: link.remote,
        ts: sent.ts,
      };
      return {};
    });
  }
  const ts =
    m.slack?.ts || (m.source?.kind === "Slack" ? m.id.split("-").at(-1) : null);
  if (!ts) {
    if (m.deleted) return;
    throw new Problem("Waiting for the original Slack message.", 503);
  }
  const method = {
    edit: "chat.update",
    delete: "chat.delete",
    react: "reactions.add",
    unreact: "reactions.remove",
    pin: "pins.add",
    unpin: "pins.remove",
  }[job.op];
  check(method, "Unknown Slack operation.");
  await api(method, {
    channel: link.remote,
    ...(job.op === "edit" || job.op === "delete" ? { ts } : { timestamp: ts }),
    ...(job.op === "edit"
      ? {
          text: slackText(
            config,
            m,
            ctx.origin + "/app?workspace=" + storage.workspaceId,
          ),
        }
      : {}),
    ...(job.emoji ? { name: job.emoji } : {}),
  });
}
