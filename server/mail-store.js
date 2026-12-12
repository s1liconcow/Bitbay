// One transaction per call in the workspace's SQLite database. Mail never
// enters the agent memory index, chat history or shared state response.
export function mailOperation(sql, request) {
  const { op, address, message, id } = request;
  sql(`CREATE TABLE IF NOT EXISTS workspace_mail (
    seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, address TEXT NOT NULL,
    folder TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL,
    correspondent TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
    author TEXT, replyTo TEXT, messageId TEXT, parent TEXT, unread INTEGER NOT NULL
  )`);
  sql("CREATE INDEX IF NOT EXISTS mail_folder ON workspace_mail(address, folder, seq)");
  sql("CREATE INDEX IF NOT EXISTS mail_unread ON workspace_mail(address) WHERE unread = 1");
  sql("CREATE INDEX IF NOT EXISTS mail_sent ON workspace_mail(address, at) WHERE folder = 'sent'");
  const find = key => sql("SELECT * FROM workspace_mail WHERE address = ? AND id = ?", address, key)[0];
  if (op === "list") {
    const messages = sql(`SELECT seq, id, at, status, correspondent, subject, unread,
        substr(body, 1, 100) AS preview FROM workspace_mail
      WHERE address = ? AND folder = ? AND seq < ? ORDER BY seq DESC LIMIT 31`,
      address, request.folder, request.before || Number.MAX_SAFE_INTEGER);
    const more = messages.length > 30;
    if (more) messages.pop();
    const [{ unread }] = sql("SELECT count(*) AS unread FROM workspace_mail WHERE address = ? AND unread = 1", address);
    return { messages, unread, next: more ? messages.at(-1).seq : null };
  }
  if (op === "open" || op === "get") {
    if (op === "open")
      sql("UPDATE workspace_mail SET unread = 0 WHERE address = ? AND id = ? AND unread = 1", address, id);
    return find(id) || null;
  }
  if (op === "finish") {
    sql(`UPDATE workspace_mail SET status = ?, messageId = ?
      WHERE address = ? AND id = ? AND status = 'pending'`,
      request.status, request.messageId || null, address, id);
    return find(id);
  }
  if (op !== "reserve" && op !== "receive") throw Error("Unknown mailbox operation");
  const previous = find(message.id);
  if (previous) return { created: false, message: previous };
  const incoming = op === "receive";
  if (!incoming) {
    const [{ recent, daily }] = sql(`SELECT count(*) AS daily, sum(at > ?) AS recent
      FROM workspace_mail WHERE address = ? AND folder = 'sent' AND at > ?`,
      message.at - 60000, address, message.at - 86400000);
    if (recent >= 10 || daily >= 100) return { limited: true };
  }
  sql(`INSERT INTO workspace_mail
    (id, address, folder, at, status, correspondent, subject, body, author, replyTo, messageId, parent, unread)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    message.id, address, incoming ? "inbox" : "sent", message.at,
    incoming ? "received" : "pending", message.correspondent, message.subject,
    message.body, message.author || null, message.replyTo || null,
    message.messageId || null, message.parent || null, incoming ? 1 : 0);
  return { created: true };
}
