import { h } from "preact";
import { useRef, useState } from "preact/hooks";
import { ago, Button, Empty, I, Pill } from "./ui.jsx";

const kinds = {
  note: "Note", log: "Log", trace: "Trace", summary: "Summary", finding: "Finding",
};
const pageSize = 20, limit = 100;

// Highlight literal words as text nodes, including when a trace contains markup.
const fold = (word) => word.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
function highlight(text, terms) {
  return text.split(/([\p{L}\p{N}\p{M}]+)/u).map((part, i) =>
    i % 2 && terms.has(fold(part)) ? <mark>{part}</mark> : part,
  );
}

function MemoryEntry({ entry, terms, api, open, run, issue }) {
  const [full, setFull] = useState(""),
    [expanded, setExpanded] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function toggle() {
    if (full) return setExpanded(!expanded);
    setBusy(true);
    setError("");
    try {
      const { entries } = await api("/api/memory/checkout", { id: entry.id, through: entry.seq });
      setFull(entries[0].text);
      setExpanded(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <article class="memory-entry">
      <div class="memory-meta">
        <Pill tone={entry.kind === "note" ? "mint" : "violet"}>{kinds[entry.kind]}</Pill>
        <strong>{highlight(entry.author, terms)}</strong>
        {(entry.repo || issue) && (
          <div class="memory-source">
            {entry.repo && <span><I n="git" size={13} /> {highlight(entry.repo, terms)}</span>}
            {issue && <button onClick={() => open("issue", issue.id)} title={issue.title}>
              <I n="issue" size={13} /> {highlight(issue.id, terms)}
            </button>}
          </div>
        )}
        <time title={new Date(entry.at).toLocaleString()}>{ago(entry.at)}</time>
      </div>
      <p>{highlight(expanded ? full : entry.text, terms)}</p>
      {error && <div role="alert" class="form-error">{error}</div>}
      <div class="memory-links">
        {(entry.text.startsWith("…") || entry.text.endsWith("…")) && <button onClick={toggle} aria-expanded={expanded} disabled={busy}>
          <I n={busy ? "load" : expanded ? "down" : "next"} size={14} />
          {expanded ? "Show excerpt" : "Read full entry"}
        </button>}
        {run && <button onClick={() => open("run", run.id)} title={run.id}>
          Open run <I n="up" size={14} />
        </button>}
      </div>
    </article>
  );
}

export function MemorySearch({ api, data, sessions, open, children }) {
  const [query, setQuery] = useState(""),
    [filters, setFilters] = useState({ kind: "", repo: "" }),
    [result, setResult] = useState(null),
    [visible, setVisible] = useState(pageSize),
    input = useRef(null), request = useRef(0);

  function edit(value) {
    request.current++;
    setQuery(value);
    setResult(null);
  }
  function clear() {
    edit("");
    setFilters({ kind: "", repo: "" });
    input.current.focus();
  }
  async function search(options = filters) {
    if (!query.trim()) return;
    const id = ++request.current;
    setVisible(pageSize);
    setResult({ busy: true });
    try {
      const response = await api("/api/memory/query", { query: query.trim(), ...options, limit });
      if (id === request.current) setResult(response);
    } catch (err) {
      if (id === request.current) setResult({ error: err.message });
    }
  }
  function filter(key, value) {
    const next = { ...filters, [key]: value };
    setFilters(next);
    if (result) search(next);
  }

  const entries = result?.entries || [];
  const terms = new Set((query.match(/[\p{L}\p{N}\p{M}]+/gu) || []).map(fold));
  return (
    <>
      <form class="toolbar memory-search" role="search" aria-label="Shared memory"
        onSubmit={(e) => { e.preventDefault(); search(); }}>
        <div class="input-search">
          <I n="search" />
          <input ref={input} type="search" placeholder="Search shared memory…"
            aria-label="Search shared memory" maxLength={300} value={query}
            onInput={(e) => edit(e.currentTarget.value)} />
          {query && <button class="iconbtn" type="button" onClick={clear} aria-label="Clear search">
            <I n="x" size={15} />
          </button>}
        </div>
        <select aria-label="Memory type" value={filters.kind} onChange={(e) => filter("kind", e.currentTarget.value)}>
          <option value="">All types</option>
          {Object.entries(kinds).map(([kind, name]) => <option value={kind}>{name}</option>)}
        </select>
        <select aria-label="Repository" value={filters.repo} onChange={(e) => filter("repo", e.currentTarget.value)}>
          <option value="">All repositories</option>
          {data.repos.map((r) => <option value={r.id}>{r.name}</option>)}
        </select>
        <Button type="submit" disabled={!query.trim() || result?.busy}>Search</Button>
      </form>
      {!result ? children : (
        <section class="panel table-panel memory-results" aria-label="Memory results">
          <header class="table-head">
            <span role="status">
              <I n={result.busy ? "load" : "database"} size={14} />
              {result.busy ? "Searching memory…" : result.error ? "Shared memory" :
                (entries.length === limit ? "Top " : "") + entries.length +
                (entries.length === 1 ? " match" : " matches")}
            </span>
            <button onClick={clear}><I n="back" size={14} /> Back to runs</button>
          </header>
          {result.error && <div class="memory-notice" role="alert">
            {result.error} <Button onClick={() => search()}>Retry</Button>
          </div>}
          {result.pending && <div class="memory-notice">
            Older traces are still being indexed. Search again to include more.
            <Button onClick={() => search()}>Search again</Button>
          </div>}
          {result.entries && !entries.length && !result.pending && (
            <Empty icon="search" title="No memory matches">
              Try fewer words or broaden the filters.
            </Empty>
          )}
          {entries.slice(0, visible).map((entry) => (
            <MemoryEntry key={entry.id} {...{ entry, terms, api, open }}
              run={sessions.find((r) => r.id === entry.run)}
              issue={data.issues.find((i) => i.id === entry.issue)} />
          ))}
          {visible < entries.length && <footer class="memory-notice">
            <Button onClick={() => setVisible(visible + pageSize)}>Show more matches</Button>
          </footer>}
        </section>
      )}
    </>
  );
}
