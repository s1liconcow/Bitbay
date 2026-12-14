import { TemplateDetails } from "./templates.jsx";
import { runHash, WorkStatus, UsageDetails } from "./activity.jsx";
import { deliveryLanes } from "../public/workflow.js";
import { templateRoster, templateIcons } from "../public/templates.js";
import { approvalTarget, rolloutLabel, rolloutPlan } from "../public/rollouts.js";
import { h } from "preact";
import { useState, useEffect, useRef } from "preact/hooks";
import { I, Button, CopyButton, Pill, ago } from "./ui.jsx";
import { Form, Field, Diff } from "./pages.jsx";
import { agentName, phaseNames, team } from "../public/team.js";
function link(path, user, q) {
  const url = new URL(path, location.origin);
  if (!user.demo) url.searchParams.set("workspace", user.workspaceId);
  if (q) for (const [k, v] of Object.entries(q)) url.searchParams.set(k, v);
  return url.pathname + url.search;
}
const label = (r) =>
  r.template?.name ||
  (!r.role
    ? r.harness
    : r.role === "monitor"
      ? "Impact monitor"
      : r.role === "deploy"
        ? "Deployment agent"
        : agentName(r.role));
function Preview({ file, url }) {
  const [text, setText] = useState(null);
  const image = file.mime?.startsWith("image/");
  const html = /\.html?$/i.test(file.name);
  useEffect(() => {
    if (image || html) return;
    const controller = new AbortController();
    (async () => {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw Error("Unable to load this artifact.");
      if (!response.headers.get("Content-Type")?.startsWith("text/plain")) {
        await response.body?.cancel();
        setText("Download this file to open it in a compatible application.");
        return;
      }
      const bytes = await response.arrayBuffer();
      const limit = 256 * 1024;
      setText(new TextDecoder().decode(bytes.slice(0, limit)) +
        (bytes.byteLength > limit ? "\n… Preview limited to 256 KB. Download for the full file." : ""));
    })().catch(e => { if (!controller.signal.aborted) setText(e.message); });
    return () => controller.abort();
  }, [url]);
  return <div class="artifact-preview">
    {image ? <img src={url} alt={file.name} />
      : html ? <iframe title={file.name} sandbox="" referrerPolicy="no-referrer" src={url} />
      : <pre tabIndex={0}>{text ?? "Loading preview…"}</pre>}
  </div>;
}

export function Artifacts({ files, user }) {
  const [selected, select] = useState(null);
  if (!files?.length) return null;
  return (
    <div class="evidence-grid">
      {files.map(f => {
        const path = "/api/artifacts/" + encodeURIComponent(f.id);
        const url = link(path, user, { preview: "1" });
        const expanded = selected === f.id;
        return <div key={f.id} class="artifact">
          <div class="artifact-row">
            <button type="button" class="evidence-card" aria-expanded={expanded}
              onClick={() => select(expanded ? null : f.id)}>
              <div>
                {f.mime?.startsWith("image/")
                  ? <img loading="lazy" alt="" src={url} />
                  : <I n={f.kind === "mockup" ? "design" : f.kind === "report" ? "text" : "file"} size={22} />}
              </div>
              <span>
                <strong>{f.name}</strong>
                <small>{f.kind} · {f.size >= 1048576
                  ? (f.size / 1048576).toFixed(1) + " MB"
                  : Math.ceil(f.size / 1024) + " KB"}</small>
              </span>
              <small>{expanded ? "Close" : "View"}</small>
            </button>
            <a class="btn small" href={link(path, user)} download aria-label={"Download " + f.name} title="Download">
              <I n="arrowdown" size={15} />
            </a>
          </div>
          {expanded && <Preview file={f} url={url} />}
        </div>;
      })}
    </div>
  );
}

function reviewBranch(data, r) {
  const refs = data.repos.find(repo => repo.id === r.repo)?.refs;
  const build = data.runs.find(x => x.id === r.build);
  const branch = build?.branch || r.branch;
  if (r.sample && branch && r.status === "Review") return branch;
  return branch && Object.hasOwn(refs || {}, branch) ? branch : "";
}

function ReviewFiles({ runs, user, go, data }) {
  const evidence = runs.filter(r => r.artifacts?.length);
  const candidate = runs.find(r => !r.build && reviewBranch(data, r));
  if (!evidence.length && !candidate) return null;
  return <section class="review-files">
    <header>
      <h4>Review artifacts</h4>
      {candidate && <button type="button" class="btn small" onClick={() => go("repo", candidate.repo, reviewBranch(data, candidate))}>
        <I n="git" size={14} /> View branch
      </button>}
    </header>
    {evidence.map(r => <div key={r.id}>
      <p class="note">{label(r)} · {r.artifacts.length} {r.artifacts.length === 1 ? "file" : "files"}</p>
      <Artifacts files={r.artifacts} user={user} />
    </div>)}
    {!evidence.length && <p class="note">No files attached. Review the changes on the branch.</p>}
  </section>;
}

const runIcon = r => r.role === "mockup" ? "design"
  : team.find(t => t.id === r.role)?.icon || (r.build ? "checks" : templateIcons[r.template?.kind] || "terminal");

function WorkEntry({ run: r, issue, data, user, open, go }) {
  const active = ["Queued", "Running", "Paused"].includes(r.status);
  const branch = !r.build && reviewBranch(data, r);
  const current = issue.flow?.candidate;
  const evidence = current && r.cycle === issue.flow.cycle &&
    (r.id === current.run || r.build === current.run);
  const status = r.verdict === "changes_requested" ? "Changes requested" :
    r.verdict === "pass" ? "Passed" : r.status === "Review" ? "Ready for review" : r.status;
  const tone = r.verdict === "changes_requested" || r.status === "Failed" ? "amber" :
    r.verdict === "pass" || r.status === "Completed" || r.status === "Merged" ? "mint" : "";
  const at = r.created;
  const approval = r.approval || (issue.flow?.release === r.id && issue.flow.approval);
  return <li class="work-entry">
    <div class="work-marker"><I n={runIcon(r)} size={15} /></div>
    <div class="work-content">
      <div class="work-byline">
        <button type="button" class="work-agent" onClick={() => open("run", r.id)}
          title="Open session">
          {label(r)} <I n="next" size={12} />
        </button>
        <span class={"work-outcome " + tone}>{status}</span>
        {at && <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>{ago(at)}</time>}
      </div>
      <small>
        {[r.laneName, r.cycle && "Revision " + r.cycle, r.runtime?.provider || r.harness,
          r.sample && "Simulation"].filter(Boolean).join(" · ")}
      </small>
      {approval && <p>Approved by {approval.name} · {approval.head.slice(0, 9)}</p>}
      {active && <WorkStatus run={r} providers={data.providers} />}
      {r.steers?.length > 0 && <details class="work-instructions">
        <summary>{r.steers.length} {r.steers.length === 1 ? "instruction" : "instructions"}</summary>
        {r.steers.map(s => <p><b>{s.by}</b> {s.text}</p>)}
      </details>}
      {!active && <p>{r.summary || r.log?.at(-1)?.text || r.prompt}</p>}
      {r.findings?.length > 0 && <ul class="finding-list">
        {r.findings.map(finding => <li>{finding}</li>)}
      </ul>}
      {r.check && <p><b>{r.check.passed ? "Check passed" : "Check failed"}</b> · {r.check.summary}</p>}
      {(branch || r.head) && <div class="work-commit">
        {r.head && <code title={r.head}><I n="commit" size={13} /> {r.head.slice(0, 9)}</code>}
        {branch && <button type="button" onClick={() => go("repo", r.repo, branch)}>View branch</button>}
      </div>}
      {r.artifacts?.length > 0 && <div class={evidence ? "review-files" : ""}>
        <Artifacts files={r.artifacts} user={user} />
      </div>}
    </div>
  </li>;
}

function IssueLog(props) {
  const { data, issue, open, user } = props;
  const runs = data.runs.filter(r => r.issue === issue.id).reverse();
  const chief = issue.source && data.chiefSessions?.find(r => r.message === issue.source);
  if (chief) runs.unshift(chief);
  const entries = runs.map(run => ({ at: run.created, id: run.id, run }));
  for (const [index, note] of (issue.flow?.revisions || []).entries())
    entries.push({ at: note.at, id: "revision-" + index, note, revision: index + 2 });
  entries.sort((a, b) => a.at - b.at || Number(!!b.note) - Number(!!a.note));
  return <section class="issue-work-log">
    <header>
      <h4>Work log</h4>
      <span class="count">{runs.length}</span>
      {user.role !== "viewer" && <Button icon="play" onClick={() => open("delegate", issue.id)}>Delegate work</Button>}
    </header>
    {!entries.length && <p class="note">Agent updates, files and reviews will appear here.</p>}
    <ol aria-label="Issue work log">
      {entries.map(e => e.run
        ? <WorkEntry key={e.id} {...props} run={e.run} />
        : <li key={e.id} class="work-entry">
            <div class="work-marker"><I n="reply" size={15} /></div>
            <div class="work-content">
              <div class="work-byline"><strong>{e.note.by}</strong> requested revision {e.revision}
                <time title={new Date(e.at).toLocaleString()}>{ago(e.at)}</time>
              </div>
              <p>{e.note.text}</p>
            </div>
          </li>)}
    </ol>
  </section>;
}

function AgentPrompt({ run, issue }) {
  const prompt = run.prompt || issue?.description || issue?.title;
  if (!prompt || ["deploy", "monitor", "release"].includes(run.role)) return null;
  return <div class="agent-prompt">
    <strong>Agent prompt</strong>
    <p>{prompt}</p>
  </div>;
}
export function ReleaseLink({ release, user }) {
  if (!release) return null;
  return (
    <div class="release-link">
      <I n="cloud" />
      <div>
        <strong>
          {release.repo} · {release.head.slice(0, 9)}
        </strong>
        <small>
          {release.files} source {release.files === 1 ? "file" : "files"} ·{" "}
          {release.artifacts} build{" "}
          {release.artifacts === 1 ? "artifact" : "artifacts"} ·{" "}
          {release.downloads}{" "}
          {release.downloads === 1 ? "download" : "downloads"}
        </small>
        {release.cloudflare && (
          <small>Cloudflare · {release.deployStatus}</small>
        )}
        {release.rollout && (
          <small>{rolloutLabel(release.rollout)} · {release.deployStatus}</small>
        )}
      </div>
      <a
        class="btn small"
        href={link("/api/releases/" + release.id, user)}
        download
      >
        <I n="arrowdown" size={13} />
        Release ZIP
      </a>
      {release.url && (
        <a
          class="btn small"
          href={release.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          {release.cloudflare ? "Open site" : "Deployment"}{" "}
          <I n="up" size={12} />
        </a>
      )}
      {release.cloudflare && release.url && (
        <CopyButton value={release.url} label="Copy link" />
      )}
    </div>
  );
}
function LaunchNotice({ site, issue, api }) {
  const [files, setFiles] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api("/api/cloudflare/preview?issue=" + encodeURIComponent(issue.id))
      .then(({ head, targetId, paths, modules }) => {
        if (!active) return;
        if (head === issue.flow.candidate.head && targetId === site.id)
          setFiles({ paths, modules });
        else
          setError(
            "The release changed. Reopen this issue to check the files.",
          );
      })
      .catch((e) => active && setError(e.message));
    return () => {
      active = false;
    };
  }, [site.id, issue.flow.candidate.head]);
  return (
    <div class="note launch-note">
      {site.directory && <p>
        Web files from <strong>{site.directory === "." ? "the repository root" : site.directory + "/"}</strong>
        {" "}will be public at <strong>{site.url}</strong>
      </p>}
      {site.app && <p>
        {site.directory ? "Other requests" : <>Requests to <strong>{site.url}</strong></>} will run
        {" "}<strong>.bitbay/worker.js</strong> with WebAssembly
        {site.app.sqlite && ", SQLite (D1)"}
        {site.app.objects && ", object storage (R2)"}.
        {site.app.storage && " This code can read and change the selected app data."}
      </p>}
      {error ? (
        <p class="form-error">{error}</p>
      ) : files ? (
        <>
          {files.paths.length > 0 && <details>
            <summary>
              Review {files.paths.length} public {files.paths.length === 1 ? "file" : "files"}
            </summary>
            <pre>{files.paths.join("\n")}</pre>
          </details>}
          {files.modules && <details>
            <summary>Review server modules ({files.modules.length})</summary>
            <pre>{files.modules.join("\n")}</pre>
          </details>}
        </>
      ) : (
        "Checking release files…"
      )}
    </div>
  );
}
export function Delivery({
  issue: i,
  api,
  data,
  user,
  mutate,
  open,
  go,
  notify,
  initialRevise = false,
}) {
  const [revise, showRevise] = useState(initialRevise),
    [busy, B] = useState(false),
    [err, E] = useState("");
  const f = i.flow,
    editable = user.role !== "viewer";
  async function act(type, b, success) {
    B(true);
    E("");
    try {
      await mutate(type, b);
      notify(success);
    } catch (e) {
      E(e.message);
    } finally {
      B(false);
    }
  }
  const steps = deliveryLanes(data);
  const log = <IssueLog {...{ issue: i, data, user, open, go }} />;
  if (!f) {
    return <>
      {editable ? (
        <details class="delivery-start">
          <summary>
            <I n="play" size={14} />
            Start agent delivery
          </summary>
          <Form
            label="Start delivery"
            submit={(b) =>
              mutate("delivery.start", { id: i.id, ...b }).then(() =>
                notify("Delivery started."),
              )
            }
          >
            <Field label="Repository">
              <select name="repo">
                <option value="">Channel default</option>
                {data.repos.map((r) => (
                  <option value={r.id}>{r.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Builder template">
              <select name="builderTemplate">
                <option value="">Use board assignments</option>
                {templateRoster(data)
                  .filter((t) => t.kind === "implementation")
                  .map((t) => (
                    <option value={t.id}>
                      {t.name} · {t.harness}
                    </option>
                  ))}
              </select>
            </Field>
          </Form>
        </details>
      ) : null}
      {log}
    </>;
  }
  const release = data.releases.find((r) => r.id === f.published);
  const repo = data.repos.find((r) => r.id === f.repo);
  const site = repo?.cloudflare;
  const builder = data.runs.find(r => r.id === f.builder);
  const candidateBranch = f.candidate?.branch || (builder && reviewBranch(data, builder));
  const rollout = repo?.rollout;
  const canLaunch =
    editable &&
    (site || rollout) &&
    release &&
    !release.deploymentId &&
    (!release.targetProvider || (release.rollout && release.rollout.id === rollout?.id)) &&
    (!release.cloudflare || site) &&
    repo.latestRelease === release.id &&
    ["shipped", "monitoring", "blocked"].includes(f.phase);
  const rank = i.stage === "Done" ? steps.length : steps.findIndex(l => l.id === i.lane);
  return (
    <section class="delivery-panel">
      <div class="board-handoff">
        <div class="delivery-phase">
          <i class={"phase-dot " + f.phase} />
          <strong>{phaseNames[f.phase] || f.phase}</strong>
          <span class="mono subtle">Revision {f.cycle}</span>
          {f.repo && (
            <button onClick={() => go("repo", f.repo, candidateBranch)}>
              {f.repo}
              <I n="up" size={11} />
            </button>
          )}
        </div>
        <div class="progress-steps" aria-label="Board workflow">
          {steps.map((l, n) => (
            <span key={l.id} class={n < rank ? "past" : n === rank ? "current" : ""}
              aria-current={n === rank ? "step" : undefined}>
              {n < rank && <I n="check" size={12} />}
              {l.name}
            </span>
          ))}
        </div>
        {f.error && <p class="form-error">{f.error}</p>}
        {f.phase === "waiting" && (
          <p class="note">
            Work starts in {steps[0]?.name} when a repository is available.
          </p>
        )}
        <ReleaseLink release={release} user={user} />
        {rollout && (canLaunch || f.phase === "approval") && (
          <div class="note launch-note">
            <p>Approval deploys to <strong>{rolloutLabel(rollout)}</strong>.</p>
            <p>{rolloutPlan(rollout)}</p>
          </div>
        )}
        {site && (canLaunch || f.phase === "approval") && (
          <LaunchNotice
            key={site.id + f.candidate.head}
            {...{ site, issue: i, api }}
          />
        )}
        <div class="inline-actions">
          {canLaunch && (
            <Button
              primary
              icon="cloud"
              disabled={busy}
              onClick={() =>
                act(
                  "delivery.launch",
                  { id: i.id, release: release.id, targetId: approvalTarget(repo) },
                  "Deployment queued.",
                )
              }
            >
              {rollout ? (release.rollout ? "Retry deployment" : "Deploy release") : release.deployStatus === "Failed"
                ? "Retry launch"
                : "Launch on Cloudflare"}
            </Button>
          )}
          {editable && f.phase === "approval" && (
            <Button
              primary
              icon="checks"
              disabled={busy}
              onClick={() =>
                act(
                  "delivery.approve",
                  {
                    id: i.id,
                    cycle: f.cycle,
                    head: f.candidate.head,
                    reviewToken: f.reviewToken,
                    targetId: approvalTarget(repo) || null,
                  },
                  "Release approved.",
                )
              }
            >
              {site ? "Approve and launch" : rollout ? "Approve and deploy" : "LGTM and ship"}
            </Button>
          )}
          {editable && !["waiting", "shipping"].includes(f.phase) && (
            <Button icon="reply" onClick={() => showRevise(!revise)}>
              Request revision
            </Button>
          )}
          {f.thread && (
            <Button
              icon="thread"
              onClick={() => go("channel", f.channel, f.thread)}
            >
              Delivery thread
            </Button>
          )}
        </div>
        {revise && (
          <Form
            label="Send revision"
            submit={async (b) => {
              await mutate("delivery.revise", { id: i.id, cycle: f.cycle, ...b });
              showRevise(false);
              notify("Revision queued.");
            }}
          >
            {f.builder && !f.restart && steps[0]?.task === "design" && <label class="check-line">
              <input type="checkbox" name="redesign" /> Restart from {steps[0].name} with new mockups
            </label>}
            <Field label="What should change?">
              <textarea
                name="text"
                autoFocus
                required
                maxLength={4000}
                rows={3}
              />
            </Field>
          </Form>
        )}
        {err && (
          <p class="form-error" role="alert">
            {err}
          </p>
        )}
      </div>
      {log}
    </section>
  );
}
function useRunTrace(run, user) {
  const [log, setLog] = useState(null);
  const scope = user.workspaceId + "/" + run.id;
  const active = ["Running", "Queued", "Paused"].includes(run.status);
  useEffect(() => {
    if (!run.streamed) return;
    const abort = new AbortController();
    let offset = 0, entries = [], timer;
    async function read() {
      let again = active, delay = 2500;
      try {
        const url = link("/api/runs/" + encodeURIComponent(run.id) + "/trace", user, {offset});
        const response = await fetch(url, {signal: abort.signal});
        if (!response.ok) throw Error("Could not load streamed activity.");
        const page = await response.json();
        entries = entries.concat(page.entries);
        offset = page.next;
        if (!abort.signal.aborted) setLog({scope, entries, error: ""});
        if (page.more) { again = true; delay = 0; }
      } catch (e) {
        if (abort.signal.aborted) return;
        setLog({scope, entries, error: e.message});
        again = true; delay = 5000;
      }
      if (again && !abort.signal.aborted) timer = setTimeout(read, delay);
    }
    read();
    return () => {abort.abort(); clearTimeout(timer);};
  }, [scope, active, run.streamed]);
  return run.streamed && log?.scope === scope ? log : {entries: [], error: ""};
}
export function Session({ run: r, data, user, go, mutate, notify, api }) {
  const [tab, T] = useState(r.sample && r.status === "Review" && r.branch ? "Diff" : "Activity"),
    [text, S] = useState(""),
    [err, E] = useState(""),
    [busy, B] = useState(false);
  const i = data.issues.find((i) => i.id === r.issue),
    editable = user.role !== "viewer",
    active = ["Running", "Queued", "Paused"].includes(r.status),
    chief = r.role === "chief";
  async function action(type, b, msg) {
    E("");
    B(true);
    try {
      await mutate(type, { id: r.id, ...b });
      if (type === "session.steer") S("");
      notify(msg);
    } catch (e) {
      E(e.message);
    } finally {
      B(false);
    }
  }
  const builder = data.runs.find(x => x.id === r.build);
  const artifacts = [...(builder?.artifacts || []), ...(r.artifacts || [])],
    release = data.releases?.find(
      (x) =>
        x.id === r.releaseId ||
        (x.issue === r.issue && x.cycle === r.cycle && x.head === r.head),
    ),
    branch =
      !r.role ||
      r.role === "developer" ||
      (r.role === "delegate" && r.template.kind === "implementation")
        ? r.branch
        : data.runs.find((x) => x.id === r.build)?.branch;
  const streamed = useRunTrace(r, user);
  const activity = streamed.entries.length ? [...(r.log || []), ...streamed.entries].sort((a, b) => a.at - b.at) : r.log || [];
  const timeline = useRef(null), follow = useRef(true);
  useEffect(() => {
    if (active && follow.current && timeline.current)
      timeline.current.scrollTop = timeline.current.scrollHeight;
  }, [active, tab, activity.at(-1)?.id, activity.length]);
  const counts = {
    Activity: activity.length,
    Artifacts: artifacts.length,
    Steering: r.steers?.length,
  };
  return (
    <div class="dialog-body session-inspector">
      <header class="session-top">
        <div class="session-symbol">
          <I
            n={runIcon(r)}
            size={22}
          />
        </div>
        <div>
          <span class="mono subtle">{r.role ? r.harness : r.id}{r.sample && " · Simulation"}</span>
          <h3>{label(r)}</h3>
        </div>
        <Pill tone={r.status === "Failed" ? "amber" : "mint"}>{r.status}</Pill>
      </header>
      {(i?.title || !r.prompt) && <p class="session-task">
        {i?.title ||
          data.messages.find((m) => m.id === r.message)?.body ||
          "Channel request"}
      </p>}
      {(active || !r.summary) && <WorkStatus run={r} providers={data.providers} />}
      <AgentPrompt run={r} issue={i} />
      <UsageDetails run={r} />
      <div class="session-refs">
        <CopyButton label="Copy link" description="Copy run link"
          value={location.origin + link("/app", user) + runHash(r.id)} />
        {i && (
          <button onClick={() => go("issues", i.id)}>
            <I n="issue" size={13} />
            {i.id}
          </button>
        )}
        {r.repo && (
          <button onClick={() => go("repo", r.repo, reviewBranch(data, r))}>
            <I n="git" size={13} />
            {r.repo}{reviewBranch(data, r) && " · " + reviewBranch(data, r)}
          </button>
        )}
        {(r.thread || i?.flow?.thread) && (
          <button
            onClick={() =>
              go(
                "channel",
                r.channel || i.flow.channel,
                r.thread || i.flow.thread,
              )
            }
          >
            <I n="thread" size={13} />
            Thread
          </button>
        )}
        {!!r.cycle && <small>Revision {r.cycle}</small>}
      </div>
      {r.executor === "local" && r.status === "Queued" && (
        <p class="note">
          Waiting for{" "}
          {data.providers.find((p) => p.id === r.targetProvider)?.name ||
            "a linked " + r.harness + " provider"}
          {r.nextCheck
            ? " · next check " + new Date(r.nextCheck).toLocaleTimeString()
            : ""}
          .
        </p>
      )}
      {r.template && (
        <details class="session-template">
          <summary>
            Template settings · {r.template.name} v{r.template.revision}
          </summary>
          {r.runtime && (
            <p class="note">
              {r.sample ? "Simulated with" : "Executed by"} {r.runtime.provider} ·{" "}
              {r.runtime.model || "Provider default"} · {r.runtime.effort}{" "}
              effort
            </p>
          )}
          <TemplateDetails template={r.template} data={data} />
        </details>
      )}
      {r.status === "Review" && !!artifacts.length && tab !== "Artifacts" &&
        <ReviewFiles runs={[r]} {...{ user, go, data }} />}
      {r.summary && <p class="session-summary">{r.summary}</p>}
      {!i?.flow && (!r.role || (r.role === "delegate" && r.template.kind === "implementation")) &&
        r.status === "Review" &&
        editable && (
          <Button
            primary
            icon="merge"
            disabled={busy}
            onClick={() => action("run.merge", {}, "Changes merged to main.")}
          >
            Merge to main
          </Button>
        )}
      {r.findings?.length > 0 && (
        <ul class="finding-list">
          {r.sample && (r.steers?.at(-1)?.text || r.prompt) && (
            <li>Requested focus — {r.steers?.at(-1)?.text || r.prompt}</li>
          )}
          {r.findings.map((v) => (
            <li>{v}</li>
          ))}
        </ul>
      )}
      <nav class="session-tabs">
        {[
          "Activity",
          "Artifacts",
          "Steering",
          ...(branch && (r.head || (r.sample && r.status === "Review")) ? ["Diff"] : []),
        ].map((t) => (
          <button
            aria-current={tab === t ? "page" : undefined}
            onClick={() => T(t)}
          >
            {t}
            {counts[t] > 0 && <small>{counts[t]}</small>}
          </button>
        ))}
      </nav>
      {tab === "Activity" && (
        <>
          <div class="session-timeline" ref={timeline} role="log" aria-label="Agent activity"
            onScroll={({ currentTarget: el }) => { follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32; }}>
            {streamed.error && <p class="form-error" role="status">{streamed.error}</p>}
            {activity.map((l) => (
              <div>
                <i />
                <time>
                  {new Date(l.at).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </time>
                <span>
                  {l.actor && <b>{l.actor} </b>}
                  {l.text}
                </span>
              </div>
            ))}
          </div>
          {r.samples?.length > 0 && (
            <div class="impact-table">
              <h4>Impact observations</h4>
              {r.samples.map((s) => (
                <div>
                  <time>{new Date(s.at).toLocaleTimeString()}</time>
                  <b>
                    {s.available && !s.alerts?.length ? "Healthy" : "Alert"}
                  </b>
                  <span>
                    {s.metrics
                      ? Object.entries(s.metrics)
                          .map(([k, v]) => k + " " + v)
                          .join(" · ")
                      : s.latencyMs +
                        " ms · " +
                        s.downloads +
                        " downloads · " +
                        s.errors +
                        " errors"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {tab === "Artifacts" && (
        <>
          <Artifacts files={artifacts} user={user} />
          {r.head && (
            <p class="git-evidence">
              <I n="commit" size={15} />
              Git commit <code>{r.head}</code>
            </p>
          )}
          {["monitor", "deploy", "release"].includes(r.role) && (
            <ReleaseLink release={release} user={user} />
          )}
          {!artifacts.length && !r.head && (
            <p class="note">
              Artifacts will appear here when the session produces them.
            </p>
          )}
        </>
      )}
      {tab === "Diff" && (
        <Diff api={api} repo={r.repo} branch={branch} session={r.id} />
      )}
      {tab === "Steering" && (
        <div class="steering-log">
          {r.steers?.length ? (
            r.steers.map((s) => (
              <div>
                <strong>{s.by}</strong>
                <small>{s.applied ? "Applied" : "Queued for next turn"}</small>
                <p>{s.text}</p>
              </div>
            ))
          ) : (
            <p class="note">No steering instructions yet.</p>
          )}
        </div>
      )}
      {editable && (active || chief) && (
        <div class="session-controls">
          {active &&
            !(
              ["release", "deploy"].includes(r.role) && r.status === "Running"
            ) && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (text.trim())
                    action("session.steer", { text }, "Instructions queued.");
                }}
              >
                <label>
                  Steer session
                  <textarea
                    aria-label="Steering instructions"
                    placeholder={
                      r.role === "monitor"
                        ? "Take 5 samples, or alert if latencyMs > 250"
                        : r.role === "release"
                          ? "Add a note to the release manifest…"
                          : "Give the agent a new instruction…"
                    }
                    value={text}
                    onInput={(e) => S(e.target.value)}
                    maxLength={4000}
                    rows={2}
                  />
                </label>
                <Button
                  type="submit"
                  icon="send"
                  disabled={!text.trim() || busy}
                >
                  Send instruction
                </Button>
              </form>
            )}
          {active && !chief && (
            <div class="inline-actions">
              {r.role && !(r.role === "deploy" && r.status === "Running") && (
                <Button
                  disabled={busy}
                  icon={r.status === "Paused" ? "play" : "pause"}
                  onClick={() =>
                    action(
                      r.status === "Paused"
                        ? "session.resume"
                        : "session.pause",
                      {},
                      r.status === "Paused"
                        ? "Session resumed."
                        : "Session paused.",
                    )
                  }
                >
                  {r.status === "Paused" ? "Resume session" : "Pause session"}
                </Button>
              )}
              {!(r.role === "deploy" && r.status === "Running") && (
                <Button
                  disabled={busy}
                  onClick={() => action("run.cancel", {}, "Session cancelled.")}
                >
                  Cancel session
                </Button>
              )}
            </div>
          )}
          {chief && !active && (
            <Button
              icon="thread"
              onClick={() => go("channel", r.channel, r.thread)}
            >
              Continue in thread
            </Button>
          )}
        </div>
      )}
      {err && (
        <p class="form-error" role="alert">
          {err}
        </p>
      )}
    </div>
  );
}
