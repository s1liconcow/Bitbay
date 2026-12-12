import { useEffect, useRef, useState } from "preact/hooks";
import { Button, CopyButton, Empty, I, Modal, Pill, ago } from "./ui.jsx";
import { Field, Form } from "./pages.jsx";

function status(message) {
  if (message.status === "pending" && Date.now() - message.at > 120000) return "unknown";
  return message.status;
}

const labels = { pending: "Sending", sent: "Sent", unknown: "Unconfirmed", failed: "Failed" };

function Compose({ mailbox, original, send, close }) {
  // Retain the key if the response is lost and the user submits again.
  const [requestId] = useState(() => crypto.randomUUID());
  const subject = original?.subject || "";
  return (
    <Modal title={original ? "Reply" : "New email"} close={close}>
      <Form label="Send email" icon="send"
        submit={values => send({ ...values, requestId, parent: original?.id })}
        secondary={<Button type="button" onClick={close}>Cancel</Button>}>
        <p class="note">From {mailbox.sender} · Replies go to {mailbox.address}</p>
        <Field label="To">
          <input type="email" name="to" required maxLength={254} placeholder="name@example.com"
            data-focus={!original || undefined} readOnly={!!original} defaultValue={original?.replyTo || ""} />
        </Field>
        {original && original.replyTo !== original.correspondent && (
          <p class="note">The reply address differs from the sender, {original.correspondent}.</p>
        )}
        <Field label="Subject">
          <input required name="subject" maxLength={250}
            defaultValue={original && !/^re:/i.test(subject) ? "Re: " + subject : subject} />
        </Field>
        <Field label="Message">
          <textarea name="body" required rows={9} maxLength={32000} data-focus={!!original || undefined}
            placeholder="Write your message…" />
        </Field>
      </Form>
    </Modal>
  );
}

function Letter({ message, back, reply }) {
  const incoming = message.folder === "inbox";
  const state = status(message);
  return (
    <article class="mail-letter" aria-label="Selected email">
      <div class="mail-tools">
        <Button icon="back" onClick={back}>Back</Button>
        {incoming ? <Button icon="reply" onClick={reply}>Reply</Button>
          : <Pill tone={state === "sent" ? "mint" : "amber"}>{labels[state]}</Pill>}
      </div>
      <h2>{message.subject}</h2>
      <div class="mail-details">
        <strong>{incoming ? "From " : "To "}<bdi>{message.correspondent}</bdi></strong>
        {incoming && message.replyTo !== message.correspondent &&
          <span>Reply to <bdi>{message.replyTo}</bdi></span>}
        {!incoming && <span>By {message.author}</span>}
        <time>{new Date(message.at).toLocaleString()}</time>
      </div>
      {state === "unknown" && <p class="note">Delivery could not be confirmed. Check with the recipient before resending.</p>}
      {state === "failed" && <p class="form-error">The mail provider rejected this message. Check the address and sending settings.</p>}
      <div class="mail-text" dir="auto">{message.body}</div>
    </article>
  );
}

export function EmailPage({ api, connection, mutate, notify, go }) {
  const [mailbox, setMailbox] = useState(null);
  const [folder, setFolder] = useState("inbox");
  const [pages, setPages] = useState([]);
  const [revision, refresh] = useState(0);
  const [error, setError] = useState("");
  const [selected, select] = useState(null);
  const [modal, show] = useState(null);
  const opening = useRef(0);
  const before = pages.at(-1) || 0;
  const reload = () => refresh(n => n + 1);

  useEffect(() => {
    let active = true, loading = false;
    async function load() {
      if (loading) return;
      loading = true;
      try {
        const result = await api("/api/email?folder=" + folder + "&before=" + before);
        if (active) {
          setMailbox(result);
          setError("");
          select(current => {
            const row = result.messages?.find(m => m.id === current?.id);
            return row ? { ...current, status: row.status } : current;
          });
        }
      } catch (e) {
        if (active) setError(e.message);
      } finally {
        loading = false;
      }
    }
    load();
    const timer = connection && setInterval(() => { if (!document.hidden) load(); }, 20000);
    return () => { active = false; clearInterval(timer); };
  }, [folder, before, revision]);

  function changePage(nextFolder, cursors = [], message = null) {
    opening.current++;
    setFolder(nextFolder);
    setPages(cursors);
    select(message);
    setMailbox(m => ({ ...m, messages: [], next: null }));
    reload();
  }
  async function open(id) {
    const token = ++opening.current;
    try {
      const message = await api("/api/email", { action: "open", id, connection: connection.id });
      if (token !== opening.current) return;
      select(message);
      reload();
    } catch (e) {
      if (token === opening.current) setError(e.message);
    }
  }
  async function send(values) {
    const message = await api("/api/email", { action: "send", ...values, connection: connection.id });
    show(null);
    changePage("sent", [], message);
    if (message.status === "sent") notify("Email sent.");
  }
  const problem = error && <div class="mail-tools" role="alert">
    <p class="form-error">{error}</p><Button icon="refresh" onClick={reload}>Retry</Button>
  </div>;
  const disconnect = modal === "disconnect" && (
    <Modal title="Disconnect email?" close={() => show(null)}>
      <Form label="Disconnect email" icon="unplug"
        secondary={<Button type="button" onClick={() => show(null)}>Cancel</Button>}
        submit={async () => {
          await mutate("integration.disconnect", { id: connection.id });
          notify("Email disconnected.");
          go("integrations");
        }}>
        <p class="note">New email will be rejected. Reconnecting the same address restores your message history.</p>
      </Form>
    </Modal>
  );
  if (!mailbox) return problem || <Empty icon="mail" title="Loading email…" />;
  if (!connection || !mailbox.connected) {
    return (
      <section class="panel mail-setup">
        {problem}
        <span class="event-icon amber"><I n="mail" size={22} /></span>
        <h2>{connection ? "Mailbox unavailable" : "Connect email"}</h2>
        {connection ? (
          <>
            <p>The assigned address has changed. Disconnect this mailbox before connecting a new address.</p>
            <Button icon="unplug" onClick={() => show("disconnect")}>Disconnect</Button>
            {disconnect}
          </>
        ) : mailbox.address ? (
          <Form label="Connect mailbox" icon="link" submit={async () => {
            await mutate("integration.connect", { kind: "email" });
            notify("Email connected.");
          }}>
            <p>Receive email at <strong>{mailbox.address}</strong> and send from <strong>{mailbox.sender}</strong>. Replies return to this inbox.</p>
            <p>Owners and admins can read and send plain text. Attachments are omitted. Incoming messages stay out of chat and agent memory.</p>
          </Form>
        ) : (
          <p>Ask the Bitbay host to assign an address to this workspace and route it to the Email Worker.</p>
        )}
      </section>
    );
  }
  return (
    <section class="panel mailbox">
      <div class="mail-tools mail-header">
        <div class="mail-address">
          <I n="mail" size={18} />
          <strong>{mailbox.address}</strong>
          <CopyButton value={mailbox.address} description="Copy inbox address" />
        </div>
        <div class="mail-buttons">
          <Button icon="refresh" aria-label="Refresh email" title="Refresh email" onClick={reload} />
          <Button icon="unplug" title="Disconnect email" aria-label="Disconnect email" onClick={() => show("disconnect")} />
          <Button primary icon="plus" onClick={() => show("compose")}>Compose</Button>
        </div>
      </div>
      {problem}
      <div class={"mail-body" + (selected ? " reading" : "")}>
        <div class="mail-list">
          <div class="mail-tabs">
            <button aria-pressed={folder === "inbox"} onClick={() => changePage("inbox")}>
              <I n="inbox" />Inbox {mailbox.unread > 0 && <b>{mailbox.unread}</b>}
            </button>
            <button aria-pressed={folder === "sent"} onClick={() => changePage("sent")}>
              <I n="send" />Sent
            </button>
          </div>
          {mailbox.messages.map(m => (
            <button key={m.id} class={"mail-row" + (m.unread ? " unread" : "")}
              aria-pressed={selected?.id === m.id} onClick={() => open(m.id)}>
              <span><bdi>{m.correspondent}</bdi><time>{ago(m.at)}</time></span>
              <strong>{!!m.unread && <i aria-label="Unread" />}{m.subject}</strong>
              <small>{folder === "sent" && status(m) !== "sent" && <b>{labels[status(m)]} · </b>}{m.preview}</small>
            </button>
          ))}
          {!mailbox.messages.length && <Empty icon={folder === "inbox" ? "inbox" : "send"}
            title={folder === "inbox" ? "Your inbox is empty" : "No sent email yet"} />}
          {(before > 0 || mailbox.next) && (
            <div class="mail-tools">
              <Button disabled={!before} onClick={() => changePage(folder, pages.slice(0, -1))}>Newer</Button>
              <Button disabled={!mailbox.next} onClick={() => changePage(folder, [...pages, mailbox.next])}>Older</Button>
            </div>
          )}
        </div>
        {selected ? (
          <Letter message={selected} back={() => select(null)} reply={() => show("reply")} />
        ) : (
          <Empty icon="mail" title="Select an email">
            {folder === "inbox" ? "Share the inbox address above to receive messages." : "Choose a message to see its sending status."}
          </Empty>
        )}
      </div>
      {disconnect}
      {(modal === "compose" || modal === "reply") &&
        <Compose mailbox={mailbox} original={modal === "reply" ? selected : null} send={send} close={() => show(null)} />}
    </section>
  );
}
