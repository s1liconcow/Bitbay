import { activeRun } from "../public/activity.js";
import { workspacePath } from "../public/permissions.js";
import { runHash } from "./activity.jsx";
import { h, render } from "preact";
import { useState, useEffect, useLayoutEffect, useRef } from "preact/hooks";
import { applyDocumentBrand, brandIdentity, availableTheme } from "../public/branding.js";
import { AgentTemplates } from "./templates.jsx";
import { Appearance } from "./appearance.jsx";
import { I, Button, Avatar, Empty } from "./ui.jsx";
import { Overview, Stream } from "./overview.jsx";
import { Runs, Repos, Repository, Providers, Integrations } from "./pages.jsx";
import { IssueBoard } from "./board.jsx";
import { Mentions, mentionsFor } from "./mentions.jsx";
import { Chat } from "./chat.jsx";
import { Dialog } from "./dialogs.jsx";
import { Workspaces } from "./workspaces.jsx";
import { EmailPage } from "./email.jsx";

const nav = [
  ["issues", "Issue board", "columns"],
  ["overview", "Mission control", "overview"],
  ["mentions", "Mentions", "at"],
  ["runs", "Agent runs", "terminal"],
  ["templates", "Agent templates", "users"],
  ["repos", "Repositories", "git"],
];
const pages = {
  templates: [
    "Agent templates",
    "Customize the agents that answer in chat, deliver issues and take assignments.",
  ],
  appearance: [
    "Appearance",
    "Set the theme and visual identity for everyone in this workspace.",
  ],
  integrations: [
    "Integrations",
    "Connect email, GitHub, Slack and Linear, or launch approved sites on Cloudflare.",
  ],
  email: ["Email", "A shared inbox for workspace owners and admins."],
  mentions: ["Mentions", "Messages addressed to you across channels, threads and direct conversations."],
  overview: ["Mission control", "A live view of your engineering workspace."],
  channels: ["Channels", "Team conversations and engineering handoffs."],
  issues: ["Issue board", "Track work from intake through review."],
  runs: ["Agent runs", "Inspect agent sessions and search shared notes, logs, traces, summaries and findings."],
  repos: [
    "Repositories",
    "Workspace Git repositories stored in Cloudflare R2.",
  ],
  providers: [
    "Providers",
    "Local machines and harnesses connected to this workspace.",
  ],
  activity: ["Activity log", "Workspace events in chronological order."],
};
function routePart(value = "") {
  try {
    return decodeURIComponent(value);
  } catch {
    // A truncated link should show the unavailable item, not break the app.
    return value;
  }
}
const route = () => {
  const [view, id, detail] = location.hash.slice(1).split("/");
  return {
    view: pages[view] || ["repo", "channel"].includes(view) ? view : view ? "issues" : "",
    id: routePart(id),
    detail: routePart(detail),
  };
};
async function call(
  path,
  body,
  scope = new URLSearchParams(location.search).get("workspace"),
) {
  const url = new URL(path, location.origin);
  if (scope) url.searchParams.set("workspace", scope);
  const r = await fetch(url, {
    cache: "no-store",
    ...(body !== undefined
      ? {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Bitbay-Request": "1",
          },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const v = await r.json().catch(() => ({}));
  if (!r.ok)
    throw Object.assign(Error(v.error || "The request failed. Please retry."), { status: r.status });
  return v;
}
function Clock() {
  const [now, N] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => N(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <time class="clock">
      {now.toISOString().slice(11, 19)} <em>UTC</em>
    </time>
  );
}
function App() {
  const [session, S] = useState(null),
    [error, E] = useState(""),
    [online, On] = useState(true),
    [page, P] = useState(route),
    [modal, M] = useState(null),
    [hours, H] = useState(24),
    cliPlatform = useState(null),
    [mobile, B] = useState(false),
    [toast, Q] = useState(""),
    [retry, R] = useState(0);
  const epoch = useRef(0),
    writes = useRef(0),
    writeQueue = useRef(Promise.resolve()),
    toastRef = useRef(),
    scroller = useRef();
  function notify(text) {
    Q(text);
    clearTimeout(toastRef.current);
    toastRef.current = setTimeout(() => Q(""), 3300);
  }
  useEffect(() => {
    let live = true,
      inflight = false,
      socket,
      reconnect,
      connected = false,
      allowSocket = false,
      nextPoll = 0;
    function connect() {
      if (!live || !allowSocket || socket) return;
      const url = new URL("/api/live", location.href);
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      url.search = location.search;
      try {
        socket = new WebSocket(url);
        socket.onopen = () => {
          connected = true;
          refresh();
        };
        socket.onmessage = (e) => {
          if (e.data === "changed") refresh();
          else if (e.data === "typing")
            window.dispatchEvent(new Event("relaydeck:typing"));
        };
        socket.onclose = () => {
          connected = false;
          socket = null;
          if (live) reconnect = setTimeout(connect, 5000);
        };
        socket.onerror = () => socket?.close();
      } catch {
        connected = false;
      }
    }
    async function refresh() {
      if (inflight || writes.current) return;
      const seq = epoch.current;
      inflight = true;
      try {
        const v = await call("/api/state");
        if (live && seq === epoch.current && !writes.current) {
          if (
            v.user.workspaceId && !v.user.demo &&
            !new URLSearchParams(location.search).has("workspace")
          ) {
            const u = new URL(location.href);
            u.searchParams.set("workspace", v.user.workspaceId);
            history.replaceState(null, "", u);
          }
          S(v);
          allowSocket = v.live;
          connect();
          E("");
          On(true);
        }
      } catch (e) {
        if (live) {
          if (e.status === 401 || e.status === 403) {
            allowSocket = false;
            socket?.close();
            S(null);
            M(null);
          }
          E(e.message);
          On(false);
        }
      } finally {
        inflight = false;
      }
    }
    refresh();
    const id = setInterval(() => {
      if (!document.hidden && Date.now() >= nextPoll) {
        nextPoll = Date.now() + (connected ? 15000 : 3500);
        refresh();
      }
    }, 1000);
    const show = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener("visibilitychange", show);
    return () => {
      live = false;
      clearInterval(id);
      clearTimeout(reconnect);
      socket?.close();
      document.removeEventListener("visibilitychange", show);
    };
  }, [retry]);
  function go(view, id = "", detail = "") {
    M(null);
    B(false);
    const hash =
      "#" +
      view +
      (id ? "/" + encodeURIComponent(id) : "") +
      (detail ? "/" + encodeURIComponent(detail) : "");
    if (location.hash !== hash) location.hash = hash;
    else P({ view, id, detail });
  }
  function open(kind, id = null, extra = {}) {
    B(false);
    if (kind === "run" && id) {
      // Remember in-app visits so closing can return to the source view.
      history.pushState({ runOpener: true }, "", runHash(id));
      P(route());
      return;
    }
    if (kind === "thread") {
      const msg = session?.state?.messages.find((x) => x.id === id);
      if (msg) {
        go("channel", msg.channel, msg.parent || msg.id);
        return;
      }
    }
    M({ kind, id, ...extra });
  }
  useEffect(() => {
    const change = () => {
      P(route());
      M(null);
      B(false);
      scroller.current?.scrollTo(0, 0);
    };
    const keys = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        M((m) => (m?.kind === "search" ? null : { kind: "search" }));
      }
      if (e.key === "Escape") B(false);
    };
    window.addEventListener("hashchange", change);
    window.addEventListener("keydown", keys);
    return () => {
      window.removeEventListener("hashchange", change);
      window.removeEventListener("keydown", keys);
    };
  }, []);
  useEffect(() => {
    if (
      session?.state &&
      !session.user.demo &&
      !session.state.workspace &&
      session.user.role === "owner" &&
      !modal
    )
      open("rename");
  }, [session?.user.workspaceId, session?.state?.workspace]);
  function mutate(type, b) {
    const pending = writeQueue.current.then(() => write(type, b));
    writeQueue.current = pending.catch(() => {});
    return pending;
  }
  useEffect(() => {
    if (session?.state && page.id && ["issues", "runs"].includes(page.view))
      M({ kind: page.view === "issues" ? "issue" : "run", id: page.id });
  }, [!!session?.state, page.view, page.id]);
  async function write(type, b) {
    writes.current++;
    epoch.current++;
    try {
      const res = await call(
        "/api/command",
        { ...b, type, requestId: crypto.randomUUID() },
        session.user.demo ? null : session.user.workspaceId,
      );
      S((s) => ({ ...s, state: res.state }));
      On(true);
      return res.result;
    } finally {
      writes.current--;
      epoch.current++;
    }
  }
  const view = page.view || (session?.user.demo ? "overview" : "issues");
  const data = session?.state,
    user = session?.user,
    mentions = data ? mentionsFor(data, user) : [],
    unread = mentions.filter((m) => m.unread),
    mailbox = data?.integrations.find(c => c.kind === "email"),
    channel = data?.channels.find((c) => c.id === page.id) || data?.channels[0],
    repo = data?.repos.find((r) => r.id === page.id);
  const activeSessions = data ? [...data.runs, ...data.chiefSessions].filter(activeRun) : [];
  const nextStep = user?.demo && Math.min(...activeSessions
    .filter((r) => r.sample && r.nextDemoStep)
    .map((r) => r.nextDemoStep));
  useEffect(() => {
    if (!Number.isFinite(nextStep)) return;
    // Timers only drive simulations. The server checks time and status again
    // inside the workspace transaction in case another tab advanced first.
    const timer = setTimeout(() => {
      mutate("demo.advance", {}).catch((e) => notify(e.message));
    }, Math.min(4200, Math.max(1000, nextStep - Date.now() + 100)));
    return () => clearTimeout(timer);
  }, [session, nextStep]);
  const unreadChannels = new Set(data?.messages.filter((m) =>
    !m.deleted && m.authorId !== user.id && m.at > (data.prefs.read[m.channel] || 0),
  ).map((m) => m.channel));
  const counts = new Map();
  for (const m of unread) counts.set(m.channel, (counts.get(m.channel) || 0) + 1);
  const conversation = (c) => (
    <button key={c.id}
      class={"nav-item channel-nav" +
        (activeChannelId === c.id ? " selected" : "") +
        (unreadChannels.has(c.id) ? " unread" : "")}
      aria-current={activeChannelId === c.id ? "page" : undefined}
      onClick={() => go("channel", c.id)}>
      {c.kind === "dm" ? <Avatar name={c.name} />
        : <I n={data.prefs.stars.includes(c.id) ? "star" : "hash"} size={15} />}
      <span class="conversation-label">{c.name}</span>
      {counts.has(c.id) && <em class="mention-count">@{counts.get(c.id)}</em>}
    </button>
  );
  const active = view === "repo" ? "repos" : view,
    activeChannelId = ["channel", "channels"].includes(view) ? channel?.id : null,
    editable = user?.role !== "viewer",
    admin = ["owner", "admin"].includes(user?.role);
  const title =
    view === "repo"
      ? repo?.name || "Repository"
      : view === "channel"
        ? (channel?.kind === "dm" ? "" : "#") + (channel?.name || "channel")
        : pages[view]?.[0] || "Mission control";
  // An Appearance link can preview a saved design without publishing it.
  const previewing = view === "appearance" && availableTheme(data?.branding, page.id);
  const brand = brandIdentity(
    previewing ? { ...data?.branding, theme: page.id } : data?.branding,
    user?.workspaceId,
  );
  useLayoutEffect(() => {
    if (!data) return;
    applyDocumentBrand(brand);
    document.title = title + " · " + brand.name;
  }, [!!data, title, brand.name, brand.theme, brand.mark, brand.accent, brand.revision]);
  const openEvent = (e) => {
    if (e.type === "git") go("repo", e.target);
    else if (e.type === "chat") {
      const parent = data.messages.find((m) => m.id === e.target)?.parent;
      open(
        "thread",
        data.messages.some((m) => m.id === parent) ? parent : e.target,
      );
    } else open(e.type === "agent" ? "run" : "issue", e.target);
  };
  const action = {
    overview: user?.demo ? ["Start demo run", "queue"] : ["New issue", "newIssue"],
    issues: ["New issue", "newIssue"],
    runs: [user?.demo ? "Start demo run" : "Queue run", "queue"],
    repos: ["New repository", "newRepo"],
    channels: ["New channel", "newChannel"],
    channel: ["New channel", "newChannel"],
    providers: ["Link provider", "linkProvider"],
  }[view];
  if (!session)
    return (
      <div class="boot">
        <img src={document.querySelector('link[rel="icon"]').getAttribute("href")} width="37" alt="" />
        <strong>{document.documentElement.dataset.brandName}</strong>
        {error ? (
          <>
            <p>{error}</p>
            <Button onClick={() => R(retry + 1)}>Retry</Button>
            <a href="/app">Open my workspaces</a>
            <a href={workspacePath("/login" + location.hash,
              new URLSearchParams(location.search).get("workspace"))}>Sign in</a>
          </>
        ) : (
          <span>Connecting to workspace…</span>
        )}
      </div>
    );
  if (!data) return <Workspaces user={user} call={call} />;
  return (
    <div class="shell">
      {mobile && (
        <button
          class="nav-scrim"
          aria-label="Close navigation"
          onClick={() => B(false)}
        />
      )}
      <aside inert={!!modal} class={"sidebar" + (mobile ? " mobile-open" : "")}>
        <a class="brand" href="#issues" title={brand.name} onClick={() => go("issues")}>
          <img src={brand.mark} alt="" width="33" height="33" />
          <strong>{brand.name}</strong>
        </a>
        <button class="workspace-switch" onClick={() => open("workspaces")}>
          <span class="workspace-glyph">
            <I n="boxes" size={19} />
          </span>
          <span>
            <strong>{data.workspace || "My workspace"}</strong>
            <small>
              {user.demo ? "Demo workspace" : user.role + " workspace"}
            </small>
          </span>
          <I n="swap" size={13} />
        </button>
        <button class="sidebar-search" onClick={() => open("search")}>
          <I n="search" size={15} />
          <span>Search anything</span>
          <kbd>⌘ K</kbd>
        </button>
        <div class="side-section app-nav">
          <span class="nav-label">Workspace</span>
          <nav>
            {nav.map(([id, name, icon]) => (
              <button
                class={"nav-item" + (id === active ? " active" : "")}
                onClick={() => go(id)}
                aria-current={id === active ? "page" : undefined}
              >
                <I n={icon} size={17} />
                <span>{name}</span>
                {id === "mentions" && unread.length > 0 && (
                  <em class="mention-count">{unread.length}</em>
                )}
                {id === "runs" && activeSessions.length > 0 && (
                  <em title="Running and queued">{activeSessions.length}</em>
                )}
              </button>
            ))}
            {mailbox && (
              <button class={"nav-item" + (active === "email" ? " active" : "")}
                aria-current={active === "email" ? "page" : undefined}
                onClick={() => go("email")}>
                <I n="mail" size={17} />
                <span>Email</span>
              </button>
            )}
          </nav>
        </div>
        {activeChannelId && (
          <nav class="chat-nav" aria-label="Conversations">
            <button class="nav-item" onClick={() => open("threads")}><I n="thread" size={16} />Threads</button>
            <button class="nav-item" onClick={() => open("later")}><I n="save" size={16} />Later
              {!!data.prefs.saved.length && <em>{data.prefs.saved.length}</em>}
            </button>
          </nav>
        )}
        <div class="side-section quickchannels">
          <div class="nav-label">
            <button class="channel-browser" title="Browse channels" onClick={() => open("browseChannels")}>Channels</button>
            {editable && (
              <button
                class="iconbtn"
                title="New channel"
                aria-label="Add channel"
                onClick={() => open("newChannel")}
              >
                <I n="plus" size={13} />
              </button>
            )}
          </div>
          <nav>
            {data.channels
              .filter((c) => c.kind !== "dm")
              .sort((a, b) => Number(data.prefs.stars.includes(b.id)) - Number(data.prefs.stars.includes(a.id)))
              .map(conversation)}
          </nav>
        </div>
        <div class="side-section dm-nav">
          <div class="nav-label">
            Direct messages
            <button
              class="iconbtn"
              aria-label="New direct message"
              title="New direct message"
              onClick={() => open("newDM")}
            >
              <I n="plus" size={13} />
            </button>
          </div>
          <nav>
            {data.channels.filter((c) => c.kind === "dm").map(conversation)}
            {!data.channels.some((c) => c.kind === "dm") && (
              <button class="nav-item start-dm" onClick={() => open("newDM")}>
                <I n="chat" size={14} />
                Start a conversation
              </button>
            )}
          </nav>
        </div>
        <div class="side-bottom">
          <button class={"nav-item" + (view === "appearance" ? " active" : "")}
            aria-current={view === "appearance" ? "page" : undefined}
            onClick={() => go("appearance")}>
            <I n="design" size={16} />
            Appearance
          </button>
          <button
            class={"nav-item" + (active === "integrations" ? " active" : "")}
            onClick={() => go("integrations")}
          >
            <I n="nodes" size={16} />
            Integrations
          </button>
          <button
            class={"nav-item" + (active === "providers" ? " active" : "")}
            onClick={() => go("providers")}
          >
            <I n="cable" size={16} />
            Providers
          </button>
          <button
            class="nav-item"
            onClick={() =>
              user.demo
                ? open("members")
                : location.assign(
                    "/settings/access?workspace=" + user.workspaceId,
                  )
            }
          >
            <I n="users" size={16} />
            Members & access
          </button>
          <div class="profile-line">
            <button
              class="profile"
              onClick={() =>
                user.demo ? open("account") : location.assign("/account?workspace=" + user.workspaceId)
              }
            >
              <span class="profile-avatar">
                {user.demo ? (
                  <I n="user" size={17} />
                ) : (
                  <Avatar name={user.name} />
                )}
              </span>
              <span>
                <strong>{user.demo ? "Demo operator" : user.name}</strong>
                <small>{user.demo ? "Sign in or join" : user.role}</small>
              </span>
              <I n="next" size={14} />
            </button>
          </div>
        </div>
      </aside>
      <div class="stage-shell" inert={!!modal}>
        <header class="topbar">
          <button
            class="iconbtn mobile-menu"
            aria-label="Open navigation"
            onClick={() => B(true)}
          >
            <I n="menu" />
          </button>
          <div class="mobile-brand">
            <img src={brand.mark} alt="" width="21" height="21" />
            <strong>{brand.name}</strong>
          </div>
          <div class="breadcrumbs">
            <I n="panel" size={15} />
            <span>Workspace</span>
            <em>/</em>
            <strong>{view === "overview" ? "Overview" : title}</strong>
          </div>
          <div class="top-status">
            <span class={"connection " + (online ? "" : "offline")}>
              <i />
              {online ? "System online" : "Reconnecting"}
            </span>
            <b />
            <Clock />
          </div>
        </header>
        <main
          class={
            "main" +
            (["channel", "channels"].includes(view) ? " chat-main" : "")
          }
          ref={scroller}
        >
          <div class="main-inner">
            {!["issues", "channel", "channels"].includes(view) && (
              <div class="page-heading">
                <div>
                  <div class="page-context">
                    <span />{" "}
                    {view === "overview"
                      ? user.demo ? data.workspace.toUpperCase() + " / DEMO WORKSPACE" : "OPERATIONS CONSOLE"
                      : (data.workspace || "Workspace").toUpperCase()}
                  </div>
                  <h1>{title}</h1>
                  <p>
                    {view === "repo"
                      ? repo?.description
                      : view === "channel"
                        ? channel.topic
                        : user.demo && view === "overview"
                          ? "Sample sessions and simulated model usage"
                          : pages[view]?.[1]}
                  </p>
                </div>
                <div class="page-actions">
                  {view === "overview" && (
                    <label class="time-select">
                      <I n="clock" size={14} />
                      <select
                        aria-label="Activity period"
                        value={hours}
                        onChange={(e) => H(Number(e.target.value))}
                      >
                        <option value="24">Last 24 hours</option>
                        <option value="6">Last 6 hours</option>
                        <option value="168">Last 7 days</option>
                      </select>
                      <I n="down" size={12} />
                    </label>
                  )}
                  {view === "repos" && (admin || user.demo) && (
                    <Button icon="github" onClick={() => open("github")}>
                      Import from GitHub
                    </Button>
                  )}
                  {action &&
                    (view === "providers" ? admin || user.demo : editable) && (
                      <Button
                        primary
                        icon={action[1] === "queue" ? "play" : "plus"}
                        onClick={() => open(action[1])}
                      >
                        {action[0]}
                      </Button>
                    )}
                </div>
              </div>
            )}
            {view === "overview" ? (
              <Overview {...{ data, hours, open, go, openEvent, user, online, mentions }} />
            ) : view === "mentions" ? (
              <Mentions {...{ data, user, mentions, go }} />
            ) : view === "templates" ? (
              <AgentTemplates {...{ data, user, open, go }} />
            ) : view === "appearance" ? (
              <Appearance previewId={page.id} {...{ data, user, mutate, notify, go }} />
            ) : view === "activity" ? (
              <Stream events={data.events} expanded {...{ openEvent, go }} />
            ) : view === "issues" ? (
              <IssueBoard
                {...{ data, user, open, go, mutate, notify, editable }}
              />
            ) : view === "runs" ? (
              <Runs
                key={user.workspaceId}
                {...{ data, open }}
                api={(path, body) => call(path, body, user.demo ? null : user.workspaceId)}
              />
            ) : view === "repos" ? (
              <Repos {...{ data, go }} />
            ) : view === "repo" ? (
              repo ? (
                <Repository
                  key={repo.id + ":" + page.detail}
                  initialBranch={page.detail}
                  go={go}
                  {...{ data, open, editable, user }}
                  api={(path) =>
                    call(path, undefined, user.demo ? null : user.workspaceId)
                  }
                  id={repo.id}
                />
              ) : (
                <Empty title="Repository not found" />
              )
            ) : view === "integrations" ? (
              <Integrations {...{ data, open, user, go, mailbox }} />
            ) : view === "email" ? (
              admin && !user.demo ? (
                <EmailPage key={user.workspaceId + ":" + (mailbox?.id || "")}
                  connection={mailbox} {...{ mutate, notify, go }}
                  api={(path, body) => call(path, body, user.workspaceId)} />
              ) : (
                <Empty icon="lock" title="Workspace admin access required">
                  {user.demo && <a href="/signup">Create a private workspace</a>}
                </Empty>
              )
            ) : view === "providers" ? (
              <Providers {...{ data, open, cliPlatform, user, mutate }} />
            ) : (
              <Chat
                key={channel.id}
                {...{
                  channel,
                  data,
                  user,
                  editable,
                  go,
                  open,
                  mutate,
                  notify,
                  detail: page.detail,
                  live: session.live,
                  api: (path) =>
                    call(path, undefined, user.demo ? null : user.workspaceId),
                }}
              />
            )}
          </div>
        </main>
      </div>
      {modal?.kind === "workspaces" && !user.demo ? (
        <Workspaces user={user} call={call} close={() => M(null)} />
      ) : modal && (
        <Dialog
          key={modal.kind + ":" + modal.id}
          modal={modal}
          close={() => {
            if (view === "issues" && page.id && modal.kind === "issue") return go("issues");
            if (view === "runs" && page.id) {
              if (history.state?.runOpener) return history.back();
              history.replaceState(null, "", "#runs");
              P(route());
            }
            M(null);
          }}
          {...{ open, go, data, user, mutate, notify, cliPlatform }}
          api={(path, body) => call(path, body, user.demo ? null : user.workspaceId)}
        />
      )}
      {toast && (
        <div class="toast" role="status">
          <I n="check" size={15} />
          {toast}
        </div>
      )}
    </div>
  );
}
render(<App />, document.getElementById("app"));
