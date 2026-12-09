import { templateRoster } from "../public/templates.js";
import { routeAddress, memberMentions, queueApproval } from "./address.js";
import { byId, check, field } from "./domain.js";
import { event } from "./state.js";
import { hasRole } from "../public/permissions.js";
import { createHash } from "node:crypto";
export const chiefId = (channel) => "chief:" + channel;
export const dmVisible = (c, user) =>
  c.kind !== "dm" || (!!user && c.participants?.includes(user.id));
export function getChannel(s, id, user) {
  const c = byId(s.channels, id, "Channel");
  check(dmVisible(c, user), "Channel not found.", 404);
  return c;
}
export function chatPrefs(s, user) {
  s.chatPrefs ||= {};
  return (s.chatPrefs[user.id] ||= { saved: [], read: {}, stars: [] });
}
export function queueWork(s, kind, key, details) {
  s.work ||= [];
  if (s.work.some((w) => w.key === key)) return;
  const cap = Date.now() - 86400000;
  s.work = s.work.filter(
    (w) =>
      w.kind === "chief" ||
      !["done", "failed"].includes(w.status) ||
      w.at > cap,
  );
  check(
    s.work.filter((w) => ["queued", "working"].includes(w.status)).length <
      1700,
    "Workspace work queue is full. Retry shortly.",
    503,
  );
  s.work.push({ key, kind, at: Date.now(), status: "queued", ...details });
}
export function mirror(s, m, op, extra = {}) {
  const target = s.integrations?.find(
    (x) =>
      x.kind === "slack" &&
      (x.channel === m.channel ||
        x.links?.some((l) => l.channel === m.channel)) &&
      x.bot,
  );
  if (!target) return;
  queueWork(s, "slack", crypto.randomUUID(), {
    connection: target.id,
    channel: m.channel,
    message: m.id,
    op,
    ...extra,
  });
}
export function askChief(s, c, m, principal, force = false) {
  if (c.kind === "dm" || m.bot || m.deleted) return;
  const parent = m.parent && s.messages.find((x) => x.id === m.parent);
  const addressed =
    force ||
    /(?:^|\s)@(?:chief(?:[ -]of[ -]staff)?|cos)\b/i.test(m.body) ||
    /^\/(chief|issue|dispatch|brief|delegate)\b/i.test(m.body) ||
    (parent && (parent.chiefThread || parent.chief));
  if (!addressed) return;
  const recent = (s.work || []).filter(
    (j) => j.kind === "chief" && j.at > Date.now() - 60000,
  );
  check(
    recent.length < 30,
    "The workspace chief is busy. Try again in a minute.",
    429,
  );
  (parent || m).chiefThread = true;
  queueWork(s, "chief", "chief-" + m.id, {
    channel: c.id,
    message: m.id,
    thread: m.parent || m.id,
    principal,
    template: structuredClone(
      templateRoster(s).find((t) => t.kind === "chief"),
    ),
    status: "queued",
  });
}
export function recordMessage(s, user, b, id, now = Date.now()) {
  const c = getChannel(s, b.channel, user);
  const files = b.files || [];
  check(Array.isArray(files) && files.length <= 5, "Attach up to five files.");
  const attachmentList = files.map((fid) => {
    const f = byId(s.uploads || [], fid, "File");
    check(
      f.channel === c.id && f.owner === user.id,
      "File belongs to another conversation.",
      403,
    );
    return { id: f.id, name: f.name, size: f.size };
  });
  const body =
    attachmentList.length && !String(b.body || "").trim()
      ? ""
      : field(b.body, "a message", 12000);
  if (b.parent) {
    const parent = byId(s.messages, b.parent, "Thread");
    check(
      !parent.parent && parent.channel === c.id,
      "Choose a thread in this channel.",
    );
  }
  check(s.messages.length < 5000, "Workspace message limit reached.", 409);
  const m = {
    id,
    channel: c.id,
    author: user.name,
    authorId: user.id,
    body,
    at: now,
    parent: b.parent || null,
    ...(attachmentList.length ? { files: attachmentList } : {}),
    ...(b.broadcast && b.parent ? { broadcast: true } : {}),
    ...(user.agent ? { agent: user.agent, bot: true, card: user.card } : {}),
    ...(b.mentioned?.length ? { mentions: b.mentioned } : {}),
    ...(user.chief
      ? {
          chief: true,
          bot: true,
          actions: user.actions || [],
          jobKey: user.jobKey,
          privateFor: user.privateFor,
        }
      : {}),
  };
  s.messages.unshift(m);
  if (c.kind !== "dm")
    event(
      s,
      "chat",
      user.name,
      b.parent ? "replied in #" + c.name : "posted in #" + c.name,
      body.slice(0, 160),
      "#" + c.name,
      id,
    );
  mirror(s, m, "post");
  if (!user.chief && !user.agent) {
    const who = {
      id: user.id,
      name: user.name,
      role: user.role,
      demo: !!user.demo,
    };
    const routed = b.routingBody != null ? { ...m, body: b.routingBody } : m;
    if (
      !routeAddress(s, c, routed, who) &&
      (!m.mentions?.length ||
        b.askChief ||
        /@(?:chief|cos)\b/i.test(routed.body))
    )
      askChief(s, c, m, who, b.askChief === true);
  }
  return { id };
}
export function chatAction(s, user, b, id, people = []) {
  if (b.type === "dm.open") {
    const person = byId(people, b.person, "Workspace member");
    const participants = [...new Set([user.id, person.id])].sort(),
      key =
        "dm-" +
        createHash("sha256")
          .update(JSON.stringify(participants))
          .digest("hex")
          .slice(0, 28);
    if (!s.channels.some((c) => c.id === key))
      s.channels.push({
        id: key,
        kind: "dm",
        participants,
        name: person.name,
        topic: "Direct message",
      });
    return { id: key };
  }
  if (b.type === "message.post")
    return recordMessage(
      s,
      user,
      { ...b, ...memberMentions(b.body, people, b.mentions) },
      id,
    );
  if (b.type.startsWith("channel.")) {
    const c = getChannel(s, b.channel, user);
    if (b.type === "channel.read") {
      const prefs = chatPrefs(s, user);
      prefs.read[c.id] = Math.max(
        prefs.read[c.id] || 0,
        Math.min(Number(b.at) || 0, Date.now()),
      );
      return {};
    }
    if (b.type === "channel.star") {
      const prefs = chatPrefs(s, user);
      prefs.stars = prefs.stars.filter((x) => x !== c.id);
      if (b.on) prefs.stars.push(c.id);
      return {};
    }
    if (b.type === "channel.topic") {
      c.topic = String(b.topic || "")
        .trim()
        .slice(0, 250);
      return {};
    }
  }
  const m = byId(s.messages, b.id, "Message");
  getChannel(s, m.channel, user);
  if (b.type === "message.save") {
    const p = chatPrefs(s, user);
    p.saved = p.saved.filter((x) => x !== m.id);
    if (b.on) p.saved.push(m.id);
    return {};
  }
  check(!m.deleted, "This message has been deleted.", 409);
  if (b.type === "message.react") {
    const em = field(b.emoji, "an emoji", 65);
    check(/^[a-z0-9_+-]+$/.test(em), "Invalid emoji.");
    m.reactions ||= {};
    check(!Object.hasOwn(Object.prototype, em), "Invalid emoji.");
    const group = m.reactions[em] || [];
    const was = group.some((x) => x.id === user.id);
    if (was === !!b.on) return {};
    if (b.on && em === "lgtm")
      queueApproval(
        s,
        m,
        { id: user.id, name: user.name, role: user.role, demo: !!user.demo },
        "lgtm-" + m.id + "-" + user.id,
      );
    m.reactions[em] = group.filter((x) => x.id !== user.id);
    if (b.on) m.reactions[em].push({ id: user.id, name: user.name });
    if (!m.reactions[em].length) delete m.reactions[em];
    const hasLocal = (xs) => xs.some((x) => !x.id.startsWith("slack:"));
    if (hasLocal(group) !== hasLocal(m.reactions[em] || []))
      mirror(s, m, b.on ? "react" : "unreact", { emoji: em });
    return {};
  }
  if (b.type === "message.pin") {
    m.pinned = !!b.on;
    mirror(s, m, b.on ? "pin" : "unpin");
    return {};
  }
  check(
    m.authorId === user.id ||
      (b.type === "message.delete" && hasRole(user, "admin") && !m.source),
    "Only the author can change this message.",
    403,
  );
  if (b.type === "message.edit") {
    m.body = field(b.body, "a message", 12000);
    m.mentions = memberMentions(
      m.body,
      people,
      b.mentions || m.mentions,
    ).mentioned;
    m.edited = Date.now();
    mirror(s, m, "edit");
    return {};
  }
  if (b.type === "message.delete") {
    m.body = "";
    m.files = [];
    m.deleted = true;
    delete m.reactions;
    m.pinned = false;
    mirror(s, m, "delete");
    return {};
  }
  check(false, "Unknown chat action.", 404);
}
export function channelName(c, user, people) {
  if (c.kind !== "dm") return c.name;
  return (
    people.find(
      (p) =>
        p.id === (c.participants.find((id) => id !== user?.id) || user?.id),
    )?.name || "Direct message"
  );
}
