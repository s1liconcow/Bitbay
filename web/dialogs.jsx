import {
  TemplateEditor,
  TemplateProfile,
  DelegationForm,
} from "./templates.jsx";
import { templateRoster } from "../public/templates.js";
import { projectRepos } from "../public/skills.js";
import { Delivery, Session } from "./delivery.jsx";
import { CliSetup } from "./cli-setup.jsx";
import { GitHubConnect, GitHubSync } from "./github.jsx";
import { agentDirectory } from "../public/team.js";
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import {
  I,
  Button,
  CopyButton as Copy,
  Modal,
  Avatar,
  AgentMark,
  Empty,
  Pill,
  Priority,
  ago,
  fmtTime,
} from "./ui.jsx";
import { boardLabels, laneFor } from "../public/workflow.js";
import { Form, Field, Diff, stages, priorities, harnesses } from "./pages.jsx";
const names = {
  template: "Agent template",
  editTemplate: "Edit agent template",
  copyTemplate: "Duplicate agent template",
  delegate: "Delegate work",
  integration: "Connect an integration",
  github: "Connect GitHub",
  githubSync: "GitHub sync",
  connected: "Integration details",
  newIssue: "New issue",
  newDM: "New direct message",
  browseChannels: "Browse channels",
  threads: "Threads",
  later: "Saved for later",
  issue: "Issue details",
  newChannel: "New channel",
  newRepo: "New repository",
  queue: "Queue agent run",
  run: "Agent session",
  releaseSettings: "Release target",
  thread: "Message thread",
  linkProvider: "Link a local provider",
  provider: "Provider details",
  clone: "Git access",
  editFile: "Commit a file",
  workspaces: "Workspaces",
  rename: "Name your workspace",
  search: "Command palette",
  account: "Workspace access",
  newWorkspace: "Create workspace",
  members: "Workspace members",
};
function SlackSetup() {
  return (
    <details class="sl-setup">
      <summary>Slack app setup</summary>
      <p>
        Grant the bot <code>chat:write</code>, <code>channels:read</code>,{" "}
        <code>channels:history</code>, <code>users:read</code>,{" "}
        <code>users:read.email</code>, <code>app_mentions:read</code>,{" "}
        <code>reactions:read/write</code>, <code>pins:read/write</code> and{" "}
        <code>files:read</code> and <code>files:write</code>. Read/write denotes
        both Slack scopes. For explicitly mapped private channels also add{" "}
        <code>groups:read</code> and <code>groups:history</code>.
      </p>
      <p>
        Subscribe to <code>message.channels</code>, <code>app_mention</code>,{" "}
        <code>reaction_added</code>, <code>reaction_removed</code>,{" "}
        <code>pin_added</code> and <code>pin_removed</code>. Include{" "}
        <code>message.groups</code> for private channels. A mapped channel is
        visible to this workspace.
      </p>
      <p>
        Messages and replies sync from connection time. For older public or
        private channel threads, add a user token with channel history access in
        Integration details. Workspace members can mention the app in Slack
        using their verified workspace email.
      </p>
    </details>
  );
}
function Access({ why }) {
  return (
    <div class="access-box">
      <span class="event-icon mint">
        <I n="shield" size={22} />
      </span>
      <h3>Your private workspace</h3>
      <p>
        {why ||
          "Create a workspace to invite teammates, connect local providers and keep your engineering history."}
      </p>
      <div class="actions">
        <a class="btn primary" href="/signup">
          Create workspace <I n="right" size={14} />
        </a>
        <a class="btn" href="/login">
          Sign in
        </a>
      </div>
    </div>
  );
}
function WorkspaceList({ api, user, go, open, accessApi }) {
  const [items, S] = useState(null),
    [error, E] = useState("");
  useEffect(() => {
    if (!user.demo)
      api("/api/workspaces")
        .then((x) => S(x.workspaces))
        .catch((e) => E(e.message));
  }, []);
  if (user.demo) return <Access />;
  return (
    <div class="dialog-body">
      <div class="list">
        {(items || []).map((w) => (
          <button
            onClick={async () => {
              try {
                await accessApi("/api/workspaces/select", { id: w.id });
                location.assign("/?workspace=" + w.id);
              } catch (e) {
                E(e.message);
              }
            }}
          >
            <I n="boxes" />
            <span>{w.name || "Untitled workspace"}</span>
            <Pill>{w.role}</Pill>
            {w.id === user.workspaceId && <I n="check" />}
          </button>
        ))}
      </div>
      <div class="actions">
        <Button icon="plus" onClick={() => open("newWorkspace")}>
          Create workspace
        </Button>
      </div>
      {error && <p class="form-error">{error}</p>}
    </div>
  );
}
function Search({ data, go, open }) {
  const [q, Q] = useState("");
  const rows = [
    ...[
      ["overview", "Mission control", "overview"],
      ["channels", "Channels", "channels"],
      ["issues", "Issue board", "columns"],
      ["runs", "Agent runs", "terminal"],
      ["templates", "Agent templates", "users"],
      ["repos", "Repositories", "git"],
      ["providers", "Providers", "cable"],
      ["integrations", "Integrations", "nodes"],
      ...(data.integrations?.some(c => c.kind === "email") ? [["email", "Email", "mail"]] : []),
    ].map(([id, name, icon]) => ({
      name,
      icon,
      group: "Navigate",
      pick: () => go(id),
    })),
    ...templateRoster(data).map((t) => ({
      name: t.name,
      icon: "users",
      group: "Agent templates",
      pick: () => open("template", t.id),
    })),
    ...data.issues.map((i) => ({
      name: i.id + " · " + i.title,
      icon: "issue",
      group: "Issues",
      pick: () => open("issue", i.id),
    })),
    ...data.channels.map((c) => ({
      name: "#" + c.name,
      icon: "hash",
      group: "Channels",
      pick: () => go("channel", c.id),
    })),
    ...data.repos.map((r) => ({
      name: r.name,
      icon: "git",
      group: "Repositories",
      pick: () => go("repo", r.id),
    })),
    ...data.messages.map((m) => ({
      name: m.author + " · " + m.body,
      icon: "chat",
      group: "Messages",
      pick: () => open("thread", m.parent || m.id),
    })),
  ]
    .filter((r) => r.name.toLowerCase().includes(q.toLowerCase()))
    .slice(0, 14);
  return (
    <div class="dialog-body">
      <div class="palette-input">
        <I n="search" />
        <input
          data-focus
          placeholder="Search issues, messages, repositories…"
          aria-label="Search workspace"
          value={q}
          onInput={(e) => Q(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && rows[0]?.pick()}
        />
      </div>
      <div class="palette-list">
        {rows.map((r) => (
          <button onClick={r.pick}>
            <I n={r.icon} />
            <span>{r.name}</span>
            <small>{r.group}</small>
          </button>
        ))}
        {!rows.length && <Empty icon="search" title="No results" />}
      </div>
    </div>
  );
}
function ReleaseSettings({ data, repo, finish, open, selectCloudflare }) {
  const connection = data.integrations.find((c) => c.kind === "cloudflare");
  const [target, setTarget] = useState(
    selectCloudflare || repo.cloudflare
      ? "cloudflare"
      : repo.deliveryProvider || "",
  );
  const cloudflare = target === "cloudflare";
  return (
    <Form
      label="Save release target"
      disabled={cloudflare && !connection}
      submit={(b) =>
        finish(
          "repo.delivery",
          {
            repo: repo.id,
            ...(cloudflare
              ? { cloudflare: connection.id, directory: b.directory }
              : { provider: target }),
          },
          "Release target updated.",
        )
      }
    >
      <Field label={"Ship approved releases from " + repo.name + " to"}>
        <select
          value={target}
          onChange={(e) => setTarget(e.currentTarget.value)}
        >
          <option value="">Workspace release registry</option>
          {!repo.skillLibrary && (
            <option value="cloudflare">Cloudflare MCP · Workers</option>
          )}
          {data.providers
            .filter((p) => p.deployCapable)
            .map((p) => (
              <option value={p.id}>{p.name}</option>
            ))}
        </select>
      </Field>
      {cloudflare ? (
        connection ? (
          <>
            <Field label="Public folder">
              <input
                name="directory"
                required
                maxLength={160}
                defaultValue={repo.cloudflare?.directory || "public"}
                placeholder="public"
              />
            </Field>
            <p class="note launch-note">
              Choose a committed folder with an index.html, such as{" "}
              <code>public</code> or <code>dist</code>. Use <code>.</code> for a
              site at the repository root. Bitbay publishes up to 2 MiB of
              static web files. Build the site before committing.
            </p>
            <p class="note launch-note">
              Each approval, including LGTM in chat, will make these files
              public on <strong>{connection.subdomain}.workers.dev</strong>.
              Keep credentials and private files out of this folder.
              {repo.latestRelease &&
                " To launch an existing release, open its issue after saving."}
            </p>
          </>
        ) : (
          <div>
            <p class="note">
              Connect a Cloudflare account to publish this repository.
            </p>
            <Button
              type="button"
              icon="link"
              onClick={() =>
                open("integration", "cloudflare", { repo: repo.id })
              }
            >
              Connect Cloudflare MCP
            </Button>
          </div>
        )
      ) : (
        <p class="note">
          The registry publishes a versioned ZIP. Providers configured with
          deployment and impact commands can also ship to your deployment
          target.
        </p>
      )}
    </Form>
  );
}

export function Dialog({
  modal: m,
  cliPlatform,
  close,
  open,
  go,
  data,
  user,
  api,
  mutate,
  accessApi,
  notify,
}) {
  const [token, K] = useState(""),
    [pairing, setPairing] = useState(null),
    [error, E] = useState(""),
    [integrationId] = useState(() => crypto.randomUUID());
  const editable = user.role !== "viewer";
  const isAdmin = ["owner", "admin"].includes(user.role);
  const finish = async (type, b, msg) => {
    const r = await mutate(type, b);
    close();
    notify(msg);
    return r;
  };
  const act = async (fn) => {
    try {
      E("");
      await fn();
    } catch (e) {
      E(e.message);
    }
  };
  const issue = data.issues.find((x) => x.id === m.id),
    run =
      data.runs.find((x) => x.id === m.id) ||
      data.chiefSessions?.find((x) => x.id === m.id),
    provider = data.providers.find((x) => x.id === m.id),
    message = data.messages.find((x) => x.id === m.id);
  const choices = (options, initial, name) => (
    <select name={name} defaultValue={initial}>
      {options.map((x) => (
        <option value={x} selected={x === initial}>
          {x}
        </option>
      ))}
    </select>
  );
  let body;
  const template = templateRoster(data).find((t) => t.id === m.id);
  if (m.kind === "template" && template)
    body = <TemplateProfile {...{ template, data, user, open }} />;
  if (
    ["editTemplate", "copyTemplate"].includes(m.kind) &&
    (isAdmin || user.demo)
  )
    body = (
      <TemplateEditor
        key={m.kind + (m.id || "")}
        duplicate={m.kind === "copyTemplate"}
        {...{ template, data, mutate, open, notify }}
      />
    );
  if (m.kind === "delegate" && editable)
    body = (
      <DelegationForm
        initialIssue={issue}
        {...{ data, mutate, open, notify }}
      />
    );
  if (m.kind === "github")
    body = user.demo ? (
      <Access why="Create a private workspace to import, pull and push GitHub repositories." />
    ) : (
      <GitHubConnect repo={m.id} branch={m.branch} {...{ data, integrationId, mutate, go, open, notify }} />
    );
  if (m.kind === "githubSync") {
    const connection = data.integrations?.find(c => c.kind === "github" && c.id === m.id);
    if (connection)
      body = <GitHubSync {...{ connection, data, isAdmin, mutate, go, finish, notify }} />;
  }
  if (m.kind === "integration" && m.id === "cloudflare") {
    body = user.demo ? (
      <Access why="Create a private workspace to launch sites through Cloudflare MCP." />
    ) : (
      isAdmin && (
        <Form
          label="Connect Cloudflare MCP"
          icon="cloud"
          submit={async (b) => {
            const result = await mutate("integration.connect", {
              ...b,
              kind: "cloudflare",
            });
            if (m.repo)
              open("releaseSettings", m.repo, { selectCloudflare: true });
            else open("connected", result.id);
            notify("Cloudflare connected.");
          }}
        >
          <p class="note">
            Set up a workers.dev subdomain in Workers &amp; Pages. Create an{" "}
            <a
              class="external-link"
              href="https://dash.cloudflare.com/profile/api-tokens"
              target="_blank"
              rel="noopener noreferrer"
            >
              API token <I n="up" size={12} />
            </a>{" "}
            with Workers Scripts edit access for this account only.
          </p>
          <Field label="Cloudflare account ID">
            <input
              data-focus
              name="accountId"
              required
              pattern="[0-9a-fA-F]{32}"
              placeholder="32 hexadecimal characters"
              autoComplete="off"
            />
          </Field>
          <Field label="Cloudflare API token">
            <input
              type="password"
              name="secret"
              minLength={16}
              maxLength={500}
              required
              autoComplete="off"
            />
          </Field>
          <p class="note">
            Bitbay encrypts the token and uses it only with Cloudflare’s
            official MCP server. Choose which repositories can launch after
            connecting.
          </p>
        </Form>
      )
    );
  } else if (m.kind === "integration") {
    const slack = m.id === "slack",
      name = slack ? "Slack" : "Linear",
      url =
        location.origin +
        "/hooks/" +
        m.id +
        "/" +
        user.workspaceId +
        "/" +
        integrationId;
    body = user.demo ? (
      <Access
        why={"Create a private workspace to connect your " + name + " events."}
      />
    ) : (
      <Form
        label={"Connect " + name}
        icon="link"
        submit={async (b) => {
          await finish(
            "integration.connect",
            { ...b, kind: m.id, integrationId },
            name + " integration connected.",
          );
        }}
      >
        <div>
          <h3>{name} webhook URL</h3>
          <code class="secret-code">{url}</code>
          <Copy value={url} label="Copy webhook URL" />
        </div>
        <p class="note">
          {slack
            ? "Install your workspace Slack app, invite it to the channel and use this URL for Event Subscriptions. See the Slack app setup below for scopes and events."
            : "In Linear Settings → API → Webhooks, create a webhook for Issues with this URL. Copy its signing secret here."}
        </p>
        {slack && (
          <>
            <Field label="Slack workspace ID">
              <input
                data-focus
                name="team"
                placeholder="T0123456789"
                required
              />
            </Field>
            <div class="field-grid">
              <Field label="Slack channel ID">
                <input
                  name="remoteChannel"
                  placeholder="C0123456789"
                  required
                />
              </Field>
              <Field label="Workspace channel">
                {choices(
                  data.channels.filter((c) => c.kind !== "dm").map((c) => c.id),
                  data.channels[0].id,
                  "channel",
                )}
              </Field>
            </div>
            <Field label="Bot token">
              <input
                name="botToken"
                type="password"
                required
                autoComplete="off"
                placeholder="xoxb-…"
              />
            </Field>
            <label class="check-line">
              <input name="autoJoin" type="checkbox" defaultChecked />
              Map all public Slack channels the app has joined.
            </label>
            <SlackSetup />
          </>
        )}
        <Field label="Signing secret">
          <input
            name="secret"
            type="password"
            autoComplete="off"
            required
            minLength="16"
            maxLength="200"
          />
        </Field>
      </Form>
    );
  }
  if (m.kind === "connected") {
    const c = data.integrations.find((x) => x.id === m.id);
    if (c) {
      const url =
        location.origin +
        "/hooks/" +
        c.kind +
        "/" +
        user.workspaceId +
        "/" +
        c.id;
      body = (
        <div class="dialog-body">
          <h3>{c.name}</h3>
          {c.kind === "cloudflare" ? (
            <>
              <p class="note launch-note">
                Connected to <strong>{c.subdomain}.workers.dev</strong>.{" "}
                {isAdmin
                  ? "Choose a repository to set its public folder."
                  : "An admin can enable launches for each repository."}
              </p>
              {isAdmin &&
                projectRepos(data).map((repo) => (
                  <button
                    class="commit-row"
                    key={repo.id}
                    onClick={() =>
                      open("releaseSettings", repo.id, {
                        selectCloudflare: true,
                      })
                    }
                  >
                    <I n="git" />
                    <span class="grow">{repo.name}</span>
                    <small>
                      {repo.cloudflare?.directory || "Set up launch"}
                    </small>
                    <I n="next" size={14} />
                  </button>
                ))}
              {isAdmin && !projectRepos(data).length && (
                <Button icon="plus" onClick={() => open("newRepo")}>
                  Create repository
                </Button>
              )}
              {isAdmin && (
                <p class="note">
                  Disconnecting removes Cloudflare release targets. Published
                  sites stay online until you disable them in Cloudflare.
                </p>
              )}
            </>
          ) : (
            <>
              <p class="note">
                {c.lastEvent
                  ? "Last event " + ago(c.lastEvent)
                  : "Waiting for the first signed event."}
              </p>
              <code class="secret-code">{url}</code>
              <Copy value={url} label="Copy webhook URL" />
            </>
          )}
          {c.kind === "slack" && (
            <>
              {data.deliveries
                .filter((j) => j.connection === c.id)
                .slice(-4)
                .map((j) => (
                  <p class="form-error">
                    {j.op} · {j.error}
                  </p>
                ))}
              <p class="note">
                {c.twoWay ? "Two-way sync enabled" : "Incoming events enabled"}{" "}
                · #
                {data.channels.find((ch) => ch.id === c.channel)?.name ||
                  c.channel}
              </p>
              {isAdmin && (
                <>
                  <Form
                    label={
                      c.twoWay
                        ? "Update Slack credentials"
                        : "Enable two-way sync"
                    }
                    submit={async (b) => {
                      await mutate("integration.slackBot", { ...b, id: c.id });
                      notify("Slack credentials updated.");
                    }}
                  >
                    <Field label="Bot token">
                      <input
                        name="botToken"
                        type="password"
                        autoComplete="off"
                        required
                        placeholder="xoxb-…"
                      />
                    </Field>
                    <Field label="History user token (optional)">
                      <input
                        name="historyToken"
                        type="password"
                        autoComplete="off"
                        placeholder="xoxp-…"
                      />
                    </Field>
                    <label class="check-line">
                      <input
                        name="autoJoin"
                        type="checkbox"
                        defaultChecked={!!c.autoJoin}
                      />
                      Map additional public channels where the Slack app
                      participates.
                    </label>
                  </Form>
                  <details class="sl-setup">
                    <summary>Agent mentions in Slack</summary>
                    <p>
                      Members can type @developer, @security, @design, @qa or
                      @release. For Slack’s native mention picker, map an
                      existing Slack bot user or user group to each agent. The
                      installed workspace bot addresses the chief.
                    </p>
                    <Form
                      label="Save agent mentions"
                      submit={(b) =>
                        mutate("integration.slackAgents", {
                          id: c.id,
                          agentIds: b,
                        }).then(() => notify("Agent mentions saved."))
                      }
                    >
                      {agentDirectory(data.providers, templateRoster(data))
                        .filter((a) => a.id !== "chief")
                        .map((a) => (
                          <Field label={"@" + a.handle}>
                            <input
                              name={a.id}
                              defaultValue={c.agentIds?.[a.id] || ""}
                              placeholder="Slack bot user or user group ID"
                            />
                          </Field>
                        ))}
                    </Form>
                  </details>
                  <SlackSetup />
                  {c.twoWay && (
                    <Form
                      label="Import Slack history"
                      submit={(b) =>
                        finish(
                          "integration.slackHistory",
                          { ...b, id: c.id },
                          "History import queued.",
                        )
                      }
                    >
                      <Field label="Mapped channel">
                        {choices(
                          [c.channel, ...(c.links || []).map((l) => l.channel)],
                          c.channel,
                          "channel",
                        )}
                      </Field>
                    </Form>
                  )}
                </>
              )}
            </>
          )}
          {isAdmin && (
            <div class="actions">
              <Button
                onClick={() =>
                  act(() =>
                    finish(
                      "integration.disconnect",
                      { id: c.id },
                      "Integration disconnected.",
                    ),
                  )
                }
              >
                Disconnect
              </Button>
            </div>
          )}
        </div>
      );
    }
  }
  if (m.kind === "search") body = <Search {...{ data, go, open }} />;
  if (m.kind === "workspaces")
    body = <WorkspaceList {...{ api, user, go, open, accessApi }} />;
  if (m.kind === "members" || m.kind === "account")
    body = (
      <Access why="Sign in to manage members, invitations and passkeys for your team." />
    );
  if (m.kind === "rename" || m.kind === "newWorkspace")
    body = (
      <Form
        label={m.kind === "rename" ? "Save workspace" : "Create workspace"}
        submit={async (b) => {
          if (m.kind === "newWorkspace") {
            const w = await accessApi("/api/workspaces", {
              operationId: crypto.randomUUID(),
            });
            await accessApi(
              "/api/command",
              {
                type: "workspace.rename",
                name: b.name,
                requestId: crypto.randomUUID(),
              },
              w.workspaceId,
            );
            location.assign("/?workspace=" + w.workspaceId);
          } else await finish("workspace.rename", b, "Workspace named.");
        }}
      >
        <Field label="Workspace name">
          <input
            data-focus
            name="name"
            defaultValue={m.kind === "rename" ? data.workspace : ""}
            required
            maxLength={60}
            placeholder="Engineering team"
          />
        </Field>
      </Form>
    );
  if (m.kind === "browseChannels")
    body = (
      <div class="dialog-body">
        <div class="list">
          {data.channels
            .filter((c) => c.kind !== "dm")
            .map((c) => (
              <button onClick={() => go("channel", c.id)}>
                <I n="hash" />
                <div>
                  <strong>{c.name}</strong>
                  <p>{c.topic}</p>
                </div>
                <I n="next" size={13} />
              </button>
            ))}
        </div>
        {editable && (
          <Button icon="plus" onClick={() => open("newChannel")}>
            New channel
          </Button>
        )}
      </div>
    );
  if (m.kind === "newDM")
    body = (
      <div class="dialog-body">
        <div class="list">
          {data.people.map((p) => (
            <button
              onClick={() =>
                act(async () => {
                  const r = await mutate("dm.open", { person: p.id });
                  go("channel", r.id);
                })
              }
            >
              <Avatar name={p.name} />
              <span>
                {p.name}
                {p.id === user.id ? " (you)" : ""}
              </span>
              <small>{p.role}</small>
            </button>
          ))}
        </div>
      </div>
    );
  if (["threads", "later"].includes(m.kind)) {
    const rows =
      m.kind === "later"
        ? data.messages.filter(
            (x) => !x.deleted && data.prefs.saved.includes(x.id),
          )
        : data.messages.filter(
            (x) =>
              !x.parent &&
              (x.chiefThread ||
                data.messages.some(
                  (r) =>
                    r.parent === x.id &&
                    (r.authorId === user.id || x.authorId === user.id),
                )),
          );
    body = (
      <div class="dialog-body">
        <div class="list">
          {rows
            .sort((a, b) => b.at - a.at)
            .map((x) => (
              <button
                onClick={() => go("channel", x.channel, x.parent || x.id)}
              >
                <I n={m.kind === "later" ? "save" : "thread"} />
                <div>
                  <small>
                    {data.channels.find((c) => c.id === x.channel)?.name} ·{" "}
                    {x.author}
                  </small>
                  <p>{x.body.slice(0, 130) || "Shared file"}</p>
                </div>
              </button>
            ))}
          {!rows.length && (
            <Empty
              title={
                m.kind === "later"
                  ? "No saved messages yet"
                  : "No followed threads yet"
              }
            />
          )}
        </div>
      </div>
    );
  }
  const laneChoices = (value, done = false) => (
    <select name="lane" defaultValue={value}>
      {data.lanes.map((l) => (
        <option value={l.id} selected={value === l.id}>
          {l.name}
        </option>
      ))}
      {done && (
        <option value="__done" selected={value === "__done"}>
          Done
        </option>
      )}
    </select>
  );
  if (m.kind === "releaseSettings" && isAdmin) {
    const repo = data.repos.find((r) => r.id === m.id);
    body = repo && <ReleaseSettings {...{ data, repo, finish, open }} selectCloudflare={m.selectCloudflare} />;
  }
  if (m.kind === "newIssue")
    body = (
      <Form
        label="Create issue"
        icon="plus"
        submit={async (b) => {
          const r = await mutate("issue.create", {
            ...b,
            source: m.source?.id,
          });
          open("issue", r.id);
          notify(r.id + " created.");
        }}
      >
        {m.source && (
          <blockquote>
            {m.source.author} · #{m.source.channel}
            <p>{m.source.body}</p>
          </blockquote>
        )}
        <Field label="Title">
          <input
            name="title"
            data-focus
            required
            maxLength={160}
            defaultValue={m.source?.body.slice(0, 150) || ""}
            placeholder="What needs to change?"
          />
        </Field>
        <label class="check-line">
          <input type="checkbox" name="automate" defaultChecked={!!m.source} />
          Start agent delivery
        </label>
        <Field label="Description">
          <textarea
            name="description"
            rows="4"
            maxLength={6000}
            defaultValue={m.source?.body || ""}
            placeholder="Context and acceptance criteria"
          />
        </Field>
        <div class="field-grid">
          <Field label="Workflow step">
            {laneChoices(m.lane || data.lanes[0].id)}
          </Field>
          <Field label="Priority">
            {choices(priorities, "Medium", "priority")}
          </Field>
        </div>
        <div class="field-grid">
          <Field label="Label">
            {choices(["", ...boardLabels], "", "label")}
          </Field>
          <Field label="Assignee">
            <input name="assignee" maxLength={70} placeholder="Unassigned" />
          </Field>
        </div>
      </Form>
    );
  if (m.kind === "issue" && issue)
    body = (
      <div class="dialog-body">
        <div class="detail-top">
          <span class="mono mint">{issue.id}</span>
          <Priority value={issue.priority} />
        </div>
        <h3 class="detail-title">{issue.title}</h3>
        <p class="prose">{issue.description || "No description provided."}</p>
        <Delivery
          initialRevise={!!m.revise}
          {...{ issue, data, user, mutate, open, go, notify, api }}
        />
        <section class="issue-delegates">
          <header>
            <h4>Delegated sessions</h4>
            {editable && (
              <Button icon="play" onClick={() => open("delegate", issue.id)}>
                Delegate work
              </Button>
            )}
          </header>
          {data.runs
            .filter((r) => r.issue === issue.id && r.role === "delegate")
            .map((r) => (
              <button class="delegate-link" onClick={() => open("run", r.id)}>
                <span>{r.template.name}</span>
                <small>{r.status}</small>
              </button>
            ))}
        </section>
        {issue.external?.url && (
          <a
            class="btn"
            href={issue.external.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open {issue.external.identifier} in Linear <I n="up" size={13} />
          </a>
        )}
        {issue.source && (
          <Button
            icon="chat"
            onClick={() =>
              open(
                "thread",
                data.messages.find((m) => m.id === issue.source)?.parent ||
                  issue.source,
              )
            }
          >
            Source message
          </Button>
        )}
        {editable ? (
          <Form
            label="Save changes"
            secondary={
              <button
                type="button"
                class="btn"
                onClick={() => open("queue", issue.id)}
              >
                <I n="play" size={14} />
                Queue run
              </button>
            }
            submit={(b) =>
              finish(
                "issue.update",
                {
                  id: issue.id,
                  ...b,
                  ...(b.lane === "__done"
                    ? { lane: undefined, stage: "Done" }
                    : {}),
                },
                "Issue updated.",
              )
            }
          >
            <div class="field-grid">
              <Field label="Workflow step">
                {laneChoices(
                  issue.stage === "Done"
                    ? "__done"
                    : laneFor(issue, data.lanes).id,
                  true,
                )}
              </Field>
              <Field label="Priority">
                {choices(priorities, issue.priority, "priority")}
              </Field>
            </div>
            <Field label="Label">
              {choices(["", ...boardLabels], issue.label || "", "label")}
            </Field>
            <Field label="Assignee">
              <input
                name="assignee"
                defaultValue={issue.assignee}
                maxLength={70}
                placeholder="Unassigned"
              />
            </Field>
          </Form>
        ) : (
          <Pill>{issue.stage}</Pill>
        )}
        {data.runs.some((r) => r.issue === issue.id) && (
          <div class="linked">
            <h4>Linked runs</h4>
            {data.runs
              .filter((r) => r.issue === issue.id)
              .map((r) => (
                <button onClick={() => open("run", r.id)}>
                  <I n="terminal" size={14} />
                  {r.harness}
                  <Pill>{r.status}</Pill>
                  <I n="next" size={13} />
                </button>
              ))}
          </div>
        )}
      </div>
    );
  if (m.kind === "newChannel" || m.kind === "newRepo") {
    const repo = m.kind === "newRepo";
    body = (
      <Form
        label={repo ? "Create repository" : "Create channel"}
        icon="plus"
        submit={async (b) => {
          const r = await mutate(repo ? "repo.create" : "channel.create", b);
          go(repo ? "repo" : "channel", r.id);
          notify(repo ? "Repository created." : "Channel created.");
        }}
      >
        <Field label={repo ? "Repository name" : "Channel name"}>
          <input
            name="name"
            data-focus
            required
            pattern="[a-z0-9][a-z0-9-]*"
            maxLength={60}
            placeholder={repo ? "service-api" : "engineering"}
          />
        </Field>
        <Field label={repo ? "Description" : "Topic"}>
          <input
            name={repo ? "description" : "topic"}
            maxLength={200}
            placeholder="Optional"
          />
        </Field>
      </Form>
    );
  }
  if (m.kind === "queue") {
    const projects = projectRepos(data);
    if (!data.issues.length || !projects.length)
      body = (
        <div class="dialog-body">
          <Empty
            title={
              !data.issues.length
                ? "Create an issue first"
                : "Create a repository first"
            }
          >
            A run links an issue to code in a repository.
          </Empty>
          <Button
            primary
            onClick={() => open(!data.issues.length ? "newIssue" : "newRepo")}
          >
            {!data.issues.length ? "New issue" : "New repository"}
          </Button>
        </div>
      );
    else
      body = (
        <Form
          label="Queue run"
          icon="play"
          submit={async (b) => {
            const r = await mutate("run.queue", b);
            open("run", r.id);
            notify("Run queued.");
          }}
        >
          <Field label="Issue">
            <select name="issue" defaultValue={m.id || data.issues[0]?.id}>
              {data.issues.map((i) => (
                <option value={i.id}>
                  {i.id} · {i.title}
                </option>
              ))}
            </select>
          </Field>
          <div class="field-grid">
            <Field label="Repository">
              {choices(
                projects.map((r) => r.id),
                projects[0]?.id,
                "repo",
              )}
            </Field>
            <Field label="Harness">
              {choices(harnesses, harnesses[0], "harness")}
            </Field>
          </div>
          <Field label="Run instructions">
            <textarea
              name="prompt"
              rows="3"
              placeholder="Additional context for the agent"
              maxLength={5000}
            />
          </Field>
          <p class="note">
            {user.demo
              ? "The demo can queue tasks. Link a provider in a private workspace to execute them."
              : "An available local provider will claim this run and publish changes for review."}
          </p>
        </Form>
      );
  }
  if (m.kind === "run" && run)
    body = (
      <div class="dialog-body">
        <div class="detail-top">
          <span class="mono subtle">{run.id}</span>
          <Pill tone="violet">{run.status}</Pill>
        </div>
        <h3 class="detail-title">
          {data.issues.find((i) => i.id === run.issue)?.title}
        </h3>
        <div class="meta-line">
          <span>
            <I n="cpu" />
            {run.harness}
          </span>
          <button onClick={() => go("repo", run.repo)}>
            <I n="git" />
            {run.repo}
          </button>
          <button onClick={() => open("issue", run.issue)}>
            <I n="issue" />
            {run.issue}
          </button>
        </div>
        {run.summary && <p class="prose">{run.summary}</p>}
        <h4>Run trace</h4>
        <div class="trace">
          {run.log.map((l) => (
            <p>
              <time>{fmtTime(l.at)}</time>
              <span>{l.text}</span>
            </p>
          ))}
        </div>
        {run.status === "Review" && (
          <>
            <h4>Changes for review</h4>
            <Diff {...{ api }} repo={run.repo} branch={run.branch} />
          </>
        )}
        {editable && (
          <div class="actions">
            {["Queued", "Running"].includes(run.status) && (
              <Button
                onClick={() =>
                  act(() =>
                    finish("run.cancel", { id: run.id }, "Run cancelled."),
                  )
                }
              >
                Cancel run
              </Button>
            )}
            {run.status === "Review" && (
              <Button
                primary
                icon="merge"
                onClick={() =>
                  act(() =>
                    finish(
                      "run.merge",
                      { id: run.id },
                      "Changes merged to main.",
                    ),
                  )
                }
              >
                Merge to main
              </Button>
            )}
          </div>
        )}
      </div>
    );
  if (
    m.kind === "run" &&
    run &&
    (run.role || run.streamed ||
      (!run.sample && ["Queued", "Running", "Paused"].includes(run.status)))
  )
    body = <Session {...{ run, data, user, open, go, mutate, notify, api }} />;
  const issuePairing = async (b) => setPairing(await mutate("provider.pair", b));
  if (m.kind === "linkProvider")
    body = user.demo ? (
      <Access why="Local providers execute work from your private workspace. Create one to pair Codex CLI, Claude Code or Ollama." />
    ) : (
      <Form
        label="Create setup command"
        icon="link"
        submit={issuePairing}
      >
        <Field label="Provider name">
          <input
            data-focus
            name="name"
            required
            placeholder="Studio workstation"
            maxLength={60}
          />
        </Field>
        <Field label="Local harness">
          {choices(harnesses, harnesses[0], "harness")}
        </Field>
        <p class="note">
          Your machine polls for work. Model credentials stay on that machine.
        </p>
      </Form>
    );
  if (m.kind === "provider" && provider)
    body = (
      <div class="dialog-body">
        <AgentMark harness={provider.harness} />
        <h3 class="detail-title">{provider.name}</h3>
        <p>
          {provider.harness} · {provider.machine || "Awaiting first connection"}
        </p>
        <p class="note">
          {provider.sample
            ? "Sample provider in the demo workspace."
            : provider.awaitingPairing
              ? "Waiting for setup. Creating a new command disables the previous one."
              : provider.seen
                ? "Last heartbeat " + ago(provider.seen) + "."
                : "Waiting for this machine to check in."}
        </p>
        {isAdmin && provider.awaitingPairing && (
          <Button primary icon="link" onClick={() => act(() => issuePairing({ id: provider.id }))}>
            Create new setup command
          </Button>
        )}
        {!provider.sample && isAdmin && (
          <Button
            onClick={() =>
              act(() =>
                finish(
                  "provider.revoke",
                  { id: provider.id },
                  "Provider revoked.",
                ),
              )
            }
          >
            Revoke provider
          </Button>
        )}
        {provider.sample && (
          <Button icon="link" onClick={() => open("linkProvider")}>
            Link your provider
          </Button>
        )}
      </div>
    );
  if (pairing && (m.kind === "linkProvider" || m.kind === "provider"))
    body = (
      <CliSetup
        platform={cliPlatform}
        pairing={pairing}
        provider={data.providers.find((p) => p.id === pairing.id)}
        renew={() => act(() => issuePairing({ id: pairing.id }))}
      />
    );
  if (m.kind === "clone") {
    const url =
      location.origin + "/git/" + user.workspaceId + "/" + m.id + ".git";
    body = (
      <div class="dialog-body">
        <p class="note">
          Use the repository URL with a Git client. Enter <code>bitbay</code>{" "}
          as the username and the access token as the password.
        </p>
        <pre class="codebox">git clone {url}</pre>
        <Copy value={"git clone " + url} label="Copy clone command" />
        <h4>Repository access token</h4>
        {token ? (
          <>
            <code class="secret-code">{token}</code>
            <Copy value={token} label="Copy token" />
          </>
        ) : (
          <Button
            icon="link"
            onClick={() =>
              act(async () =>
                K((await mutate("repo.key", { repo: m.id })).token),
              )
            }
          >
            Generate token
          </Button>
        )}
        <p class="note">
          Valid for {user.demo ? "this demo session, up to 24 hours" : "7 days"}
          . Generating a new token replaces your previous token for this
          repository.
        </p>
      </div>
    );
  }
  if (m.kind === "editFile")
    body = (
      <Form
        label="Commit change"
        icon="commit"
        submit={(b) =>
          finish(
            "git.edit",
            { ...b, repo: m.id, branch: m.v.branch, base: m.v.head },
            "Change committed to " + m.v.branch + ".",
          )
        }
      >
        <Field label="File path">
          <input
            data-focus
            name="path"
            required
            defaultValue={m.path}
            maxLength={240}
          />
        </Field>
        <Field label="File content">
          <textarea
            class="editor"
            name="content"
            rows="10"
            defaultValue={m.content}
          />
        </Field>
        <Field label="Commit message">
          <input
            name="message"
            required
            maxLength={200}
            placeholder="Describe the change"
          />
        </Field>
      </Form>
    );
  return (
    <Modal
      title={names[m.kind] || "Details"}
      close={close}
      wide={!!pairing || [
        "run",
        "editFile",
        "search",
        "copyTemplate",
        "editTemplate",
      ].includes(m.kind)}
    >
      {body || <Empty title="Item is unavailable" />}
      {error && (
        <p class="form-error padded" role="alert">
          {error}
        </p>
      )}
    </Modal>
  );
}
