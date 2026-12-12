// Model retries against the actual SQLite store. A lost reply does not prove
// delivery failed, so the same request may never submit another copy.
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mailOperation } from "../server/mail-store.js";
import { sendMessage } from "../server/mail.js";

Date.now = () => 1800000000000;
const db = new DatabaseSync(":memory:");
const sql = (query, ...args) => db.prepare(query).all(...args);
const address = "team@example.test";
const mail = request => mailOperation(sql, { ...request, address });
const user = { id: "admin", name: "Admin" };
const sent = [], expected = [], received = new Set(), witnesses = new Set();
let mode, previous, receipt = 0;
const context = {
  mail, address, sender: "out@example.test",
  async sendMail(message) {
    sent.push(message.subject);
    if (mode === "lose") throw Error("Response lost after acceptance");
    return { messageId: "<" + sent.length + "@example.test>" };
  },
};

async function step(id) {
  mode = id;
  if (id === "receive" || id === "duplicate") {
    if (id === "receive") receipt++;
    const key = "in-" + receipt;
    if (received.has(key)) witnesses.add("duplicate_delivery");
    received.add(key);
    await mail({ op: "receive", message: {
      id: key, at: Date.now(), correspondent: "customer@example.test",
      subject: key, body: "Inbound", messageId: "<" + key + "@example.test>",
    }});
    return;
  }
  if (id === "retry") witnesses.add("retry");
  else {
    const subject = "message-" + expected.length;
    previous = { requestId: "request-" + subject, to: "customer@example.test", subject, body: "Hello" };
    expected.push({ subject, status: id === "lose" ? "unknown" : "sent" });
    witnesses.add(id === "lose" ? "lost_response" : "accepted");
  }
  const send = () => sendMessage(context, user, previous);
  if (id === "race") {
    await Promise.all([send(), send()]);
    witnesses.add("concurrent_retry");
  } else await send();
}
for await (const line of createInterface({ input: process.stdin })) {
  const r = JSON.parse(line);
  if (r.op === "step") await step(r.action.id);
  const list = folder => mail({ op: "list", folder }).messages.reverse();
  const inbox = list("inbox").map(m => m.subject);
  const actual = list("sent").map(({ subject, status }) => ({ subject, status }));
  const observation = { sent, expected, inbox, actual, receipt };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const enabled = ["receive", "send", ...(previous ? ["retry"] : []),
    ...(receipt ? ["duplicate"] : [])].map(id => ({ kind: "workload", id }));
  enabled.push({ kind: "fault", id: "lose" }, { kind: "schedule", id: "race" });
  console.log(JSON.stringify({
    protocol: 1, request_id: r.request_id, terminal: false, enabled, observation,
    state: createHash("sha256").update(JSON.stringify(observation)).digest("hex"),
    witnesses: [...witnesses].sort(),
    checks: [
      { id: "mail.once", ok: same(sent, expected.map(m => m.subject)), signature: "submission_count" },
      { id: "mail.status", ok: same(actual, expected), signature: "incorrect_outcome" },
      { id: "mail.inbox", ok: same(inbox, [...received]), signature: "duplicate_or_lost_email" },
    ],
  }));
}
