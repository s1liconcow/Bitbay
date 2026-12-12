// The workspace selects the database. Only the authenticated Worker constructs
// these operations. Keep all SQL, including the FTS update, in one transaction.
export function initializeMemory(sql) {
  sql(`CREATE TABLE IF NOT EXISTS memory (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    at INTEGER NOT NULL, kind TEXT NOT NULL, author TEXT NOT NULL,
    role TEXT, run TEXT, repo TEXT, issue TEXT, text TEXT NOT NULL
  )`);
  sql("CREATE INDEX IF NOT EXISTS memory_run ON memory(run, seq)");
  sql("CREATE INDEX IF NOT EXISTS memory_issue ON memory(issue, seq)");
  sql("CREATE INDEX IF NOT EXISTS memory_repo ON memory(repo, seq)");
  sql(`CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
    text, author, role, run, repo, issue, content='memory', content_rowid='seq'
  )`);
  sql(`CREATE TABLE IF NOT EXISTS memory_progress (
    source TEXT PRIMARY KEY, position INTEGER NOT NULL, sealed INTEGER DEFAULT 0, checked INTEGER DEFAULT 0
  )`);
}

function insert(sql, e) {
  const [row] = sql(`INSERT INTO memory (id, at, kind, author, role, run, repo, issue, text)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING RETURNING seq`,
    e.id, e.at, e.kind, e.author, e.role, e.run, e.repo, e.issue, e.text);
  if (row) sql(`INSERT INTO memory_fts (rowid, text, author, role, run, repo, issue)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, row.seq, e.text, e.author, e.role, e.run, e.repo, e.issue);
}

export function memoryOperation(sql, request) {
  const { op, limit, filters = {} } = request;
  if (op === "progress") {
    return sql("SELECT source, position, sealed, checked FROM memory_progress");
  }
  if (op === "index") {
    for (const entry of request.entries) insert(sql, entry);
    const { source, position, from, sealed } = request;
    // Deltas may arrive out of order after concurrent R2 commits. Never
    // advance past a gap. A complete replay can advance without a predecessor.
    if (source && (from == null ||
        (sql("SELECT position FROM memory_progress WHERE source = ?", source)[0]?.position ?? -1) === from)) {
      sql(`INSERT INTO memory_progress (source, position, sealed, checked) VALUES (?, ?, ?, ?)
        ON CONFLICT(source) DO UPDATE SET position = excluded.position,
          checked = excluded.checked, sealed = max(sealed, excluded.sealed) WHERE position <= excluded.position`,
        source, position, sealed ? 1 : 0, request.checked || 0);
    }
    return {};
  }
  if (op === "contribute") {
    const { entry } = request;
    insert(sql, entry);
    const [saved] = sql("SELECT * FROM memory WHERE id = ?", entry.id);
    if (["text", "repo", "issue", "run"].some(k => saved[k] !== entry[k]))
      return { conflict: true };
    return saved;
  }
  if (op === "recall") {
    const { issue, repo, run } = request;
    return sql(`SELECT id, kind, author, run, issue, repo, at, substr(text, 1, 600) AS text
      FROM memory WHERE kind IN ('note','summary','finding') AND run IS NOT ?
      AND (issue = ? OR (issue IS NULL AND (repo = ? OR repo IS NULL)))
      ORDER BY (issue IS NOT NULL) DESC, (kind = 'note') DESC, at DESC, seq DESC LIMIT 5`,
      run || "", issue, repo);
  }

  const where = [], args = [];
  for (const field of ["id", "kind", "run", "repo", "issue"]) {
    if (filters[field]) {
      where.push("m." + field + " = ?");
      args.push(filters[field]);
    }
  }
  if (op === "query") {
    where.push("memory_fts MATCH ?");
    const entries = sql(`SELECT m.seq, m.id, m.at, m.kind, m.author, m.role, m.run, m.repo, m.issue,
        snippet(memory_fts, 0, '', '', '…', 36) AS text
      FROM memory_fts JOIN memory m ON m.seq = memory_fts.rowid
      WHERE ${where.join(" AND ")} ORDER BY rank, m.at DESC, m.seq DESC LIMIT ?`,
      ...args, request.match, limit);
    return { entries };
  }
  if (op === "checkout") {
    const through = request.through ?? sql("SELECT coalesce(max(seq), 0) AS n FROM memory")[0].n;
    where.push("m.seq > ? AND m.seq <= ?");
    const entries = sql(`SELECT m.* FROM memory m WHERE ${where.join(" AND ")}
      ORDER BY m.seq LIMIT ?`, ...args, request.after ?? 0, through, limit + 1);
    const more = entries.length > limit;
    if (more) entries.pop();
    return { entries, through, next: more ? entries.at(-1).seq : null };
  }
  throw Error("Unknown memory operation");
}
