import { releaseRunner } from "../public/rollouts.js";
import { agentName } from "../public/team.js";
import { runHash, WorkStatus } from "./activity.jsx";
import { hasRole } from "../public/permissions.js";
import { CliSetup } from "./cli-setup.jsx";
import { MemorySearch } from "./memory.jsx";
import { h } from "preact";
import { useState, useEffect, useRef } from "preact/hooks";
import {
  I,
  CopyButton,
  Avatar,
  Empty,
  Button,
  Pill,
  Priority,
  AgentMark,
  stageIcon,
  fmtTime,
  ago,
} from "./ui.jsx";
export const stages = ["Backlog", "In progress", "In review", "Done"],
  priorities = ["Urgent", "High", "Medium", "Low"],
  harnesses = ["Codex CLI", "Claude Code", "Ollama", "Antigravity"];
export function Field({ label, children }) {
  return (
    <label class="field">
      <span>{label}</span>
      {children}
    </label>
  );
}
export function Form({
  children,
  submit,
  label = "Save",
  icon = "check",
  secondary,
  disabled = false,
}) {
  const [err, E] = useState(""),
    [busy, B] = useState(false);
  return (
    <form
      class="form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || disabled) return;
        const values = Object.fromEntries(new FormData(e.currentTarget));
        B(true);
        E("");
        try {
          await submit(values);
        } catch (x) {
          E(x.message);
        } finally {
          B(false);
        }
      }}
    >
      {children}
      {err && (
        <p class="form-error" role="alert">
          {err}
        </p>
      )}
      <footer class="form-actions">
        {secondary}
        <button class="btn primary" disabled={busy || disabled}>
          <I n={busy ? "load" : icon} />
          {busy ? "Working…" : label}
        </button>
      </footer>
    </form>
  );
}
export function Runs({ data, open, api }) {
  const sessions = [...data.runs, ...(data.chiefSessions || [])].sort(
    (a, b) => b.created - a.created,
  );
  return (
    <MemorySearch {...{ api, data, sessions, open }}>
      <RunTable {...{ data, sessions, open }} />
    </MemorySearch>
  );
}
function RunTable({ data, sessions, open }) {
  return (
    <section class="panel table-panel">
      <div class="table-head run-grid">
        <span>Run</span>
        <span>Harness</span>
        <span>State</span>
        <span>Started</span>
      </div>
      {sessions.map((r) => (
        <a key={r.id} class="table-row run-grid" href={runHash(r.id)}
          onClick={(e) => {
            if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            open("run", r.id);
          }}>
          <span class="row-main">
            <small>
              {r.issue || "#" + r.channel} ·{" "}
              {r.template?.name || (r.role ? agentName(r.role) : r.id)}
            </small>
            <strong>
              {data.issues.find((i) => i.id === r.issue)?.title ||
                data.messages.find((m) => m.id === r.message)?.body ||
                "Channel request"}
            </strong>
          </span>
          <span>{r.harness}</span>
          <span>
            <Pill
              tone={
                ["Running", "Merged", "Completed"].includes(r.status)
                  ? "mint"
                  : "violet"
              }
            >
              <WorkStatus run={r} providers={data.providers} compact />
            </Pill>
          </span>
          <span class="mono subtle">{ago(r.created)}</span>
        </a>
      ))}
      {!sessions.length && (
        <Empty icon="terminal" title="No agent runs yet">
          Queue a run from an issue and link a local provider.
        </Empty>
      )}
    </section>
  );
}
function AutomaticSetup({ data, cliPlatform, mutate, user }) {
  const [harness, choose] = useState(harnesses[0]);
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!harness) return;
    let active = true;
    mutate("provider.pair", { automatic: true, harness }).then(
      pairing => { if (active) setResult({ pairing }); },
      error => { if (active) setResult({ error: error.message }); },
    );
    return () => { active = false; };
  }, [harness, attempt]);
  const renew = () => {
    setResult(null);
    retry(attempt + 1);
  };
  const pairing = result?.pairing;
  const provider = pairing && data.providers.find(p => p.id === pairing.id);
  return (
    <section class="cli-setup panel">
      <div class="cli-header">
        <h2>{harness ? "Automatic setup" : "Manual setup"}</h2>
        <select class="control" aria-label="Setup method and local harness"
          style={{ width: "auto" }} value={harness}
          onChange={e => { setResult(null); choose(e.target.value); }}>
          {[...harnesses, releaseRunner].map(name => <option value={name}>{name}</option>)}
          <option value="">Manual setup</option>
        </select>
      </div>
      {!harness ? <CliSetup platform={cliPlatform} user={user} inline />
        : result?.error ? <p role="alert">{result.error} <Button onClick={renew}>Try again</Button></p>
        : !pairing ? <p role="status">Creating your private setup command…</p>
        : <>
            <CliSetup key={pairing.id} platform={cliPlatform} pairing={pairing}
              provider={provider || { awaitingPairing: true, harness }} renew={renew} inline />
            {provider && <Button onClick={renew}>Connect another machine</Button>}
          </>}
    </section>
  );
}

export function Providers({ data, open, cliPlatform, user, mutate }) {
  return (
    <>
      {!user.demo && hasRole(user, "admin")
        ? <AutomaticSetup key={user.workspaceId + user.id} {...{ data, cliPlatform, mutate, user }} />
        : <CliSetup platform={cliPlatform} user={user} onLink={() => open("linkProvider")} />}
      <div class="cards">
        {data.providers.map((p) => (
          <button class="panel repo-card" onClick={() => open("provider", p.id)}>
            <span class="card-line">
              <AgentMark harness={p.harness} />
              <Pill tone={p.sample || Date.now() - p.seen < 110000 ? "mint" : ""}>
                {p.awaitingPairing ? "Awaiting setup" : p.sample || Date.now() - p.seen < 110000 ? "Online" : "Offline"}
              </Pill>
            </span>
            <h2>{p.name}</h2>
            <p>
              {p.harness}
              {p.concurrency && ` · ${p.sessions.length} of ${p.concurrency} ${p.concurrency === 1 ? "session" : "sessions"} running`}
            </p>
            <small>
              <I n="monitor" size={13} />
              {p.machine || "Awaiting local connection"}
            </small>
          </button>
        ))}
        {!data.providers.length && (
          <Empty icon="cable" title="Connect your first provider">
            Link Codex CLI, Claude Code or Ollama running on your machine.
          </Empty>
        )}
      </div>
    </>
  );
}
export function Repos({ data, go }) {
  return (
    <div class="cards">
      {data.repos.map((r) => (
        <button class="panel repo-card" onClick={() => go("repo", r.id)}>
          <span class="card-line">
            <span class="event-icon mint">
              <I n="git" size={19} />
            </span>
            <span class="store-label">
              <I n="database" size={12} /> R2
            </span>
          </span>
          <h2>{r.name}</h2>
          <p>{r.description || "Git repository"}</p>
          <small>
            <I n="git" size={13} />
            main <span>·</span> {Math.max(1, Object.keys(r.refs).length)}{" "}
            branches
          </small>
        </button>
      ))}
      {!data.repos.length && (
        <Empty icon="git" title="No repositories yet">
          Create a repository to store its Git objects in R2.
        </Empty>
      )}
    </div>
  );
}
export function Repository({ data, id, api, open, editable, user, initialBranch, go }) {
  const branch = initialBranch || "main",
    [path, P] = useState(""),
    [tab, T] = useState("files"),
    [v, V] = useState(null),
    [error, E] = useState("");
  const repo = data.repos.find((r) => r.id === id);
  const rev = repo?.refs?.[branch];
  const latest = data.releases.find((r) => r.id === repo?.latestRelease);
  const github = data.integrations?.find(c =>
    c.kind === "github" && c.repo === id && c.localBranch === branch);
  useEffect(() => {
    let ignore = false;
    E("");
    api(
      "/api/repository?" +
        new URLSearchParams({ id, branch, ...(path ? { path } : {}) }),
    )
      .then((r) => {
        if (!ignore) V(r);
      })
      .catch((e) => {
        if (!ignore) E(e.message);
      });
    return () => {
      ignore = true;
    };
  }, [id, branch, path, rev]);
  return (
    <section class="panel">
      <header class="panel-heading">
        <div class="heading-with-icon">
          <I n="git" />
          <select
            aria-label="Branch"
            class="branch-select"
            value={branch}
            onChange={(e) => {
              go("repo", id, e.target.value);
            }}
          >
            {Object.keys(v?.refs || { [branch]: "" }).map((b) => (
              <option>{b}</option>
            ))}
          </select>
        </div>
        <div class="inline-actions">
          <CopyButton label="Copy branch link" value={location.origin + "/app" +
            (user.demo ? "" : "?workspace=" + encodeURIComponent(user.workspaceId)) +
            "#repo/" + encodeURIComponent(id) + "/" + encodeURIComponent(branch)} />
          {(github || ["admin", "owner"].includes(user?.role)) && (
            <Button icon="github" onClick={() => github
              ? open("githubSync", github.id)
              : open("github", id, { branch })}>
              {github ? "Sync with GitHub" : "Connect GitHub"}
            </Button>
          )}
          {(latest?.cloudflare || latest?.rollout) && latest.url ? (
            <a
              class="btn"
              href={latest.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {latest.rollout ? "Deployment" : "Open site"} <I n="up" size={14} />
            </a>
          ) : (
            (repo?.cloudflare || repo?.rollout) &&
            latest &&
            (!latest.targetProvider || latest.rollout) && (
              <Button icon="cloud" onClick={() => open("issue", latest.issue)}>
                {repo.rollout ? "View release" : latest.deployStatus || !editable
                  ? "View launch"
                  : "Review launch"}
              </Button>
            )
          )}
          {["admin", "owner"].includes(user?.role) && (
            <Button icon="cloud" onClick={() => open("releaseSettings", id)}>
              Release target
            </Button>
          )}
          <Button icon="link" onClick={() => open("clone", id)}>
            {editable ? "Clone / push" : "Clone repository"}
          </Button>
        </div>
      </header>
      <div class="tabbar">
        <button
          class={tab === "files" ? "active" : ""}
          onClick={() => T("files")}
        >
          <I n="folder" size={14} />
          Files
        </button>
        <button
          class={tab === "commits" ? "active" : ""}
          onClick={() => T("commits")}
        >
          <I n="history" size={14} />
          Commits
        </button>
      </div>
      {error ? (
        <div class="padded">
          <p class="form-error">{error}</p>
          {path && <Button onClick={() => P("")}>Back to files</Button>}
        </div>
      ) : !v ? (
        <p class="subtle padded">Loading repository…</p>
      ) : tab === "commits" ? (
        v.commits.map((c) => (
          <div class="commit-row">
            <I n="commit" class="mint" />
            <div class="grow">
              <strong>{c.message.split("\n")[0]}</strong>
              <small>
                {c.author} · {ago(c.at)}
              </small>
            </div>
            <code>{c.oid.slice(0, 7)}</code>
          </div>
        ))
      ) : (
        <div class="repo-browser">
          <div class="file-list">
            {v.files.map((f) => (
              <button class={path === f ? "selected" : ""} onClick={() => P(f)}>
                <I n="file" size={14} />
                {f}
              </button>
            ))}
            {editable && !branch.startsWith("runs/") && (
              <button
                onClick={() =>
                  open("editFile", id, { v, path: "", content: "" })
                }
              >
                <I n="plus" size={14} />
                New file
              </button>
            )}
          </div>
          <div class="file-content">
            {path ? (
              <>
                <div class="file-header">
                  <code>{path}</code>
                  {editable &&
                    !branch.startsWith("runs/") &&
                    typeof v.content === "string" && (
                      <Button
                        onClick={() =>
                          open("editFile", id, { v, path, content: v.content })
                        }
                      >
                        Edit file
                      </Button>
                    )}
                </div>
                {v.content === null ? (
                  <p class="subtle">
                    Binary or large file. Use a Git client to view it.
                  </p>
                ) : (
                  <pre>{v.content ?? "Loading…"}</pre>
                )}
              </>
            ) : (
              <Empty icon="file" title="Select a file">
                Browse the files on this branch.
              </Empty>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
export function Diff({ api, repo, branch, session }) {
  const [v, V] = useState(null),
    [path, P] = useState(""),
    [err, E] = useState("");
  useEffect(() => {
    let ignore = false;
    api(
      "/api/repository?" +
        new URLSearchParams({
          id: repo,
          branch,
          compare: "1",
          ...(session ? { session } : {}),
          ...(path ? { path } : {}),
        }),
    )
      .then((x) => {
        if (!ignore) V(x);
      })
      .catch((e) => {
        if (!ignore) E(e.message);
      });
    return () => {
      ignore = true;
    };
  }, [repo, branch, path, session]);
  if (err) return <p class="form-error">{err}</p>;
  if (!v) return <p>Loading changes…</p>;
  const d = v.diff;
  if (!d) return <p>No changes against main.</p>;
  let before = d.before?.split("\n") || [],
    after = d.after?.split("\n") || [],
    a = 0,
    z = 0;
  while (a < before.length && a < after.length && before[a] === after[a]) a++;
  while (
    z < before.length - a &&
    z < after.length - a &&
    before[before.length - 1 - z] === after[after.length - 1 - z]
  )
    z++;
  return (
    <div class="diff">
      <select
        aria-label="Changed file"
        value={d.path}
        onChange={(e) => P(e.target.value)}
      >
        {v.changes.map((c) => (
          <option value={c.path}>
            {c.status} · {c.path}
          </option>
        ))}
      </select>
      <pre>
        {d.before === null || d.after === null ? (
          "Binary or large file"
        ) : (
          <>
            {before.slice(Math.max(0, a - 2), a).map((l) => (
              <div> {l}</div>
            ))}
            {before.slice(a, before.length - z).map((l) => (
              <div class="removed">- {l}</div>
            ))}
            {after.slice(a, after.length - z).map((l) => (
              <div class="added">+ {l}</div>
            ))}
            {z > 0 &&
              after
                .slice(after.length - z, after.length - z + 2)
                .map((l) => <div> {l}</div>)}
          </>
        )}
      </pre>
    </div>
  );
}

export function Integrations({ data, open, user, go, mailbox }) {
  const admin = user.demo || ["owner", "admin"].includes(user.role);
  const cloudflare = data.integrations.find((c) => c.kind === "cloudflare");
  const services = [
    [
      "slack",
      "Slack",
      "blue",
      "hash",
      "Sync channels and threads in both directions. Mention the channel chief from Slack to create issues and dispatch agents.",
    ],
    [
      "linear",
      "Linear",
      "violet",
      "issue",
      "Import issue creations and updates from a Linear team webhook, including priority and status.",
    ],
    [
      "cloudflare",
      "Cloudflare MCP",
      "amber",
      "cloud",
      "Launch sites and Bitbay apps on Cloudflare Workers with SQLite, object storage and WebAssembly.",
    ],
  ];
  return (
    <>
      <div class="cards">
        <section class="panel integration-card">
          <span class="event-icon mint"><I n="github" size={21} /></span>
          <h2>GitHub</h2>
          <p>
            Import a repository or link an existing branch. Pull commits from
            GitHub and push Bitbay changes when you’re ready.
          </p>
          {admin && (
            <Button icon="link" onClick={() => open("github")}>Connect GitHub</Button>
          )}
        </section>
        <section class="panel integration-card">
          <span class="event-icon amber"><I n="mail" size={21} /></span>
          <h2>Email</h2>
          <p>Receive messages, write replies and send email from a shared workspace address. Owners and admins have access.</p>
          {admin && (
            <Button icon={mailbox ? "inbox" : "link"} onClick={() => go("email")}>
              {mailbox ? "Open inbox" : "Connect email"}
            </Button>
          )}
        </section>
        {services.map(([kind, name, tone, icon, description]) => (
          <section class="panel integration-card" key={kind}>
            <span class={"event-icon " + tone}>
              <I n={icon} size={21} />
            </span>
            <h2>{name}</h2>
            <p>{description}</p>
            {kind === "cloudflare" && cloudflare ? (
              <Button
                icon="check"
                onClick={() => open("connected", cloudflare.id)}
              >
                {admin ? "Manage Cloudflare" : "View connection"}
              </Button>
            ) : (
              admin && (
                <Button icon="link" onClick={() => open("integration", kind)}>
                  Connect {name}
                </Button>
              )
            )}
          </section>
        ))}
      </div>
      {data.integrations?.length > 0 && (
        <section class="panel integration-list">
          <header class="panel-heading">
            <h2>Connected services</h2>
          </header>
          {data.integrations.map((c) => (
            <button class="commit-row" onClick={() => c.kind === "email" ? go("email") : open(c.kind === "github" ? "githubSync" : "connected", c.id)}>
              <I n={c.kind === "email" ? "mail" : c.kind === "github" ? "github" : "link"} />
              <div class="grow">
                <strong>
                  {c.name}
                  {c.kind === "github" && " · " + c.remote + " ↔ " + c.repo}
                  {c.channel ? " → #" + c.channel : ""}
                </strong>
                <small>
                  {c.kind === "email" ? c.address : c.kind === "github"
                    ? c.branch + " ↔ " + c.localBranch + " · " +
                      (c.lastEvent ? "Last sync " + ago(c.lastEvent) : "Ready to sync")
                    : c.kind === "cloudflare"
                      ? c.subdomain + ".workers.dev"
                      : c.lastEvent
                        ? "Last event " + ago(c.lastEvent)
                        : "Waiting for first event"}
                </small>
              </div>
              <I n="next" size={14} />
            </button>
          ))}
        </section>
      )}
    </>
  );
}
