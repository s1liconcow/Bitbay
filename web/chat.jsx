import { templateRoster } from "../public/templates.js";
import { agentDirectory, agentName, phaseNames, team } from "../public/team.js";
import { h } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { I, Avatar, Button, Modal, Empty } from "./ui.jsx";
import { Field, Form } from "./pages.jsx";
import { ChiefMark } from "./board.jsx";

const emoji = {
  lgtm: "✅",
  thumbsup: "👍",
  "+1": "👍",
  eyes: "👀",
  raised_hands: "🙌",
  heart: "❤️",
  tada: "🎉",
  white_check_mark: "✅",
  rocket: "🚀",
  thinking_face: "🤔",
  wave: "👋",
  smile: "😄",
  fire: "🔥",
  pray: "🙏",
  clap: "👏",
  sparkles: "✨",
  thumbsdown: "👎",
  bug: "🐛",
  gear: "⚙️",
  ship: "🚢",
  100: "💯",
};
const time = (t) =>
  new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const day = (t) =>
  new Date(t).toLocaleDateString([], {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(new Date(t).getFullYear() !== new Date().getFullYear()
      ? { year: "numeric" }
      : {}),
  });
const sizeLabel = (n) =>
  n > 1048576
    ? (n / 1048576).toFixed(1) + " MB"
    : Math.max(1, Math.round(n / 1024)) + " KB";
function fileUrl(f, user) {
  return (
    f.url ||
    "/api/files/" +
      encodeURIComponent(f.id) +
      (user.demo ? "" : "?workspace=" + encodeURIComponent(user.workspaceId))
  );
}
function inline(str, data, message) {
  const token =
    /(<https?:\/\/[^>\s|]+(?:\|[^>]+)?>|https?:\/\/[^\s<>]+|<@[A-Z0-9]+>|<!subteam\^[A-Z0-9]+(?:\|[^>]+)?>|<#[A-Z0-9]+\|[^>]+>|\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~|:[a-z0-9_+-]+:|@(?:chief(?:[ -]of[ -]staff)?|cos)\b)/gi;
  return str.split(token).map((v, i) => {
    if (!i || i % 2 === 0) {
      const names = [
        ...data.people.map((p) => p.name),
        ...agentDirectory(data.providers, templateRoster(data)).map(
          (a) => a.handle,
        ),
      ].sort((a, b) => b.length - a.length);
      const escaped = names.map((n) =>
        Array.from(n)
          .map((c) => ("^$.*+?()[]{}|\\".includes(c) ? "\\" + c : c))
          .join(""),
      );
      const raw = v
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&");
      return !escaped.length
        ? raw
        : raw
            .split(
              new RegExp(
                "(@(?:" + escaped.join("|") + "))(?=$|[^a-z0-9_-])",
                "ig",
              ),
            )
            .map((t, n) => (n % 2 ? <span class="mention">{t}</span> : t));
    }
    if (/^<?https?:/i.test(v)) {
      const bracket = v.startsWith("<"),
        pair = bracket ? v.slice(1, -1).split("|") : [v];
      return (
        <a href={pair[0]} target="_blank" rel="noopener noreferrer">
          {pair[1] || pair[0]}
        </a>
      );
    }
    if (v.startsWith("<#"))
      return <span class="mention">#{v.split("|")[1].slice(0, -1)}</span>;
    if (v.startsWith("<@") || v.startsWith("<!subteam^")) {
      const id = v.slice(v.startsWith("<@") ? 2 : 9, -1).split("|")[0];
      const integration = data.integrations.find(
        (c) => c.id === message.slack?.connection,
      );
      const agent = Object.entries(integration?.agentIds || {}).find(
        ([, remote]) => remote === id,
      )?.[0];
      const name =
        integration?.botUser === id
          ? agentName("chief", data)
          : agent
            ? agentDirectory(data.providers, templateRoster(data)).find(
                (a) => a.id === agent,
              )?.name
            : message.slackMentionNames?.[id] ||
              data.messages.find(
                (m) =>
                  m.slack?.connection === integration?.id &&
                  m.authorId === "slack:" + id,
              )?.author;
      return (
        <span class="mention">
          @{name || v.slice(0, -1).split("|")[1] || id}
        </span>
      );
    }
    if (v[0] === "@") return <span class="mention">{v}</span>;
    if (v[0] === ":") return emoji[v.slice(1, -1)] || v;
    if (v[0] === "*") return <strong>{v.replace(/^\*+|\*+$/g, "")}</strong>;
    if (v[0] === "_") return <em>{v.slice(1, -1)}</em>;
    if (v[0] === "~") return <s>{v.slice(1, -1)}</s>;
    return <code>{v.slice(1, -1)}</code>;
  });
}
function MessageText({ text, data, message }) {
  return (
    <div class="sl-message-text">
      {text.split(/(\x60{3}[\s\S]*?\x60{3})/g).map((p, i) =>
        i % 2 ? (
          <pre>{p.slice(3, -3).replace(/^\n/, "")}</pre>
        ) : (
          p.split("\n").map((line) =>
            line.startsWith("> ") ? (
              <blockquote>{inline(line.slice(2), data, message)}</blockquote>
            ) : (
              <div>
                {inline(line, data, message)}
                {!line && <br />}
              </div>
            ),
          )
        ),
      )}
    </div>
  );
}
function Face({ m }) {
  if (m.agent)
    return (
      <span class="chief-face">
        <I
          n={team.find((t) => t.id === m.agent)?.icon || "terminal"}
          size={21}
        />
      </span>
    );
  return m.chief ? (
    <span class="chief-face">
      <ChiefMark />
    </span>
  ) : (
    <Avatar name={m.author} />
  );
}
function IconButton({ icon, label, selected = false, ...props }) {
  return (
    <button
      type="button"
      class={"sl-icon" + (selected ? " selected" : "")}
      title={label}
      aria-label={label}
      {...props}
    >
      <I n={icon} size={17} />
    </button>
  );
}
function EmojiPicker({ pick }) {
  return (
    <div class="emoji-pick" role="group" aria-label="Choose emoji">
      {Object.entries(emoji)
        .filter(([k]) => k !== "+1")
        .map(([k, v]) => (
          <button
            type="button"
            title={":" + k + ":"}
            aria-label={":" + k + ":"}
            onClick={() => pick(k)}
          >
            {v}
          </button>
        ))}
    </div>
  );
}
function Attachment({ f, user }) {
  return (
    <a
      class="chat-file"
      href={fileUrl(f, user)}
      target={f.url ? "_blank" : undefined}
      rel="noopener noreferrer"
    >
      <span>
        <I n="text" size={20} />
      </span>
      <div>
        <strong>{f.name}</strong>
        <small>
          {f.size ? sizeLabel(f.size) : "File"}
          {f.url ? " · Slack" : ""}
        </small>
      </div>
      <I n="arrowdown" size={14} />
    </a>
  );
}
function Composer({
  channel,
  user,
  data,
  parent,
  mutate,
  onSent,
  chiefDraft = false,
  notify,
  typingPulse,
}) {
  const key =
    "relaydeck.draft." +
    user.workspaceId +
    "." +
    user.id +
    "." +
    channel.id +
    "." +
    (parent || "channel");
  const [text, T] = useState(() => {
      try {
        return localStorage.getItem(key) || "";
      } catch {
        return "";
      }
    }),
    [files, F] = useState([]),
    [busy, B] = useState(false),
    [uploading, U] = useState(false),
    [err, E] = useState(""),
    [menu, M] = useState(""),
    [mentionQ, MQ] = useState(""),
    [mentionAt, MA] = useState(null),
    [selection, Sel] = useState(0),
    [picked, Pick] = useState([]),
    [fmt, Format] = useState(true),
    [broadcast, Cast] = useState(false);
  const input = useRef(),
    file = useRef(),
    anchor = useRef(),
    lock = useRef(false);
  useEffect(() => {
    try {
      if (text) localStorage.setItem(key, text);
      else localStorage.removeItem(key);
    } catch {}
  }, [key, text]);
  useEffect(() => {
    if (chiefDraft) {
      T((v) => v || "@chief ");
      requestAnimationFrame(() => input.current?.focus());
    }
  }, [chiefDraft]);
  useEffect(() => {
    if (!menu) return;
    const close = (e) => {
      if (!anchor.current?.contains(e.target)) M("");
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menu]);
  function insert(left, right = "", placeholder = "") {
    const t = input.current;
    if (!t) return;
    let a = t.selectionStart,
      b = t.selectionEnd;
    const selected = text.slice(a, b) || placeholder;
    const draft = text.slice(0, a) + left + selected + right + text.slice(b);
    T(draft);
    M("");
    requestAnimationFrame(() => {
      t.focus();
      t.setSelectionRange(a + left.length, a + left.length + selected.length);
    });
  }
  const entries = [
    ...(channel.chief
      ? agentDirectory(data.providers, templateRoster(data)).map((a) => ({
          ...a,
          kind: "agent",
          tag: a.handle,
        }))
      : []),
    ...data.people.map((p) => ({
      ...p,
      kind: "person",
      tag: p.name,
      purpose: "Workspace member",
    })),
  ];
  const matches = entries
    .filter((a) =>
      (a.name + " " + a.tag).toLowerCase().includes(mentionQ.toLowerCase()),
    )
    .slice(0, 22);
  function selectMention(a) {
    const el = input.current;
    if (!el || !a) return;
    const end = el.selectionStart,
      start = mentionAt ?? end,
      value = "@" + a.tag + " ";
    T(text.slice(0, start) + value + text.slice(end));
    if (a.kind === "person") Pick((v) => [...new Set([...v, a.id])]);
    M("");
    MQ("");
    MA(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + value.length, start + value.length);
    });
  }
  function mentionInput(el) {
    const match = /(?:^|\s)@([\w-]*)$/.exec(
      el.value.slice(0, el.selectionStart),
    );
    if (match) {
      MA(el.selectionStart - match[1].length - 1);
      MQ(match[1]);
      Sel(0);
      M("mention");
    } else if (menu === "mention") {
      M("");
      MA(null);
    }
  }
  async function upload(list) {
    if (!list?.length) return;
    U(true);
    E("");
    const added = [];
    try {
      if (files.length + list.length > 5)
        throw Error("Attach up to five files.");
      for (const f of list) {
        if (f.size > 5 * 1024 * 1024)
          throw Error("Files must be 5 MB or smaller.");
        const url = new URL("/api/files", location.origin);
        url.searchParams.set("channel", channel.id);
        if (!user.demo) url.searchParams.set("workspace", user.workspaceId);
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "X-Bitbay-Request": "1",
            "X-Filename": encodeURIComponent(f.name),
          },
          body: f,
        });
        const v = await res.json();
        if (!res.ok) throw Error(v.error || "Upload failed.");
        added.push(v);
      }
    } catch (e) {
      E(e.message);
    } finally {
      F((v) => [...v, ...added]);
      U(false);
      if (file.current) file.current.value = "";
    }
  }
  async function send() {
    if (lock.current || uploading || (!text.trim() && !files.length)) return;
    lock.current = true;
    B(true);
    E("");
    try {
      const r = await mutate("message.post", {
        body: text,
        mentions: picked,
        channel: channel.id,
        parent,
        files: files.map((f) => f.id),
        broadcast,
      });
      T("");
      Pick([]);
      F([]);
      M("");
      Cast(false);
      input.current?.focus();
      onSent?.(r);
    } catch (e) {
      E(e.message);
    } finally {
      B(false);
      lock.current = false;
    }
  }
  const target = channel.kind === "dm" ? channel.name : "#" + channel.name;
  return (
    <div class="composer-wrap">
      {parent && channel.kind !== "dm" && (
        <label class="share-reply">
          <input
            type="checkbox"
            checked={broadcast}
            onChange={(e) => Cast(e.target.checked)}
          />
          Also send to {target}
        </label>
      )}
      <div
        class="sl-composer"
        ref={anchor}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          if (e.dataTransfer.files.length) {
            e.preventDefault();
            upload(e.dataTransfer.files);
          }
        }}
      >
        {fmt && (
          <div class="format-tools" aria-label="Text formatting">
            {[
              ["bold", "Bold", "*", "*"],
              ["italic", "Italic", "_", "_"],
              ["strike", "Strikethrough", "~", "~"],
              ["code", "Inline code", "\x60", "\x60"],
              ["quote", "Quote", "> ", ""],
            ].map(([ic, label, left, right]) => (
              <IconButton
                icon={ic}
                label={label}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insert(left, right, "text")}
              />
            ))}
          </div>
        )}
        <textarea
          ref={input}
          rows={2}
          maxLength={12000}
          aria-label={parent ? "Reply to thread" : "Message " + target}
          placeholder={parent ? "Reply…" : "Message " + target}
          value={text}
          onInput={(e) => {
            T(e.target.value);
            mentionInput(e.currentTarget);
            if (e.target.value.trim()) typingPulse?.(parent || "");
          }}
          onKeyDown={(e) => {
            if (menu === "mention" && matches.length && !e.isComposing) {
              if (["ArrowDown", "ArrowUp"].includes(e.key)) {
                e.preventDefault();
                Sel(
                  (selection +
                    (e.key === "ArrowDown" ? 1 : -1) +
                    matches.length) %
                    matches.length,
                );
                return;
              }
              if (["Enter", "Tab"].includes(e.key)) {
                e.preventDefault();
                selectMention(matches[selection] || matches[0]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                M("");
                return;
              }
            }

            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              send();
            } else if (e.key === "Escape") M("");
          }}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault();
              upload(e.clipboardData.files);
            }
          }}
        />
        {!!files.length && (
          <div class="draft-files">
            {files.map((f) => (
              <button
                title={"Remove " + f.name}
                onClick={() => F(files.filter((x) => x.id !== f.id))}
              >
                <I n="clip" size={13} />
                {f.name}
                <I n="x" size={12} />
              </button>
            ))}
          </div>
        )}
        <div class="compose-bottom">
          <IconButton
            icon="pluscircle"
            label="Attach files"
            onClick={() => file.current.click()}
            disabled={uploading}
          />
          <input
            class="sr-only"
            ref={file}
            type="file"
            multiple
            aria-label="Choose files"
            onChange={(e) => upload(e.target.files)}
          />
          <button
            type="button"
            class="sl-icon type-toggle"
            aria-label="Toggle formatting"
            aria-pressed={fmt}
            onClick={() => Format(!fmt)}
          >
            Aa
          </button>
          <IconButton
            icon="emoji"
            label="Insert emoji"
            onClick={() => M(menu === "emoji" ? "" : "emoji")}
          />
          <IconButton
            icon="at"
            label="Mention someone"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              MQ("");
              MA(null);
              Sel(0);
              M(menu === "mention" ? "" : "mention");
              input.current?.focus();
            }}
          />
          <div class="compose-space" />
          {uploading && <small>Uploading…</small>}
          <button
            class="send-msg"
            disabled={busy || uploading || (!text.trim() && !files.length)}
            aria-label={parent ? "Send reply" : "Send message"}
            title="Send · Enter"
            onClick={send}
          >
            <I n="send" size={16} />
          </button>
        </div>
        {menu === "emoji" && (
          <div class="compose-pop">
            <EmojiPicker
              pick={(k) => insert((k === "lgtm" ? ":lgtm:" : emoji[k]) + " ")}
            />
          </div>
        )}
        {menu === "mention" && (
          <div
            class="compose-pop mention-menu"
            role="listbox"
            aria-label="Mention a person or agent"
          >
            {matches.map((a, n) => (
              <button
                type="button"
                role="option"
                aria-selected={n === selection}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => selectMention(a)}
              >
                {a.kind === "agent" ? (
                  <span class="mention-icon">
                    <I n={a.icon} size={15} />
                  </span>
                ) : (
                  <Avatar name={a.name} />
                )}
                <span>
                  <strong>{a.name}</strong>
                  <small>
                    {a.kind === "agent"
                      ? (a.templateId ? "" : "Provider · ") + "@" + a.handle
                      : a.purpose}
                  </small>
                </span>
              </button>
            ))}
            {!matches.length && <p>No matching people or agents</p>}
          </div>
        )}
      </div>
      {err && (
        <p class="form-error" role="alert">
          {err}
        </p>
      )}
    </div>
  );
}
function Post({
  m,
  group = false,
  thread = false,
  data,
  user,
  editable,
  open,
  go,
  mutate,
  notify,
  showThread,
  api,
}) {
  const [menu, M] = useState(""),
    [edit, Edit] = useState(null),
    [privateItems, Private] = useState(null),
    [deleting, Del] = useState(false);
  const anchor = useRef();
  useEffect(() => {
    if (!menu) return;
    const close = (e) => {
      if (!anchor.current?.contains(e.target)) M("");
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menu]);
  const replies = data.messages
      .filter((x) => x.parent === m.id && !x.deleted)
      .sort((a, b) => a.at - b.at),
    saved = data.prefs.saved.includes(m.id),
    own = m.authorId === user.id;
  const linked = !m.card && !m.deleted && data.issues.find((i) => i.source === m.id);
  const card = m.card || (linked && { issue: linked.id });
  async function act(type, fields) {
    try {
      await mutate(type, { id: m.id, ...fields });
      return true;
    } catch (e) {
      notify(e.message);
      return false;
    }
  }
  const react = (k) => {
    M("");
    return act("message.react", {
      emoji: k,
      on: !(m.reactions?.[k] || []).some((p) => p.id === user.id),
    });
  };
  const target = () => showThread(m.parent || m.id);
  const buttons = [];
  if (editable && !m.deleted) {
    buttons.push([
      "emoji",
      "Add reaction",
      () => M(menu === "emoji" ? "" : "emoji"),
    ]);
  }
  if (!thread && !m.parent) buttons.push(["thread", "Reply in thread", target]);
  if (!m.deleted)
    buttons.push([
      "save",
      saved ? "Remove from saved" : "Save for later",
      () => act("message.save", { on: !saved }),
    ]);
  buttons.push([
    "more",
    "More message actions",
    () => M(menu === "more" ? "" : "more"),
  ]);
  const participants = [...new Set(replies.map((x) => x.author))].slice(0, 3);
  function receipt(a) {
    if (a.type.startsWith("issue.")) open("issue", a.id);
    else if (a.type.startsWith("run.") || a.type === "agent.delegate")
      open("run", a.id);
    else if (a.type === "repo.create") go("repo", a.id);
    else go("channel", a.id);
  }
  return (
    <article
      class={
        "sl-post" + (group ? " grouped" : "") + (m.deleted ? " is-deleted" : "")
      }
      data-message-id={m.id}
      ref={anchor}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          M("");
          Del(false);
          Edit(null);
        }
      }}
    >
      <div class="sl-face-col">
        {group ? <time>{time(m.at)}</time> : <Face m={m} />}
      </div>
      <div class="sl-post-main">
        {m.pinned && (
          <div class="pin-note">
            <I n="pin" size={11} />
            Pinned to this conversation
          </div>
        )}
        {!group && (
          <div class="sl-byline">
            <strong>{m.author}</strong>
            {m.chief || m.agent ? (
              <small>APP</small>
            ) : m.source?.kind === "Slack" ? (
              <small>Slack</small>
            ) : null}
            <time title={new Date(m.at).toLocaleString()}>{time(m.at)}</time>
          </div>
        )}
        {m.deleted ? (
          <em class="removed-msg">This message was deleted.</em>
        ) : edit !== null ? (
          <Form
            label="Save edit"
            submit={async (b) => {
              if (await act("message.edit", b)) Edit(null);
            }}
            secondary={
              <button type="button" class="btn" onClick={() => Edit(null)}>
                Cancel
              </button>
            }
          >
            <textarea
              name="body"
              defaultValue={edit}
              maxLength={12000}
              required
              autoFocus
            />
          </Form>
        ) : (
          <>
            <MessageText text={m.body} data={data} message={m} />
            {m.edited && <small class="edited-note">(edited)</small>}
            {m.files?.map((f) => (
              <Attachment f={f} user={user} />
            ))}
            {m.parent && !thread && (
              <button class="sl-thread-link" onClick={target}>
                <I n="reply" size={13} />
                From a thread
              </button>
            )}
          </>
        )}
        {card?.issue && (
          <div class="thread-work">
            <button onClick={() => open("issue", card.issue)}>
              <I n="issue" size={13} />
              {card.issue}
            </button>
            {card.run && (
              <button onClick={() => open("run", card.run)}>
                <I n="terminal" size={13} />
                Inspect session
              </button>
            )}
            {card.decision &&
              editable &&
              data.issues.some(
                (i) =>
                  i.id === card.issue &&
                  i.flow?.phase === "approval" &&
                  i.flow.approvalMessage === m.id,
              ) && (
                <button
                  class="approve-chat"
                  onClick={() =>
                    act("message.react", { emoji: "lgtm", on: true })
                  }
                >
                  <I n="checks" size={13} />
                  LGTM
                </button>
              )}
            {card.decision && editable && (
              <button
                onClick={() => open("issue", card.issue, { revise: true })}
              >
                <I n="reply" size={13} />
                Request revision
              </button>
            )}
            {card.release && (
              <a
                href={
                  "/api/releases/" +
                  encodeURIComponent(card.release) +
                  (user.demo
                    ? ""
                    : "?workspace=" + encodeURIComponent(user.workspaceId))
                }
              >
                <I n="arrowdown" size={13} />
                Release ZIP
              </a>
            )}
          </div>
        )}
        {m.actions
          ?.filter(
            (a) =>
              a.id &&
              (/^(issue|run)\./.test(a.type) ||
                ["repo.create", "channel.create", "agent.delegate"].includes(
                  a.type,
                )),
          )
          .map((a) => (
            <button class="receipt-link" onClick={() => receipt(a)}>
              <I
                n={
                  a.type.startsWith("run") || a.type === "agent.delegate"
                    ? "terminal"
                    : a.type.startsWith("issue")
                      ? "issue"
                      : "link"
                }
                size={13}
              />
              {a.id}
              <I n="up" size={11} />
            </button>
          ))}
        {m.actions?.some((a) => a.private) && m.privateFor === user.id && (
          <button
            class="receipt-link"
            onClick={async () => {
              try {
                Private(
                  (
                    await api(
                      "/api/chief/private/" + encodeURIComponent(m.jobKey),
                    )
                  ).results,
                );
              } catch (e) {
                notify(e.message);
              }
            }}
          >
            <I n="lock" size={13} />
            Open private result
          </button>
        )}
        {privateItems && (
          <Modal title="Your private result" close={() => Private(null)}>
            {privateItems.map((r) => (
              <div class="dialog-body">
                <h3>{r.type}</h3>
                <code class="secret-code">{r.value}</code>
              </div>
            ))}
          </Modal>
        )}
        {m.reactions && Object.keys(m.reactions).length > 0 && (
          <div class="reaction-row">
            {Object.entries(m.reactions).map(([k, v]) => (
              <button
                title={
                  v.map((p) => p.name).join(", ") + " reacted with :" + k + ":"
                }
                aria-label={":" + k + ": " + v.length}
                aria-pressed={v.some((p) => p.id === user.id)}
                disabled={!editable}
                onClick={() => react(k)}
              >
                {emoji[k] || ":" + k + ":"}
                <span>{v.length}</span>
              </button>
            ))}
          </div>
        )}
        {!thread && !m.parent && (replies.length > 0 || m.chiefThread) && (
          <button class="sl-thread-link" onClick={target}>
            {participants.map((name) => (
              <Avatar name={name} />
            ))}
            <strong>
              {replies.length
                ? replies.length +
                  (replies.length === 1 ? " reply" : " replies")
                : "Open chief thread"}
            </strong>
            {replies.length > 0 && (
              <small>Last reply {time(replies.at(-1).at)}</small>
            )}
            <I n="next" size={12} />
          </button>
        )}
        {data.deliveries?.some((w) => w.message === m.id) && (
          <small class="delivery-error">Slack delivery needs attention</small>
        )}
        {deleting && (
          <div class="inline-actions">
            <span>Delete this message?</span>
            <button
              onClick={async () => {
                await act("message.delete", {});
                Del(false);
              }}
            >
              Delete
            </button>
            <button onClick={() => Del(false)}>Cancel</button>
          </div>
        )}
      </div>
      <div class={"post-actions" + (menu ? " open" : "")}>
        {buttons.map(([ic, label, fn]) => (
          <IconButton
            icon={ic}
            label={label}
            selected={ic === "save" && saved}
            onClick={fn}
          />
        ))}
      </div>
      {menu === "emoji" && (
        <div class="post-pop">
          <EmojiPicker pick={react} />
        </div>
      )}
      {menu === "more" && (
        <div class="post-pop menu-list">
          {!m.deleted && editable && (
            <button
              onClick={() => {
                M("");
                act("message.pin", { on: !m.pinned });
              }}
            >
              <I n="pin" />
              {m.pinned ? "Unpin" : "Pin to conversation"}
            </button>
          )}
          {!m.deleted && editable && (
            <button
              onClick={() => {
                M("");
                open("newIssue", null, { source: m });
              }}
            >
              <I n="issue" />
              Create issue from message
            </button>
          )}
          {!m.deleted &&
            editable &&
            data.channels.find((c) => c.id === m.channel)?.chief && (
              <button
                onClick={async () => {
                  M("");
                  try {
                    const r = await mutate("message.post", {
                      channel: m.channel,
                      parent: m.parent || m.id,
                      body: "@chief Summarize this thread and suggest the next step.",
                    });
                    showThread(m.parent || m.id);
                  } catch (e) {
                    notify(e.message);
                  }
                }}
              >
                <I n="bot" />
                Ask the chief about this thread
              </button>
            )}
          <button
            onClick={async () => {
              M("");
              try {
                const url = new URL(location.href);
                url.hash =
                  "channel/" +
                  encodeURIComponent(m.channel) +
                  "/" +
                  encodeURIComponent(m.parent || m.id);
                await navigator.clipboard.writeText(url.href);
                notify("Message link copied.");
              } catch {
                notify("Clipboard unavailable.");
              }
            }}
          >
            <I n="link" />
            Copy link
          </button>
          {m.source?.url && (
            <a href={m.source.url} target="_blank" rel="noopener noreferrer">
              <I n="up" />
              Open in Slack
            </a>
          )}
          {own && !m.deleted && editable && (
            <button
              onClick={() => {
                M("");
                Edit(m.body);
              }}
            >
              <I n="design" />
              Edit message
            </button>
          )}
          {!m.deleted &&
            editable &&
            (own || (["admin", "owner"].includes(user.role) && !m.source)) && (
              <button
                onClick={() => {
                  M("");
                  Del(true);
                }}
              >
                <I n="x" />
                Delete message
              </button>
            )}
        </div>
      )}
    </article>
  );
}
function ConversationFeed({
  rows,
  data,
  user,
  channel,
  tab,
  thread = false,
  highlight,
  ...props
}) {
  const list = useRef(),
    near = useRef(true),
    last = useRef("");
  useLayoutEffect(() => {
    if (!list.current) return;
    const id = rows.at(-1)?.id || "";
    if (
      near.current ||
      (rows.at(-1)?.authorId === user.id && last.current !== id)
    )
      list.current.scrollTop = list.current.scrollHeight;
    last.current = id;
  }, [rows.length, channel.id, thread]);
  useLayoutEffect(() => {
    if (!highlight) return;
    list.current?.querySelector(".mentioned-post")?.scrollIntoView({ block: "center" });
  }, [highlight]);
  return (
    <div
      class="sl-feed"
      ref={list}
      onScroll={() => {
        const l = list.current;
        near.current = l.scrollHeight - l.scrollTop - l.clientHeight < 100;
      }}
    >
      {!thread && tab === "Messages" && (
        <div class="channel-intro">
          <span>
            {channel.kind === "dm" ? (
              <Avatar name={channel.name} />
            ) : (
              <I n="hash" size={25} />
            )}
          </span>
          <h2>{channel.kind === "dm" ? channel.name : "#" + channel.name}</h2>
          {channel.topic && <p>{channel.topic}</p>}
        </div>
      )}
      {rows.map((m, i) => {
        const prev = rows[i - 1],
          newDay = !prev || day(m.at) !== day(prev.at);
        const group =
          prev &&
          !newDay &&
          prev.author === m.author &&
          m.at - prev.at < 300000 &&
          !m.pinned &&
          !m.chief &&
          !thread;
        return (
          <div key={m.id} class={m.id === highlight ? "mentioned-post" : ""}>
            {newDay && !thread && (
              <div class="chat-date">
                <span>
                  {new Date(m.at).toDateString() === new Date().toDateString()
                    ? "Today"
                    : day(m.at)}
                </span>
              </div>
            )}
            {thread && i === 1 && (
              <div class="reply-divider">
                {rows.length - 1} {rows.length === 2 ? "reply" : "replies"}
              </div>
            )}
            <Post {...{ m, group, thread, data, user, ...props }} />
          </div>
        );
      })}
      {!rows.length && tab !== "Messages" && (
        <Empty
          title={
            {
              Pins: "No pinned messages",
              Files: "No shared files",
              Saved: "No saved messages",
            }[tab] || "No messages"
          }
        />
      )}
    </div>
  );
}
export function Chat({
  channel,
  data,
  user,
  editable,
  go,
  open,
  mutate,
  notify,
  detail,
  api,
  live,
}) {
  const [tab, T] = useState("Messages"),
    [dialog, D] = useState(""),
    lastRead = useRef(0),
    lastType = useRef({}),
    [typing, Types] = useState([]);
  const typingUrl = () => {
    const u = new URL("/api/typing", location.origin);
    u.searchParams.set("channel", channel.id);
    if (!user.demo) u.searchParams.set("workspace", user.workspaceId);
    return u;
  };
  function typingPulse(thread) {
    if (!live || Date.now() - (lastType.current[thread] || 0) < 3200) return;
    lastType.current[thread] = Date.now();
    const u = typingUrl();
    if (thread) u.searchParams.set("thread", thread);
    fetch(u, { method: "POST", headers: { "X-Bitbay-Request": "1" } }).catch(
      () => {},
    );
  }
  useEffect(() => {
    if (!live) return;
    let active = true,
      expire,
      pending = false;
    const refresh = async () => {
      if (pending || !active || document.hidden) return;
      pending = true;
      try {
        const res = await fetch(typingUrl(), { cache: "no-store" });
        if (!res.ok) return;
        const v = await res.json();
        if (active) {
          Types(v.typing);
          clearTimeout(expire);
          expire = setTimeout(() => Types([]), 5500);
        }
      } catch {
      } finally {
        pending = false;
      }
    };
    window.addEventListener("relaydeck:typing", refresh);
    return () => {
      active = false;
      clearTimeout(expire);
      window.removeEventListener("relaydeck:typing", refresh);
    };
  }, [live, channel.id]);
  function typers(thread) {
    const names = typing
      .filter((t) => t.thread === thread && t.expires > Date.now())
      .map((t) => t.name);
    return names.length ? (
      <div class="typing-line">
        {names.slice(0, 3).join(", ")} {names.length === 1 ? "is" : "are"}{" "}
        typing…
      </div>
    ) : null;
  }
  const messages = data.messages
      .filter((m) => m.channel === channel.id)
      .sort((a, b) => a.at - b.at),
    selected = messages.find((m) => m.id === detail),
    root = selected?.parent ? messages.find((m) => m.id === selected.parent) : selected,
    dm = channel.kind === "dm";
  const messageIds = new Set(messages.map((m) => m.id));
  const linkedIds = new Set(data.runs.filter((r) => r.channel === channel.id).map((r) => r.issue));
  for (const m of messages) if (m.card?.issue) linkedIds.add(m.card.issue);
  const channelIssues = data.issues.filter((i) =>
    i.flow?.channel === channel.id || messageIds.has(i.source) || linkedIds.has(i.id));
  const latest = messages.at(-1)?.at || 0;
  useEffect(() => {
    const mark = () => {
      if (
        document.hidden ||
        !latest ||
        Math.max(lastRead.current, data.prefs.read[channel.id] || 0) >= latest
      )
        return;
      lastRead.current = latest;
      mutate("channel.read", { channel: channel.id, at: latest }).catch(() => {
        lastRead.current = 0;
      });
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [channel.id, latest]);
  useEffect(() => {
    if (!detail) return;
    const esc = (e) => {
      if (e.key === "Escape" && !dialog && !e.defaultPrevented)
        go("channel", channel.id);
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [detail, dialog]);
  const showThread = (id) => go("channel", channel.id, id),
    stars = data.prefs.stars.includes(channel.id),
    rows = messages.filter((m) =>
      tab === "Mentions"
        ? !m.deleted && m.mentions?.includes(user.id)
        : tab === "Pins"
          ? m.pinned && !m.deleted
          : tab === "Files"
            ? m.files?.length && !m.deleted
            : tab === "Saved"
              ? data.prefs.saved.includes(m.id)
              : !m.parent ||
                m.broadcast ||
                !messages.some((p) => p.id === m.parent),
    );
  const props = {
    data,
    user,
    editable,
    go,
    open,
    mutate,
    notify,
    showThread,
    channel,
    api,
    typingPulse,
  };
  const mapping = data.integrations.find(
    (c) =>
      c.kind === "slack" &&
      (c.channel === channel.id ||
        c.links?.some((l) => l.channel === channel.id)),
  );
  const slackChannel =
    mapping &&
    (mapping.channel === channel.id
      ? mapping.remoteChannel
      : mapping.links.find((l) => l.channel === channel.id).remote);
  const activeJobs = data.chiefActivity.filter(
    (j) => j.channel === channel.id && ["queued", "working"].includes(j.status),
  );
  return (
    <div class={"sl-workspace" + (root ? " with-thread" : "")}>
      <section class="sl-conversation">
        <header class="sl-header">
          <button class="channel-name" onClick={() => D("details")}>
            <I n={dm ? "user" : "hash"} size={23} />
            <h1>{channel.name}</h1>
            <I n="down" size={14} />
          </button>
          <IconButton
            icon="star"
            label={stars ? "Unstar conversation" : "Star conversation"}
            selected={stars}
            onClick={() =>
              mutate("channel.star", { channel: channel.id, on: !stars }).catch(
                (e) => notify(e.message),
              )
            }
          />
          <div class="compose-space" />
          {!dm && (
            <button
              class="ask-chief"
              onClick={() => {
                T("Messages");
                go("channel", channel.id, "chief");
              }}
            >
              <ChiefMark />
              <span>Ask chief</span>
            </button>
          )}
          <button
            class="member-stack"
            aria-label="Conversation members"
            title="Conversation members"
            onClick={() => D("members")}
          >
            {data.people
              .filter((p) => !dm || channel.participants.includes(p.id))
              .slice(0, 3)
              .map((p) => (
                <Avatar name={p.name} />
              ))}
            <span>{dm ? channel.participants.length : data.people.length}</span>
          </button>
        </header>
        <nav class="sl-tabs" aria-label="Channel views">
          {[
            ["Messages", "chat"],
            ...(!dm ? [["Work", "issue"]] : []),
            ["Mentions", "at"],
            ["Pins", "pin"],
            ["Files", "clip"],
            ["Saved", "save"],
          ].map(([name, ic]) => (
            <button
              aria-current={tab === name ? "page" : undefined}
              onClick={() => T(name)}
            >
              <I n={ic} size={14} />
              {name}
            </button>
          ))}
        </nav>
        {tab === "Work" ? (
          <div class="channel-work">
            <header>
              <h2>Channel work</h2>
              <span>
                {channelIssues.length} {channelIssues.length === 1 ? "issue" : "issues"}
              </span>
            </header>
            {channelIssues.map((i) => (
                <button onClick={() => open("issue", i.id)}>
                  <I n="issue" size={16} />
                  <span>
                    <small>{i.id}</small>
                    <strong>{i.title}</strong>
                  </span>
                  <em>{phaseNames[i.flow?.phase] || i.stage}</em>
                  <I n="next" size={14} />
                </button>
              ))}
            {!channelIssues.length && (
              <p>
                Mention @chief in this channel to turn an idea into an issue.
              </p>
            )}
          </div>
        ) : (
          <ConversationFeed key={tab} {...{ ...props, rows, tab }} />
        )}

        {tab === "Messages" && (
          <>
            {!!activeJobs.length && (
              <div class={"chief-working " + (activeJobs.some((j) => j.status === "working") ? "is-running" : "is-queued")} role="status">
                <ChiefMark />
                {activeJobs.find((j) => j.status === "working")?.progress || activeJobs[0]?.progress || channel.chief.name + " request queued…"}
              </div>
            )}
            {typers("")}
            {editable && (
              <Composer
                {...props}
                chiefDraft={detail === "chief"}
                onSent={(r) => {
                  if (detail === "chief") showThread(r.id);
                }}
              />
            )}
          </>
        )}
      </section>
      {root && (
        <aside class="sl-thread">
          <header>
            <I n="thread" size={18} />
            <h2>Thread</h2>
            <span>
              {dm ? "" : "#"}
              {channel.name}
            </span>
            <IconButton
              icon="x"
              label="Close thread"
              onClick={() => go("channel", channel.id)}
            />
          </header>
          <ConversationFeed
            key={root.id}
            highlight={selected?.mentions?.includes(user.id) ? selected.id : undefined}
            {...props}
            tab="Messages"
            rows={[root, ...messages.filter((m) => m.parent === root.id)]}
            thread
          />
          {activeJobs.some((j) => j.thread === root.id) && (
            <div class={"chief-working " + (activeJobs.some((j) => j.thread === root.id && j.status === "working") ? "is-running" : "is-queued")} role="status">
              <ChiefMark />
              {activeJobs.find((j) => j.thread === root.id)?.progress || channel.chief.name + " request queued…"}
            </div>
          )}
          {typers(root.id)}
          {editable && <Composer key={root.id} {...props} parent={root.id} />}
        </aside>
      )}
      {dialog && (
        <Modal
          title={
            dialog === "members"
              ? "Conversation members"
              : (dm ? "" : "#") + channel.name
          }
          close={() => D("")}
        >
          {dialog === "members" ? (
            <div class="dialog-body people-list">
              {!dm && (
                <div>
                  <span class="chief-face">
                    <ChiefMark />
                  </span>
                  <span>
                    {channel.chief.name}<small>Channel agent</small>
                  </span>
                </div>
              )}
              {data.people
                .filter((p) => !dm || channel.participants.includes(p.id))
                .map((p) => (
                  <div>
                    <Avatar name={p.name} />
                    <span>
                      {p.name}
                      <small>{p.role}</small>
                    </span>
                  </div>
                ))}
            </div>
          ) : (
            <div class="dialog-body">
              <h3>{dm ? "Direct message" : "Channel details"}</h3>
              {mapping && (
                <a
                  class="btn"
                  target="_blank"
                  rel="noopener noreferrer"
                  href={
                    "https://app.slack.com/client/" +
                    mapping.team +
                    "/" +
                    slackChannel
                  }
                >
                  Open channel in Slack <I n="up" size={13} />
                </a>
              )}
              {editable && !dm ? (
                <Form
                  label="Save topic"
                  submit={async (b) => {
                    await mutate("channel.topic", {
                      channel: channel.id,
                      ...b,
                    });
                    D("");
                  }}
                >
                  <Field label="Topic">
                    <textarea
                      name="topic"
                      defaultValue={channel.topic}
                      maxLength={250}
                    />
                  </Field>
                </Form>
              ) : (
                <p class="note">{channel.topic}</p>
              )}
              {!dm && (user.demo || ["admin", "owner"].includes(user.role)) && (
                <Form
                  label="Save routing"
                  submit={async (b) => {
                    await mutate("channel.routing", {
                      channel: channel.id,
                      ...b,
                    });
                    D("");
                  }}
                >
                  <Field label="Default delivery repository">
                    <select name="repo">
                      <option value="">First workspace repository</option>
                      {data.repos.map((r) => (
                        <option selected={r.id === channel.repo} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                </Form>
              )}
              {channel.chief && (
                <div class="chief-info">
                  <ChiefMark />
                  <div>
                    <strong>{channel.chief.name}</strong>
                    <p>
                      Mention @chief to create an issue, dispatch a coding agent
                      or ask about workspace activity.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
