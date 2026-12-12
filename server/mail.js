import { createHash } from "node:crypto";
import PostalMime from "postal-mime";
import { compile } from "html-to-text";
import { emailAddress } from "./auth-store.js";
import { check, field, Problem } from "./domain.js";
import { validTenant } from "./tenants.js";

const textFromHtml = compile({
  wordwrap: false,
  limits: { maxDepth: 40, maxChildNodes: 5000 },
  selectors: [{ selector: "img", format: "skip" }],
});
const hash = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const unsafeHeader = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
function addressOf(value) {
  check(typeof value === "string" && !unsafeHeader.test(value), "Enter a single email address.");
  const address = emailAddress(value);
  const [local, domain] = address.split("@");
  check(local.length <= 64 && !local.startsWith(".") && !local.endsWith(".") &&
    !local.includes("..") && !/[()[\]]/.test(local) &&
    domain.split(".").every(s => s.length <= 63 && !s.startsWith("-") && !s.endsWith("-")),
    "Enter a single email address.");
  return address;
}

// This trusted deployment mapping is the only way to select a mailbox.
// Signing up for a workspace must not grant sending rights on the host domain.
export function mailRoutes(env) {
  const routes = new Map();
  try {
    const mapping = JSON.parse(env.MAILBOXES || "{}");
    for (const [id, value] of Object.entries(mapping)) {
      const address = addressOf(value);
      if (!validTenant(id) || id.startsWith("demo-") || routes.has(address))
        throw Error();
      routes.set(address, id);
    }
  } catch {
    throw new Problem("Check the installation’s email address mapping.", 503);
  }
  return routes;
}

export function mailboxFor(env, workspaceId) {
  if (!env.EMAIL || !env.MAIL_SENDER || workspaceId.startsWith("demo-")) return null;
  const address = env.localMailbox?.(workspaceId) ||
    [...mailRoutes(env)].find(([, id]) => id === workspaceId)?.[0];
  if (!address) return null;
  const room = (env.MEMORY || env.LIVE)?.getByName(workspaceId);
  check(room?.mail, "Email storage is unavailable.", 503);
  return {
    address,
    sender: addressOf(env.MAIL_SENDER),
    mail: request => room.mail({ ...request, address }),
    sendMail: message => env.EMAIL.send(message),
  };
}

export function activeMailbox(state, mailbox) {
  return mailbox && state.integrations?.find(c => c.kind === "email" && c.address === mailbox.address);
}

export async function receiveMessage({ address, mail }, message) {
  check(message.rawSize <= 2 * 1024 * 1024, "Message exceeds the 2 MiB limit.", 413);
  let parsed, body;
  try {
    parsed = await PostalMime.parse(message.raw, {
      maxNestingDepth: 24, maxHeadersSize: 128 * 1024,
      maxPartCount: 128, forceRfc822Attachments: true,
    });
    body = parsed.text?.trim() || textFromHtml(parsed.html || "").trim();
  } catch {
    throw new Problem("Cannot decode this email.");
  }
  const correspondent = addressOf(parsed.from?.address || message.from);
  const replyTo = addressOf(parsed.replyTo?.[0]?.address || correspondent);
  const subject = (parsed.subject || "").replace(new RegExp(unsafeHeader, "g"), " ").trim().slice(0, 240) || "(No subject)";
  const messageId = /^<[^<>\s@]+@[^<>\s@]+>$/.test(parsed.messageId) &&
    parsed.messageId.length <= 512 && !unsafeHeader.test(parsed.messageId) ? parsed.messageId : null;
  const id = hash("in", address, correspondent, messageId || [message.from, parsed.date, subject, body]);
  if (body.length > 32000) body = body.slice(0, 32000) + "\n\n[Message truncated]";
  if (parsed.attachments.length) body += "\n\n[Attachments omitted]";
  return mail({ op: "receive", message: {
    id, at: Date.now(), correspondent, replyTo, subject, messageId,
    body: body.trim() || "(No message text)",
  }});
}

export async function sendMessage({ mail, sendMail, address, sender }, user, payload) {
  const { requestId, parent } = payload;
  check(typeof requestId === "string" && /^[\w-]{8,90}$/.test(requestId), "A request identifier is required.");
  const to = addressOf(payload.to);
  check(typeof payload.subject === "string" && !unsafeHeader.test(payload.subject), "Enter a single-line subject.");
  const subject = field(payload.subject, "a subject", 250);
  const body = field(payload.body, "a message", 32000);
  let headers;
  if (parent != null) {
    const original = await mail({ op: "get", id: field(parent, "a message identifier", 64) });
    check(original?.folder === "inbox" && original.replyTo === to, "Check the original message and reply address.", 409);
    if (original.messageId)
      headers = { "In-Reply-To": original.messageId, References: original.messageId };
  }
  // Only the request that committed the reservation calls the external provider.
  // A client retry can inspect an uncertain result, never re-submit it.
  const id = hash("out", address, user.id, requestId);
  const claim = await mail({ op: "reserve", message: {
    id, correspondent: to, at: Date.now(), subject, body, author: user.name, parent,
  }});
  check(!claim.limited, "Mailbox sending limit reached. Try again later.", 429);
  if (!claim.created) {
    const prior = claim.message;
    check(prior.correspondent === to && prior.subject === subject &&
      prior.body === body && prior.parent === (parent ?? null),
      "This send request was already used for another message.", 409);
    return prior;
  }
  let status, messageId;
  try {
    const result = await sendMail({
      from: { email: sender, name: "Bitbay" }, replyTo: address, to, subject, text: body,
      ...(headers ? { headers } : {}),
    });
    status = "sent";
    messageId = result?.messageId;
  } catch (error) {
    status = /^E_(?:SENDER|EMAIL_SENDING|RECIPIENT|INVALID|MESSAGE|RATE_LIMIT|DAILY_LIMIT)/.test(error?.code)
      ? "failed" : "unknown";
  }
  return mail({ op: "finish", id, status, messageId });
}
