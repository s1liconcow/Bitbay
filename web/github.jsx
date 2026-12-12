import { useState } from "preact/hooks";
import { Field, Form } from "./pages.jsx";
import { I, Button, ago } from "./ui.jsx";

function TokenField({ optional = false }) {
  return (
    <Field label={"GitHub personal access token" + (optional ? " (optional)" : "")}>
      <input
        name="token"
        type="password"
        autoComplete="off"
        required={!optional}
        maxLength={500}
        placeholder="github_pat_…"
      />
      <small class="note">
        Public pulls need no token. For private repositories or pushes, use a{" "}
        <a
          class="external-link"
          href="https://github.com/settings/personal-access-tokens/new"
          target="_blank"
          rel="noopener noreferrer"
        >
          fine-grained token <I n="up" size={12} />
        </a>{" "}
        for this repository. Grant Contents read access for pulls or read and write for pushes.
        Bitbay encrypts the token for workspace admins to use.
      </small>
    </Field>
  );
}

function suggestedName(remote) {
  return remote
    .trim()
    .replace(/\/$/, "")
    .split("/")
    .pop()
    .replace(/\.git$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export function GitHubConnect({ data, repo, branch, integrationId, mutate, go, open, notify }) {
  const [selected, select] = useState(repo || "");
  const [remote, setRemote] = useState("");
  const [name, setName] = useState(null);
  const [local, setLocal] = useState(branch || "main");
  const branches = Object.keys(data.repos.find((r) => r.id === selected)?.refs || {});
  if (!branches.length) branches.push("main");
  const linked = data.integrations?.some(
    (c) => c.kind === "github" && c.repo === selected && c.localBranch === local,
  );
  return (
    <Form
      label={selected ? "Link repository" : "Import repository"}
      icon={selected ? "link" : "arrowdown"}
      disabled={linked}
      submit={async (values) => {
        const result = await mutate("integration.connect", {
          ...values,
          integrationId,
          kind: "github",
        });
        if (selected) {
          open("githubSync", result.id);
          notify("Repository linked. Choose a sync direction.");
        } else {
          go("repo", result.repo);
          notify("Imported GitHub history into " + result.repo + ".");
        }
      }}
    >
      <Field label="GitHub repository">
        <input
          required
          data-focus
          name="remote"
          value={remote}
          onInput={(e) => setRemote(e.target.value)}
          maxLength={180}
          placeholder="owner/repository or https://github.com/owner/repository"
        />
      </Field>
      <Field label="GitHub branch">
        <input name="branch" placeholder="Use the default branch" maxLength={240} />
      </Field>
      <Field label="Bitbay repository">
        <select
          name="repo"
          value={selected}
          onChange={(e) => {
            select(e.target.value);
            setLocal("main");
          }}
        >
          <option value="">Import as a new repository</option>
          {data.repos.map((r) => (
            <option value={r.id}>Link to {r.name}</option>
          ))}
        </select>
      </Field>
      {selected ? (
        <Field label="Bitbay branch">
          <select name="localBranch" value={local} onChange={(e) => setLocal(e.target.value)}>
            {branches
              .filter((b) => !b.startsWith("runs/"))
              .map((b) => (
                <option value={b}>{b}</option>
              ))}
          </select>
        </Field>
      ) : (
        <Field label="New Bitbay repository name">
          <input
            name="name"
            required
            pattern="[a-z0-9][a-z0-9-]*"
            maxLength={60}
            value={name ?? suggestedName(remote)}
            onInput={(e) => setName(e.target.value)}
            placeholder="service-api"
          />
        </Field>
      )}
      {linked ? (
        <p class="form-error">This Bitbay branch already has a GitHub connection.</p>
      ) : (
        <p class="note">
          {selected
            ? "Linking leaves both histories intact. For a first push, use an empty GitHub repository or a new branch."
            : "Imports this branch and its history into main. Everyone in this workspace will have read access."}
        </p>
      )}
      <TokenField optional />
    </Form>
  );
}

export function GitHubSync({ connection: c, data, isAdmin, mutate, finish, go, notify }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState("");
  const [editing, setEditing] = useState(false);
  const head = data.repos.find((r) => r.id === c.repo).refs[c.localBranch];
  const run = async (action, fn) => {
    if (busy) return;
    setBusy(action);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy("");
      setConfirm("");
    }
  };
  const sync = (push) =>
    run(push ? "push" : "pull", async () => {
      const result = await mutate(push ? "integration.githubPush" : "integration.githubPull", {
        id: c.id,
        head: push ? confirm : head,
      });
      notify(
        result.changed
          ? (push ? "Pushed " : "Pulled ") + result.head.slice(0, 7) + "."
          : "Both branches are up to date.",
      );
    });
  return (
    <div class="dialog-body github-sync">
      <div class="github-refs">
        <button onClick={() => go("repo", c.repo, c.localBranch)}>
          <I n="git" />
          <span>
            <strong>{c.repo}</strong>
            <small>Bitbay · {c.localBranch}</small>
          </span>
          <code>{head.slice(0, 7)}</code>
        </button>
        <a href={"https://github.com/" + c.remote} target="_blank" rel="noopener noreferrer">
          <I n="github" />
          <span>
            <strong>
              {c.remote} <I n="up" size={12} />
            </strong>
            <small>GitHub · {c.branch}</small>
          </span>
          <code>{c.head?.slice(0, 7) || "New branch"}</code>
        </a>
      </div>
      <p class="note">
        {c.lastEvent
          ? (c.direction === "push" ? "Last push " : "Last pull ") + ago(c.lastEvent) + ". "
          : "Linked " + ago(c.created) + ". "}
        GitHub shows the last known commit. Each sync checks for new changes.
      </p>
      {isAdmin ? (
        <>
          {confirm ? (
            <div class="github-confirm">
              <p class="note">
                Push <code>{confirm.slice(0, 7)}</code> and its history to{" "}
                <strong>{c.remote}</strong> on <code>{c.branch}</code>? Anyone with access to that
                GitHub repository will be able to read the commits.
              </p>
              <div class="actions">
                <Button disabled={!!busy} onClick={() => setConfirm("")}>
                  Cancel
                </Button>
                <Button
                  primary
                  icon={busy ? "load" : "arrowup"}
                  disabled={!!busy}
                  onClick={() => sync(true)}
                >
                  {busy ? "Pushing…" : "Confirm push"}
                </Button>
              </div>
            </div>
          ) : (
            <div class="github-actions">
              <Button
                primary
                icon={busy === "pull" ? "load" : "arrowdown"}
                disabled={!!busy || editing}
                onClick={() => sync(false)}
              >
                {busy === "pull" ? "Pulling…" : "Pull from GitHub"}
              </Button>
              <Button
                icon="arrowup"
                disabled={!c.hasToken || !!busy || editing}
                onClick={() => {
                  setConfirm(head);
                  setError("");
                }}
              >
                Push to GitHub
              </Button>
            </div>
          )}
          {error && (
            <p class="form-error" role="alert">
              {error}
            </p>
          )}
          {!confirm && (
            <>
              {!c.hasToken && !editing && <p class="note">Add a token to enable pushes.</p>}
              {editing ? (
                <Form
                  label="Save token"
                  secondary={
                    <Button type="button" onClick={() => setEditing(false)}>
                      Cancel
                    </Button>
                  }
                  submit={async ({ token }) => {
                    await mutate("integration.githubToken", { token, id: c.id });
                    setEditing(false);
                    notify("GitHub token saved.");
                  }}
                >
                  <TokenField />
                </Form>
              ) : (
                <div class="github-settings">
                  <Button
                    disabled={!!busy}
                    onClick={() => {
                      setEditing(true);
                      setError("");
                    }}
                  >
                    {c.hasToken ? "Replace token" : "Add token"}
                  </Button>
                  <Button
                    icon="unplug"
                    disabled={!!busy}
                    onClick={() =>
                      run("disconnect", () =>
                        finish(
                          "integration.disconnect",
                          { id: c.id },
                          "Disconnected GitHub. Both repositories are intact.",
                        ),
                      )
                    }
                  >
                    Disconnect
                  </Button>
                </div>
              )}
            </>
          )}
        </>
      ) : (
        <p class="note">Workspace owners and admins can push and pull commits.</p>
      )}
    </div>
  );
}
