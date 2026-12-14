import { CloudflareConnect } from "./oauth.jsx";
import {
  TemplateEditor,
  TemplateProfile,
  DelegationForm,
} from "./templates.jsx";
import { templateHandle, templateRoster, workflowAgent, templateIcons } from "../public/templates.js";
import { projectRepos } from "../public/skills.js";
import { releaseRunner, rolloutLabel, rolloutPlan } from "../public/rollouts.js";
import { Delivery, Session } from "./delivery.jsx";
import { CliSetup } from "./cli-setup.jsx";
import { GitHubConnect, GitHubSync } from "./github.jsx";
import { agentDirectory, agentName } from "../public/team.js";
import { h } from "preact";
import { useState } from "preact/hooks";
import {
  I,
  Button,
  CopyButton as Copy,
  Modal,
  Avatar,
  AgentMark,
  Empty,
  ago,
} from "./ui.jsx";
import { workspaceQuery } from "./search.js";
import { NewIssue, IssueHeader } from "./issue-fields.jsx";
import { Form, Field, harnesses } from "./pages.jsx";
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
function Search({ data, go, open, editable, user, initialQuery }) {
  const [q, Q] = useState(initialQuery || ""), [index, select] = useState(0);
  const matches = workspaceQuery(q, data, user);
  const rows = [
    ...[
      ["overview", "Mission control", "overview"],
      ["channels", "Channels", "channels"],
      ["mentions", "Mentions", "at"],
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
    ...(editable ? [
      { name: "Create new issue", icon: "plus", group: "Actions", pick: () => open("newIssue") },
      { name: "New direct message", icon: "chat", group: "Actions", pick: () => open("newDM") },
    ] : []),
    { name: "Browse channels", icon: "hash", group: "Navigate", pick: () => open("browseChannels") },
    { name: "Threads", icon: "thread", group: "Navigate", pick: () => open("threads") },
    { name: "Saved for later", icon: "save", group: "Navigate", pick: () => open("later") },
    ...templateRoster(data).map((t) => ({
      name: t.name + " · @" + templateHandle(t),
      icon: workflowAgent(t)?.icon || templateIcons[t.kind],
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
      name: (c.kind === "dm" ? "" : "#") + c.name,
      icon: c.kind === "dm" ? "user" : "hash",
      group: c.kind === "dm" ? "Direct messages" : "Channels",
      pick: () => go("channel", c.id),
    })),
    ...data.repos.map((r) => ({
      name: r.name,
      icon: "git",
      group: "Repositories",
      pick: () => go("repo", r.id),
    })),
    ...data.messages.filter(m => !m.deleted).map((m) => ({
      name: m.author + " · " + (m.body || m.files?.map(f => f.name).join(" ") || "Shared file"),
      message: m,
      icon: "chat",
      group: data.channels.find(c => c.id === m.channel)?.name || "Messages",
      pick: () => open("thread", m.parent || m.id),
    })),
  ]
    .filter(matches)
    .slice(0, 50);
  const active = index < rows.length ? index : 0;
  return (
    <div class="dialog-body">
      <div class="palette-input">
        <I n="search" />
        <input
          data-focus
          placeholder="Search issues, messages, repositories…"
          aria-label="Search workspace"
          value={q}
          role="combobox" aria-expanded="true" aria-controls="workspace-results"
          aria-activedescendant={rows.length ? "result-" + active : undefined}
          onInput={e => {
            Q(e.target.value);
            select(0);
            document.getElementById("workspace-results").scrollTop = 0;
          }}
          onKeyDown={e => {
            if (e.isComposing || !rows.length) return;
            if (e.key === "Enter") { e.preventDefault(); rows[active].pick(); }
            if (["ArrowDown", "ArrowUp"].includes(e.key)) {
              e.preventDefault();
              const next = (active + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
              select(next);
              document.getElementById("result-" + next)?.scrollIntoView({ block: "nearest" });
            }
          }}
        />
      </div>
      {initialQuery && <p class="search-hint">Narrow results with from:me, has:file, has:reaction, is:pinned or is:thread</p>}
      <div class="palette-list" role="listbox" id="workspace-results" aria-label="Results">
        {rows.map((r, n) => (
          <button role="option" id={"result-" + n} aria-selected={n === active}
            onPointerMove={() => select(n)} onClick={r.pick}>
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
function ReleaseSettings({ data, repo, finish, open, selectCloudflare, selectApp }) {
  const connection = data.integrations.find((c) => c.kind === "cloudflare");
  const profiles = repo.skillLibrary ? [] : data.providers.flatMap(p =>
    (p.targets || []).filter(t => t.repo === repo.id).map(t => ({ ...t, runner: p })));
  const [target, setTarget] = useState(
    selectCloudflare || repo.cloudflare
      ? "cloudflare"
      : repo.rollout?.id || repo.deliveryProvider || "",
  );
  const profile = profiles.find(t => t.id === target);
  const cloudflare = target === "cloudflare";
  const [app, setApp] = useState(!!(selectApp || repo.cloudflare?.app));
  const canUse = key => !connection?.oauth || connection.appAccess?.[key];
  const unavailable = target && !profile && !cloudflare &&
    !data.providers.some(p => p.id === target && p.deployCapable);
  return (
    <Form
      label="Save release target"
      disabled={unavailable || (cloudflare && !connection)}
      submit={(b) =>
        finish(
          "repo.delivery",
          {
            repo: repo.id,
            ...(cloudflare
              ? { cloudflare: connection.id, directory: b.directory,
                  ...(app && { app: { sqlite: !!b.sqlite, objects: !!b.objects } }) }
              : profile ? { provider: profile.runner.id, rollout: profile.id } : { provider: target }),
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
          {unavailable && <option disabled value={target}>Previous target unavailable</option>}
          {!repo.skillLibrary && (
            <option value="cloudflare">Cloudflare MCP · Workers</option>
          )}
          {profiles.map(t => (
            <option value={t.id}>{rolloutLabel(t)} · {t.runner.name}</option>
          ))}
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
            <Field label="Runtime">
              <select value={app ? "app" : "static"} onChange={e => setApp(e.currentTarget.value === "app")}>
                <option value="static">Static site</option>
                <option value="app">Bitbay app · Worker + WebAssembly</option>
              </select>
            </Field>
            {app && <>
              <p class="note launch-note">
                Commit <code>.bitbay/worker.js</code> and any sibling <code>.wasm</code> files.
                Import <code>sqlite</code>, <code>objects</code> and <code>wasm</code> from <code>./bitbay.js</code> in your Worker.
              </p>
              <label class="check-line">
                <input type="checkbox" name="sqlite" disabled={!canUse("sqlite") && !repo.cloudflare?.app?.sqlite}
                  defaultChecked={!!repo.cloudflare?.app?.sqlite} />
                SQLite database (D1)
              </label>
              <label class="check-line">
                <input type="checkbox" name="objects" disabled={!canUse("objects") && !repo.cloudflare?.app?.objects}
                  defaultChecked={!!repo.cloudflare?.app?.objects} />
                Private object storage (R2)
              </label>
              {(!canUse("sqlite") || !canUse("objects")) && (
                <Button type="button" icon="cloud" onClick={() => open("integration", "cloudflare", {
                  connection: connection.id, appAccess: connection.appAccess, repo: repo.id, selectApp: true,
                })}>Reauthorize Cloudflare for storage</Button>
              )}
              <p class="note launch-note">
                Selected storage persists across releases. Cloudflare may charge for usage.
                {repo.appStorage && <> Resource name <code>{repo.appStorage}</code></>}
              </p>
            </>}
            <Field label={app ? "Public folder (optional)" : "Public folder"}>
              <input
                name="directory"
                required={!app}
                maxLength={160}
                defaultValue={repo.cloudflare?.directory ?? "public"}
                placeholder="public"
              />
            </Field>
            <p class="note launch-note">
              Choose a folder containing <code>index.html</code> or use <code>.</code> for the root.
              {app && " Leave blank for a Worker only."} Commit up to 2 MiB total.
            </p>
            <p class="note launch-note">
              Each approval, including LGTM in chat, will {app ? "run your Worker and publish any static files" : "publish these files"}
              {" "}on <strong>{connection.subdomain}.workers.dev</strong>.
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
      ) : profile ? (
        <div class="note launch-note">
          <p>{rolloutPlan(profile)}</p>
          <p>Each approval sends the reviewed release to <strong>{profile.runner.name}</strong>.
            {repo.latestRelease && " Open the issue to deploy the latest approved archive."}</p>
        </div>
      ) : (
        <p class="note">
          The registry publishes a versioned ZIP. Providers configured with
          deployment and impact commands can also ship to your deployment
          target.
        </p>
      )}
      {!repo.skillLibrary && !cloudflare && (
        <div>
          <p class="note">For AWS, Google Cloud, Azure, Vercel, Cloudflare, Fly.io, SSH or another MCP server, link a release runner with a target for <strong>{repo.id}</strong>.</p>
          <Button type="button" icon="link" onClick={() => open("linkProvider", null, { release: true })}>
            Link release runner
          </Button>
        </div>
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
      <GitHubConnect repo={m.id} branch={m.branch} {...{ data, integrationId, mutate, go, open, notify, api }} />
    );
  if (m.kind === "githubSync") {
    const connection = data.integrations?.find(c => c.kind === "github" && c.id === m.id);
    if (connection)
      body = <GitHubSync {...{ connection, data, isAdmin, mutate, go, finish, notify, api }} />;
  }
  if (m.kind === "integration" && m.id === "cloudflare") {
    body = user.demo ? (
      <Access why="Create a private workspace to launch sites through Cloudflare MCP." />
    ) : (
      isAdmin && <CloudflareConnect modal={m} {...{ api, mutate, open, notify }} />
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
                  ? "Choose a repository to configure a site or app."
                  : "An admin can enable launches for each repository."}
              </p>
              {isAdmin && <Button icon="cloud" onClick={() => open("integration", "cloudflare", { connection: c.id, appAccess: c.appAccess })}>
                Reauthorize Cloudflare
              </Button>}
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
                      {repo.cloudflare?.app ? "Bitbay app" : repo.cloudflare?.directory || "Set up launch"}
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
  if (m.kind === "search") body = <Search {...{ data, go, open, editable, user }} initialQuery={m.query} />;
  if (m.kind === "workspaces") body = <Access />;
  if (m.kind === "members" || m.kind === "account")
    body = (
      <Access why="Sign in to manage members, invitations and passkeys for your team." />
    );
  if (m.kind === "rename")
    body = (
      <Form
        label="Save workspace"
        submit={(b) => finish("workspace.rename", b, "Workspace named.")}
      >
        <Field label="Workspace name">
          <input
            data-focus
            name="name"
            defaultValue={data.workspace}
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
  if (m.kind === "releaseSettings" && isAdmin) {
    const repo = data.repos.find((r) => r.id === m.id);
    body = repo && <ReleaseSettings {...{ data, repo, finish, open }} selectCloudflare={m.selectCloudflare} selectApp={m.selectApp} />;
  }
  if (m.kind === "newIssue" && editable)
    body = <NewIssue modal={m} {...{ data, mutate, open, notify }} />;
  if (m.kind === "issue" && issue)
    body = (
      <div class="dialog-body">
        <IssueHeader {...{ issue, data, editable, mutate, notify, open }} />
        <Delivery
          initialRevise={!!m.revise}
          {...{ issue, data, user, mutate, open, go, notify, api }}
        />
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
          label={user.demo ? "Start demo run" : "Queue run"}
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
              ? "Simulate a QA review of the issue and its run history. The agent will mention you in the thread when it finishes. This uses sample data and leaves the code unchanged."
              : "An available local provider will claim this run and publish changes for review."}
          </p>
        </Form>
      );
  }
  if (m.kind === "run" && run)
    body = <Session key={run.id} {...{ run, data, user, go, mutate, notify, api }} />;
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
          {choices([...harnesses, releaseRunner], m.release ? releaseRunner : harnesses[0], "harness")}
        </Field>
        <p class="note">
          Choose Release runner for MCP or SSH deployments. Prepare a private{" "}
          <code>targets.json</code> with the{" "}
          <a href="/release-targets.md" target="_blank" rel="noopener">setup guide</a>.
          Credentials stay on the machine.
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
        {provider.targets?.map(t => <p class="note">{t.repo} → {rolloutLabel(t)}. {rolloutPlan(t)}</p>)}
        <p class="note">
          {provider.sample
            ? "Sample provider in the demo workspace."
            : provider.awaitingPairing
              ? "Waiting for setup. Creating a new command disables the previous one."
              : provider.seen
                ? "Last heartbeat " + ago(provider.seen) + "."
                : "Waiting for this machine to check in."}
        </p>
        {(provider.concurrency || provider.sessions?.length > 0) && (
          <section class="issue-delegates">
            <header>
              <h4>Running sessions</h4>
              <small>{provider.sessions.length}{provider.concurrency && " of " + provider.concurrency}</small>
            </header>
            {provider.sessions.map(({ run, thread, name }) => {
              const task = data.runs.find(r => r.id === run) || data.chiefSessions.find(r => r.id === run);
              const label = name || task?.template?.name || (task?.role ? agentName(task.role, data) : run);
              return (
                <button class="delegate-link" title={task?.prompt} onClick={() => run ? open("run", run) : open("thread", thread)}>
                  <span>{label}</span>
                  <small>{task?.issue || (task?.channel ? "#" + task.channel : "Open thread")}</small>
                </button>
              );
            })}
            {!provider.sample && (
              <p class="note">
                Bitbay CLI 0.2.6 defaults to four sessions. Choose a limit from 1 to 256
                when you restart, for example <code>bitbay provider start --concurrency 8</code>.
              </p>
            )}
          </section>
        )}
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
      title={m.kind === "queue" && user.demo ? "Start demo run" : names[m.kind] || "Details"}
      close={close}
      wide={!!pairing || [
        "run",
        "editFile",
        "search",
        "issue",
        "newIssue",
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
