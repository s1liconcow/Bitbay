import { key, seal, unseal } from "./secrets.js";
import { oauthGrant, openCredentials } from "./oauth.js";
import { templateRoster } from "../public/templates.js";
import { agentDirectory } from "../public/team.js";
import { ingestSlack, slackCall } from "./slack.js";
import { queueWork } from "./chat.js";
import { Buffer } from "node:buffer";
import {
  createHmac,
  createHash,
  timingSafeEqual,
} from "node:crypto";
import { byId, choice, field, check } from "./domain.js";
import { hasRole } from "../public/permissions.js";
import { readState, transact, event } from "./state.js";
import { jsonResponse } from "./http.js";
import { boundedBytes } from "./git.js";
import { configureGitHub } from "./github.js";
import { verifyCloudflare } from "./cloudflare.js";

export async function configureIntegration(ctx, storage, user, b) {
  check(
    !storage.demo && hasRole(user, "admin"),
    "Workspace admin access is required.",
    403,
  );
  check(
    typeof b.requestId === "string" && /^[\w-]{8,90}$/.test(b.requestId),
    "A request identifier is required.",
  );
  const id = b.integrationId || crypto.randomUUID(),
    receipt = user.id + ":" + b.requestId;
  check(
    typeof id === "string" &&
      /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id),
    "Invalid integration identifier.",
  );
  if (b.type === "integration.disconnect")
    return transact(storage, receipt, (s) => {
      const item = byId(s.integrations || [], b.id, "Integration");
      if (item.kind === "cloudflare") {
        for (const repo of s.repos) if (repo.cloudflare?.connection === item.id) delete repo.cloudflare;
      }
      s.integrations = s.integrations.filter((x) => x.id !== b.id);
      return {};
    });
  if (b.type === "integration.connect" && b.kind === "email") {
    const address = ctx.mailbox?.address;
    check(address, "No email address is assigned to this workspace.", 409);
    return transact(storage, receipt, s => {
      s.integrations ||= [];
      check(!s.integrations.some(c => c.kind === "email" || c.id === id),
        "This integration is already connected.", 409);
      check(s.integrations.length < 20, "Workspace integration limit reached.");
      s.integrations.push({ id, kind: "email", name: "Email", address, created: Date.now() });
      return { id, address };
    });
  }
  if (
    (b.type === "integration.connect" && b.kind === "github") ||
    ["integration.githubPush", "integration.githubPull", "integration.githubToken"].includes(b.type)
  ) {
    const tokenKey = (item) => key(ctx, storage.workspaceId, "github/" + item);
    return configureGitHub(ctx, storage, user, b, receipt, id, {
      authorize: () => oauthGrant(ctx, storage, user, "github", b.flow),
      refresh: connection => openCredentials(ctx, storage, connection, tokenKey(connection.id)),
      seal: (item, token) => seal(token, tokenKey(item)),
      open: (item, secret) => unseal(secret, tokenKey(item)).toString(),
    });
  }
  if (b.type === "integration.slackHistory")
    return transact(storage, receipt, (s) => {
      const c = byId(s.integrations || [], b.id, "Integration");
      check(c.kind === "slack" && c.bot, "Connect a Slack bot first.");
      check(
        !b.channel ||
          b.channel === c.channel ||
          c.links?.some((l) => l.channel === b.channel),
        "Choose a mapped channel.",
      );
      if (c.cursors)
        delete c.cursors[
          (c.links || []).find((l) => l.channel === b.channel)?.remote ||
            c.remoteChannel
        ];
      queueWork(s, "slack", crypto.randomUUID(), {
        connection: c.id,
        channel: b.channel || c.channel,
        op: "history",
      });
      return {};
    });
  const configureBot = async (itemId, team) => {
    if (!b.botToken) return {};
    const token = field(b.botToken, "a Slack bot token", 500);
    check(token.startsWith("xoxb-"), "Enter a Slack bot token.");
    const bot = await slackCall(ctx, token, "auth.test");
    check(
      bot.team_id === team,
      "The bot belongs to a different Slack workspace.",
    );
    let historyAuth;
    if (b.historyToken) {
      const read = field(b.historyToken, "a Slack history user token", 500);
      check(
        read.startsWith("xoxp-"),
        "Enter a Slack user token for thread history.",
      );
      const info = await slackCall(ctx, read, "auth.test");
      check(
        info.team_id === team,
        "The history token belongs to another Slack workspace.",
      );
      historyAuth = seal(
        read,
        key(ctx, storage.workspaceId, itemId + "/history"),
      );
    }
    return {
      ...(historyAuth ? { historyAuth } : {}),
      bot: seal(token, key(ctx, storage.workspaceId, itemId + "/bot")),
      botUser: bot.user_id,
      botId: bot.bot_id,
      autoJoin: b.autoJoin === true || b.autoJoin === "on",
    };
  };
  if (b.type === "integration.slackAgents")
    return transact(storage, receipt, (s) => {
      const c = byId(s.integrations || [], b.id, "Slack integration");
      check(c.kind === "slack", "Choose a Slack integration.");
      const allowed = agentDirectory(s.providers, templateRoster(s));
      const ids = {},
        handles = {};
      for (const a of allowed) {
        const value = String(b.agentIds?.[a.id] || "").trim();
        if (!value || a.id === "chief") continue;
        check(
          /^[UWS][A-Z0-9]{2,30}$/.test(value) &&
            value !== c.botUser &&
            !Object.values(ids).includes(value),
          "Each agent needs a different Slack bot user ID or user group ID.",
        );
        ids[a.id] = value;
        handles[a.id] = a.handle;
      }
      c.agentIds = ids;
      c.agentHandles = handles;
      return { id: c.id };
    });
  if (b.type === "integration.slackBot") {
    const { state } = await readState(storage);
    const c = byId(state.integrations || [], b.id, "Integration");
    check(c.kind === "slack" && b.botToken, "A Slack bot token is required.");
    const fields = await configureBot(c.id, c.team);
    return transact(storage, receipt, (s) => {
      Object.assign(byId(s.integrations, c.id, "Integration"), fields);
      if (fields.autoJoin)
        queueWork(s, "slack", crypto.randomUUID(), {
          connection: c.id,
          channel: c.channel,
          op: "discover",
        });
      return {};
    });
  }
  const reconnect = b.type === "integration.cloudflareReconnect";
  check(reconnect || b.type === "integration.connect", "Unknown integration action.");
  if (reconnect || b.kind === "cloudflare") {
    const { state } = await readState(storage);
    const prior = state.receipts.find(r => r.id === receipt);
    if (prior) return { state, result: prior.result };
    const grant = reconnect || b.flow ? await oauthGrant(ctx, storage, user, "cloudflare", b.flow) : null;
    if (grant) check(grant.accounts.some(a => a.id === b.accountId), "Select an authorized Cloudflare account.");
    const credentials = grant ? { ...grant.credentials, accountId: b.accountId } : {
      accountId: field(b.accountId, "a Cloudflare account ID", 32).toLowerCase(),
      token: field(b.secret, "a Cloudflare API token", 500),
    };
    const connectionId = reconnect ? b.id : crypto.randomUUID();
    const access = grant ? { oauth: true, appAccess: credentials.appAccess } : {};
    const secret = seal(JSON.stringify(credentials), key(ctx, storage.workspaceId, connectionId));
    const subdomain = await verifyCloudflare(ctx, credentials);
    return transact(storage, receipt, (s) => {
      grant?.consume(s);
      s.integrations ||= [];
      if (reconnect) {
        const existing = byId(s.integrations, connectionId, "Cloudflare connection");
        check(existing.kind === "cloudflare" && existing.subdomain === subdomain,
          "Choose the original Cloudflare account to keep your release targets.", 409);
        Object.assign(existing, { secret, ...access });
        return { id: existing.id };
      }
      check(
        !s.integrations.some((c) => c.kind === "cloudflare"),
        "Disconnect the existing Cloudflare account first.",
        409,
      );
      check(s.integrations.length < 20, "Workspace integration limit reached.");
      s.integrations.push({
        id: connectionId,
        kind: "cloudflare",
        name: "Cloudflare MCP",
        created: Date.now(),
        subdomain,
        ...access,
        secret,
      });
      return { id: connectionId };
    });
  }
  const kind = choice(b.kind, ["slack", "linear"], "integration"),
    secret = field(b.secret, "a signing secret", 200);
  check(secret.length >= 16, "Enter the full signing secret.");
  if (kind === "slack")
    check(
      /^[A-Z0-9]{3,30}$/.test(b.team || "") &&
        /^[A-Z0-9]{3,30}$/.test(b.remoteChannel || ""),
      "Enter a Slack workspace ID and channel ID.",
    );
  const sealed = seal(secret, key(ctx, storage.workspaceId, id));
  const botFields = kind === "slack" ? await configureBot(id, b.team) : {};
  return transact(storage, receipt, (s) => {
    s.integrations ||= [];
    check(
      !s.integrations.some((x) => x.id === id),
      "Integration already exists.",
      409,
    );
    check(s.integrations.length < 20, "Workspace integration limit reached.");
    if (kind === "slack") {
      const c = byId(s.channels, b.channel, "Channel");
      check(c.kind !== "dm", "Choose a workspace channel.");
      check(
        !s.integrations.some(
          (x) =>
            x.kind === "slack" &&
            (x.channel === c.id ||
              (x.team === b.team && x.remoteChannel === b.remoteChannel) ||
              x.links?.some(
                (l) =>
                  l.channel === c.id ||
                  (x.team === b.team && l.remote === b.remoteChannel),
              )),
        ),
        "This Slack or Bitbay channel already has a mapping.",
        409,
      );
    }
    const item = {
      id,
      kind,
      secret: sealed,
      ...botFields,
      name: kind === "slack" ? "Slack" : "Linear",
      created: Date.now(),
      lastEvent: 0,
      ...(kind === "slack"
        ? { team: b.team, remoteChannel: b.remoteChannel, channel: b.channel }
        : {}),
    };
    s.integrations.push(item);
    if (item.autoJoin)
      queueWork(s, "slack", crypto.randomUUID(), {
        connection: item.id,
        channel: item.channel,
        op: "discover",
      });
    return { id };
  });
}
function signature(actual, expected) {
  const a = Buffer.from(actual || ""),
    b = Buffer.from(expected);
  check(
    a.length === b.length && timingSafeEqual(a, b),
    "Invalid webhook signature.",
    401,
  );
}
function linearEvent(s, payload) {
  if (
    payload.type !== "Issue" ||
    !["create", "update", "remove"].includes(payload.action)
  )
    return false;
  const d = payload.data;
  if (!d || typeof d.id !== "string" || d.id.length > 80) return false;
  const sourceId = String(payload.organizationId || "") + "/" + d.id;
  const existing = s.issues.find(
      (i) => i.external?.kind === "Linear" && i.external.key === sourceId,
    ),
    version = Date.parse(d.updatedAt || "") || Number(payload.webhookTimestamp);
  if (existing?.external.version >= version && payload.action !== "remove")
    return false;
  if (!existing && payload.action === "remove") return false;
  const removed = payload.action === "remove",
    title = String(d.title || existing?.title || "Linear issue").slice(0, 160);
  const status = d.state?.type || "",
    review = /review/i.test(d.state?.name || "");
  const stage = removed
    ? "Done"
    : review
      ? "In review"
      : {
          completed: "Done",
          canceled: "Done",
          started: "In progress",
          backlog: "Backlog",
          unstarted: "Backlog",
        }[status] ||
        existing?.stage ||
        "Backlog";
  const url =
    typeof (payload.url || d.url) === "string" &&
    (payload.url || d.url).startsWith("https://linear.app/")
      ? payload.url || d.url
      : existing?.external.url || null;
  const external = {
    kind: "Linear",
    key: sourceId,
    identifier: String(
      d.identifier || existing?.external.identifier || "Linear",
    ).slice(0, 45),
    url,
    version,
    archived: removed,
  };
  const id = existing?.id || "ENG-" + String(++s.seq).padStart(3, "0");
  const entry = {
    id,
    title,
    description: String(d.description ?? existing?.description ?? "").slice(
      0,
      6000,
    ),
    stage: existing?.flow ? existing.stage : stage,
    priority:
      { 1: "Urgent", 2: "High", 3: "Medium", 4: "Low" }[d.priority] ||
      existing?.priority ||
      "Medium",
    assignee: d.assignee?.name?.slice(0, 70) || existing?.assignee || "",
    created: existing?.created || Date.parse(d.createdAt || "") || Date.now(),
    external,
  };
  if (existing) Object.assign(existing, entry);
  else {
    check(s.issues.length < 1500, "Workspace issue limit reached.", 409);
    s.issues.unshift(entry);
  }
  event(
    s,
    "issue",
    String(payload.actor?.name || "Linear").slice(0, 70),
    removed
      ? "archived a Linear issue"
      : existing
        ? "updated a Linear issue"
        : "opened a Linear issue",
    title,
    external.identifier,
    id,
  );
  return true;
}
export async function receiveIntegration(ctx, storage, id, kind) {
  const req = ctx.request;
  check(req.method === "POST", "Use POST.", 405);
  const { state } = await readState(storage);
  const config = byId(state.integrations || [], id, "Integration");
  check(config.kind === kind, "Integration not found.", 404);
  const raw = await boundedBytes(req, 300000),
    secret = unseal(config.secret, key(ctx, storage.workspaceId, id)),
    mac = createHmac("sha256", secret);
  if (kind === "slack") {
    const timestamp = req.headers.get("X-Slack-Request-Timestamp");
    check(
      /^\d+$/.test(timestamp || "") &&
        Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300,
      "Stale webhook delivery.",
      401,
    );
    signature(
      req.headers.get("X-Slack-Signature"),
      "v0=" +
        mac
          .update("v0:" + timestamp + ":")
          .update(raw)
          .digest("hex"),
    );
  } else
    signature(
      req.headers.get("Linear-Signature"),
      mac.update(raw).digest("hex"),
    );
  let body;
  try {
    body = JSON.parse(raw.toString());
  } catch {
    check(false, "Invalid webhook payload.");
  }
  check(body && typeof body === "object", "Invalid webhook payload.");
  if (kind === "slack" && body.type === "url_verification")
    return jsonResponse({ challenge: body.challenge });
  if (kind === "linear")
    check(
      Number.isFinite(body.webhookTimestamp) &&
        Math.abs(Date.now() - body.webhookTimestamp) <= 60000,
      "Stale webhook delivery.",
      401,
    );
  const receipt =
    "hook:" +
    id +
    ":" +
    createHash("sha256")
      .update(
        kind === "slack" && typeof body.event_id === "string"
          ? body.event_id
          : raw,
      )
      .digest("hex");
  await transact(storage, receipt, (s) => {
    let active = byId(s.integrations || [], id, "Integration");
    if (kind === "slack") {
      const remote =
        body.event?.channel ||
        body.event?.channel_id ||
        body.event?.item?.channel;
      const mapped = s.integrations.find(
        (v) =>
          v.kind === "slack" &&
          v.team === active.team &&
          (v.remoteChannel === remote ||
            v.links?.some((l) => l.remote === remote)),
      );
      if (mapped && mapped.id !== active.id) {
        const other = unseal(
          mapped.secret,
          key(ctx, storage.workspaceId, mapped.id),
        );
        check(
          secret.length === other.length && timingSafeEqual(secret, other),
          "Integration signing secret mismatch.",
          403,
        );
        active = mapped;
      }
    }
    const changed =
      kind === "slack" ? ingestSlack(s, active, body) : linearEvent(s, body);
    if (!changed) return undefined;
    active.lastEvent = Date.now();
    return {};
  });
  return jsonResponse({ received: true });
}

export function cloudflareCredentials(ctx, storage, connection) {
  check(
    !storage.demo && connection?.kind === "cloudflare",
    "Reconnect Cloudflare and set the repository release target.",
    409,
  );
  return openCredentials(ctx, storage, connection, key(ctx, storage.workspaceId, connection.id));
}

export function botToken(ctx, storage, connection) {
  check(connection.bot, "Connect a Slack bot to send messages.", 422);
  return unseal(
    connection.bot,
    key(ctx, storage.workspaceId, connection.id + "/bot"),
  ).toString();
}

export const sealPrivate = (ctx, storage, id, value) =>
  seal(value, key(ctx, storage.workspaceId, "chief/" + id));
export const openPrivate = (ctx, storage, id, value) =>
  unseal(value, key(ctx, storage.workspaceId, "chief/" + id)).toString();

export const historyToken = (ctx, storage, c) =>
  c.historyAuth
    ? unseal(
        c.historyAuth,
        key(ctx, storage.workspaceId, c.id + "/history"),
      ).toString()
    : null;
