import { useEffect, useState } from "preact/hooks";
import { Button, I, Modal, Pill } from "./ui.jsx";
import { Field, Form } from "./pages.jsx";
import { workspacePath } from "../public/permissions.js";

const label = (workspace) => workspace.name || "Untitled workspace";
const titles = {
  create: "Create workspace",
  archive: "Archive workspace",
  restore: "Restore workspace",
  delete: "Delete workspace",
};

function WorkspaceAction({ action, workspace, cancel, submit }) {
  const [confirmation, setConfirmation] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const title = titles[action],
    name = workspace && label(workspace);
  const confirmName = action === "archive" || action === "delete";
  return (
    <Modal title={title} close={() => !submitting && cancel()}>
      <Form
        label={title}
        icon={action === "delete" ? "warn" : "check"}
        disabled={confirmName && confirmation !== name}
        secondary={
          <Button type="button" disabled={submitting} onClick={cancel}>
            Cancel
          </Button>
        }
        submit={async (values) => {
          setSubmitting(true);
          try {
            await submit(values);
          } finally {
            setSubmitting(false);
          }
        }}
      >
        {action === "create" ? (
          <Field label="Workspace name">
            <input
              data-focus
              name="name"
              required
              maxLength={60}
              placeholder="Engineering team"
            />
          </Field>
        ) : (
          <div class="workspace-warning" data-action={action}>
            <strong>{name}</strong>
            <p class="note">
              {action === "archive" &&
                "Everyone will lose access. Pending invitations will expire and new work will stop. Owners can restore or delete this workspace under Archived."}
              {action === "restore" &&
                "Members will regain access with their previous roles. Integrations and queued work can resume. Old invitations will stay expired."}
              {action === "delete" &&
                "Everyone will permanently lose access. No owner can restore this workspace in Bitbay. Stored data and backups may remain."}
            </p>
            {action !== "restore" && (
              <p class="note">Sites already published will stay online.</p>
            )}
          </div>
        )}
        {confirmName && (
          <Field label="Type the workspace name to confirm">
            <input
              data-focus
              name="confirmation"
              required
              autoComplete="off"
              spellcheck={false}
              disabled={submitting}
              value={confirmation}
              onInput={(e) => setConfirmation(e.currentTarget.value)}
            />
          </Field>
        )}
      </Form>
    </Modal>
  );
}

export function Workspaces({ user, call, close }) {
  const [list, setList] = useState(null),
    [pending, setPending] = useState(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  function load() {
    setError("");
    call("/api/workspaces", undefined, null)
      .then(setList)
      .catch((e) => setError(e.message));
  }
  useEffect(load, []);
  async function select(id) {
    try {
      await call("/api/workspaces/select", { id }, null);
      location.assign(workspacePath("/app", id));
    } catch (e) {
      setError(e.message);
    }
  }
  async function submit(values) {
    const { action, workspace } = pending;
    if (action === "create") {
      const { workspaceId } = await call(
        "/api/workspaces",
        { operationId: pending.operationId },
        null,
      );
      await call(
        "/api/command",
        {
          type: "workspace.rename",
          name: values.name,
          requestId: crypto.randomUUID(),
        },
        workspaceId,
      );
      location.assign(workspacePath("/app", workspaceId));
      return;
    }
    const { id, archivedAt } = workspace;
    const result = await call("/api/workspaces/" + action, { ...values, id, archivedAt }, id);
    if (action === "restore" || id === user.workspaceId) {
      location.replace(workspacePath("/app", result.workspaceId));
      return;
    }
    setPending(null);
    setNotice(action === "archive" ? "Workspace archived." : "Workspace deleted.");
    setList(null);
    load();
  }
  if (pending)
    return (
      <WorkspaceAction
        {...pending}
        submit={submit}
        cancel={() => {
          setPending(null);
          load();
        }}
      />
    );
  const body = (
    <div class="dialog-body workspace-list">
      {notice && <p role="status">{notice}</p>}
      {!list && !error && <p>Loading workspaces…</p>}
      {list?.workspaces.length === 0 && <p>You have no active workspaces.</p>}
      {list?.workspaces.map((w) => (
        <div class="workspace-row" key={w.id}>
          <button
            class="workspace-choice"
            onClick={() => select(w.id)}
            aria-current={w.id === user.workspaceId ? "true" : undefined}
          >
            <I n={w.id === user.workspaceId ? "check" : "boxes"} />
            <span>{label(w)}</span>
            <Pill>{w.role}</Pill>
          </button>
          {w.role === "owner" && (
            <Button
              aria-label={"Archive " + label(w)}
              onClick={() => setPending({ action: "archive", workspace: w })}
            >
              Archive
            </Button>
          )}
        </div>
      ))}
      {list?.archived?.length > 0 && <h4>Archived</h4>}
      {list?.archived?.map((w) => (
        <div class="workspace-row" key={w.id}>
          <div class="workspace-choice">
            <I n="history" />
            <span>{label(w)}</span>
          </div>
          <Button
            aria-label={"Restore " + label(w)}
            onClick={() => setPending({ action: "restore", workspace: w })}
          >
            Restore
          </Button>
          <Button
            class="btn workspace-delete"
            aria-label={"Delete " + label(w)}
            onClick={() => setPending({ action: "delete", workspace: w })}
          >
            Delete
          </Button>
        </div>
      ))}
      {error && (
        <p class="form-error" role="alert">
          {error} <button onClick={load}>Retry</button>
        </p>
      )}
      <div class="actions">
        <Button
          primary
          icon="plus"
          onClick={() => setPending({ action: "create", operationId: crypto.randomUUID() })}
        >
          Create workspace
        </Button>
      </div>
    </div>
  );
  if (close)
    return (
      <Modal title="Workspaces" close={close}>
        {body}
      </Modal>
    );
  return (
    <main class="workspace-home">
      <section class="modal">
        <header>
          <h2>Workspaces</h2>
          <a class="btn" href="/account">
            Your account
          </a>
        </header>
        {body}
      </section>
    </main>
  );
}
