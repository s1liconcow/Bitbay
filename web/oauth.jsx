import { useEffect, useState } from "preact/hooks";
import { Button } from "./ui.jsx";
import { Field, Form } from "./pages.jsx";

// The workspace tab keeps its form and selection. The provider tab never
// receives an opener reference, and the browser never receives a credential.
export function Authorize({ api, kind, onReady, label }) {
  const [attempt, setAttempt] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const name = kind === "github" ? "GitHub" : "Cloudflare";
  async function begin() {
    const popup = window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    setError("");
    setBusy(true);
    try {
      const data = await api("/api/oauth/start", { kind });
      if (popup) popup.location.replace(data.url);
      setAttempt({ ...data, popup });
    } catch (err) {
      popup?.close();
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!attempt) return;
    let live = true, timer;
    async function poll() {
      try {
        const result = await api("/api/oauth/status", { flow: attempt.flow, kind });
        if (!live) return;
        if (result.status === "failed") throw Error(result.error);
        if (result.status === "ready") {
          attempt.popup?.close();
          setAttempt(null);
          onReady({ flow: attempt.flow, accounts: result.accounts });
          return;
        }
        timer = setTimeout(poll, 1500);
      } catch (err) {
        if (live) {
          setAttempt(null);
          setError(err.message);
        }
      }
    }
    timer = setTimeout(poll, 1000);
    return () => { live = false; clearTimeout(timer); };
  }, [attempt]);
  return <div class="oauth-connect">
    {attempt ? <>
      <p role="status" class="note">Waiting for approval on {name}…</p>
      <div class="inline-actions">
        <a class="btn small" href={attempt.url} target="_blank" rel="noopener noreferrer">Open {name}</a>
        <Button type="button" onClick={() => { attempt.popup?.close(); setAttempt(null); }}>Cancel</Button>
      </div>
    </> : <Button type="button" icon={busy ? "load" : kind === "github" ? "github" : "cloud"}
      disabled={busy} onClick={begin}>{label || "Authorize " + name}</Button>}
    {error && <p class="form-error" role="alert">{error}</p>}
  </div>;
}

export function CloudflareConnect({ api, mutate, notify, open, modal }) {
  const [grant, approve] = useState(null);
  const reconnect = modal.connection;
  return <Form label={reconnect ? "Save access" : "Connect Cloudflare MCP"} icon="cloud" disabled={!grant}
    submit={async ({ accountId }) => {
      const result = await mutate(reconnect ? "integration.cloudflareReconnect" : "integration.connect", {
        kind: "cloudflare", id: reconnect, flow: grant.flow, accountId,
      });
      if (modal.repo) open("releaseSettings", modal.repo, { selectCloudflare: true });
      else open("connected", result.id);
      notify("Cloudflare connected.");
    }}>
    <p class="note">Approve Workers Scripts access on Cloudflare. Bitbay uses Cloudflare MCP to publish approved releases to your workers.dev subdomain.</p>
    {grant
      ? <Field label="Cloudflare account">
        <select name="accountId" required>
          {grant.accounts.map(a => <option value={a.id}>{a.name}</option>)}
        </select>
      </Field>
      : <Authorize api={api} kind="cloudflare" onReady={approve} />}
    {grant && <Button type="button" onClick={() => approve(null)}>Change authorization</Button>}
  </Form>;
}
