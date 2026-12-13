import { templateRoster } from "../public/templates.js";
import { agentDirectory, agentName, phaseNames, team } from "../public/team.js";
import { h } from "preact";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { I, Avatar, Button, Modal, Empty } from "./ui.jsx";
import { Field, Form } from "./pages.jsx";
import { ChiefMark } from "./board.jsx";
import { catalog, emojiText } from "./emoji.js";
import { completionAt, replaceRange } from "./completion.js";
import { EmojiPicker, SuggestionList, suggestions, rememberEmoji } from "./chat-pickers.jsx";
import { Popover } from "./popover.jsx";

const emoji = catalog.icons;
const time = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const day = (t) =>
  new Date(t).toLocaleDateString([], {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(new Date(t).getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}),
  });
const sizeLabel = (n) =>
  n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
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
    /(<https?:\/\/[^>\s|]+(?:\|[^>]+)?>|https?:\/\/[^\s<>]+|<@[A-Z0-9]+>|<!subteam\^[A-Z0-9]+(?:\|[^>]+)?>|<#[A-Z0-9]+\|[^>]+>|\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~|:[a-z0-9_+-]+:|(?<![\w#])#[\w-]+|\b[A-Z][A-Z0-9]{0,15}-\d+\b|@(?:chief(?:[ -]of[ -]staff)?|cos)\b)/gi;
  return str.split(token).map((v, i) => {
    if (!i || i % 2 === 0) {
      const names = [
        ...data.people.map((p) => p.name),
        ...agentDirectory(data.providers, templateRoster(data)).map((a) => a.handle),
      ].sort((a, b) => b.length - a.length);
      const escaped = names.map((n) =>
        Array.from(n)
          .map((c) => ("^$.*+?()[]{}|\\".includes(c) ? "\\" + c : c))
          .join(""),
      );
      const raw = v.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
      return !escaped.length
        ? raw
        : raw
            .split(new RegExp("(@(?:" + escaped.join("|") + "))(?=$|[^a-z0-9_-])", "ig"))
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
    if (v.startsWith("<#") || v.startsWith("#")) {
      const name = v[0] === "#" ? v.slice(1) : v.split("|")[1].slice(0, -1);
      const channel = data.channels.find(
        (c) => c.kind !== "dm" && c.name.toLowerCase() === name.toLowerCase(),
      );
      return channel ? (
        <a class="mention" href={"#channel/" + encodeURIComponent(channel.id)}>
          #{name}
        </a>
      ) : (
        "#" + name
      );
    }
    if (/^[A-Z]/i.test(v)) {
      const issue = data.issues.find((i) => i.id === v.toUpperCase());
      return issue ? (
        <a href={"#issues/" + encodeURIComponent(issue.id)} title={issue.title}>
          {v}
        </a>
      ) : (
        v
      );
    }
    if (v.startsWith("<@") || v.startsWith("<!subteam^")) {
      const id = v.slice(v.startsWith("<@") ? 2 : 9, -1).split("|")[0];
      const integration = data.integrations.find((c) => c.id === message.slack?.connection);
      const agent = Object.entries(integration?.agentIds || {}).find(
        ([, remote]) => remote === id,
      )?.[0];
      const name =
        integration?.botUser === id
          ? agentName("chief", data)
          : agent
            ? agentDirectory(data.providers, templateRoster(data)).find((a) => a.id === agent)
                ?.name
            : message.slackMentionNames?.[id] ||
              data.messages.find(
                (m) => m.slack?.connection === integration?.id && m.authorId === "slack:" + id,
              )?.author;
      return <span class="mention">@{name || v.slice(0, -1).split("|")[1] || id}</span>;
    }
    if (v[0] === "@") return <span class="mention">{v}</span>;
    if (v[0] === ":") return emoji[v.slice(1, -1).toLowerCase()] || v;
    if (v[0] === "*") return <strong>{v.replace(/^\*+|\*+$/g, "")}</strong>;
    if (v[0] === "_") return <em>{v.slice(1, -1)}</em>;
    if (v[0] === "~") return <s>{v.slice(1, -1)}</s>;
    return <code>{v.slice(1, -1)}</code>;
  });
}
function MessageText({ text, data, message }) {
  return (
    <div
      class={
        "sl-message-text" +
        (/^[\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Emoji_Modifier}\ufe0f\u200d\s]+$/u.test(
          text,
        )
          ? " jumbo-emoji"
          : "")
      }
    >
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
        <I n={team.find((t) => t.id === m.agent)?.icon || "terminal"} size={21} />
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
const formats = [
  ["bold", "Bold", "*", "*", "b"],
  ["italic", "Italic", "_", "_", "i"],
  ["strike", "Strikethrough", "~", "~", "shift+x"],
  ["code", "Inline code", "\x60", "\x60", "shift+c"],
  ["codeblock", "Code block", "\x60\x60\x60\n", "\n\x60\x60\x60", "alt+c"],
  ["quote", "Quote", "> ", "", "shift+9"],
  ["ordered", "Numbered list", "1. ", "", "shift+7"],
  ["bullet", "Bulleted list", "• ", "", "shift+8"],
];
function Composer({
  channel,
  user,
  data,
  parent,
  mutate,
  onSent,
  chiefDraft = false,
  typingPulse,
  editing,
  cancel,
  editLast,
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
      if (editing) return editing.body;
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
    [menu, M] = useState(null),
    [selection, Sel] = useState(0),
    [picked, Pick] = useState(editing?.mentions || []),
    [fmt, Format] = useState(true),
    [broadcast, Cast] = useState(false);
  const input = useRef(),
    file = useRef(),
    listId = useId(),
    lock = useRef(false);
  const rows = suggestions(menu, data, channel, user);
  const selected = selection < rows.length ? selection : 0;
  useLayoutEffect(() => {
    const el = input.current;
    el.style.height = "auto";
    el.style.height = el.scrollHeight + "px";
  }, [text]);
  useLayoutEffect(() => {
    if (editing || parent) {
      input.current.focus();
      input.current.setSelectionRange(text.length, text.length);
    }
  }, []);
  useEffect(() => {
    if (editing) return;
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
  function update(value, start, end = start) {
    if (value.length > input.current.maxLength) {
      E("Messages must be 12,000 characters or fewer.");
      return;
    }
    T(value);
    M(null);
    // Restore the caret synchronously so fast typing follows an insertion.
    const el = input.current;
    el.value = value;
    el.focus({ preventScroll: true });
    el.setSelectionRange(start, end);
  }
  function format([, , left, right]) {
    const { selectionStart: start, selectionEnd: end } = input.current;
    const selected = text.slice(start, end) || "text";
    const content = right
      ? left + selected + right
      : selected
          .split("\n")
          .map((line, i) => (left === "1. " ? i + 1 + ". " : left) + line)
          .join("\n");
    update(
      text.slice(0, start) + content + text.slice(end),
      start + left.length,
      start + content.length - right.length,
    );
  }
  function choose(row) {
    const { text: next, caret } = replaceRange(
      text,
      menu,
      row.key ? emojiText(row.key) : row.title,
    );
    if (row.person) Pick((v) => [...new Set([...v, row.person.id])]);
    if (row.key) rememberEmoji(row.key, user);
    update(next, caret);
  }
  function suggest(el) {
    const range = completionAt(el.value, el.selectionStart, el.selectionEnd);
    Sel(0);
    M(range && (range.trigger !== "/" || channel.chief) ? { ...range, anchor: el } : null);
  }
  function change(e) {
    const el = e.currentTarget;
    E("");
    if (!e.isComposing && e.data === ":" && el.selectionStart === el.selectionEnd) {
      const token = completionAt(el.value, el.selectionStart - 1);
      const key = token?.query.toLowerCase();
      if (token?.trigger === ":" && emoji[key] && key !== "lgtm") {
        update(
          el.value.slice(0, token.start) + emoji[key] + el.value.slice(el.selectionEnd),
          token.start + emoji[key].length,
        );
        return;
      }
    }
    T(el.value);
    if (!e.isComposing) suggest(el);
    if (el.value.trim()) typingPulse?.(parent || "");
  }
  function keydown(e) {
    if (e.isComposing || e.keyCode === 229) return;
    if (menu && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") M(null);
    if (menu?.trigger && rows.length && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      if (["ArrowDown", "ArrowUp"].includes(e.key)) {
        e.preventDefault();
        Sel((selected + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
        return;
      }
      if (["Enter", "Tab"].includes(e.key)) {
        e.preventDefault();
        choose(rows[selected]);
        return;
      }
    }
    if (e.ctrlKey || e.metaKey) {
      const shortcut =
        (e.altKey ? "alt+" : "") +
        (e.shiftKey ? "shift+" : "") +
        e.code.replace(/^(Key|Digit)/, "").toLowerCase();
      const command = formats.find((row) => row[4] === shortcut);
      if (command) {
        e.preventDefault();
        format(command);
        return;
      }
    }
    if (e.key === "ArrowUp" && !text && !files.length && editLast && !e.shiftKey) {
      e.preventDefault();
      editLast();
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send();
    } else if (e.key === "Escape" && editing) {
      e.preventDefault();
      cancel();
    } else if (menu && ["ArrowLeft", "ArrowRight", "Home", "End", "Tab"].includes(e.key)) {
      M(null);
    }
  }
  function toggle(e, trigger) {
    const el = input.current;
    const range = completionAt(text, el.selectionStart, el.selectionEnd);
    Sel(0);
    if (trigger) el.focus();
    M(
      menu && menu.trigger === trigger
        ? null
        : {
            anchor: trigger ? el : e.currentTarget,
            start: range?.trigger === (trigger || ":") ? range.start : el.selectionStart,
            end: el.selectionEnd,
            trigger,
            query: "",
          },
    );
  }
  async function upload(list) {
    if (editing || !list?.length || uploading || busy) return;
    U(true);
    E("");
    const added = [];
    try {
      if (files.length + list.length > 5) throw Error("Attach up to five files.");
      for (const f of list) {
        if (f.size > 5 * 1024 * 1024) throw Error("Files must be 5 MB or smaller.");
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
      if (editing) {
        await mutate("message.edit", { id: editing.id, body: text, mentions: picked });
        cancel();
        return;
      }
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
      M(null);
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
            {formats.map((row) => (
              <IconButton
                icon={row[0]}
                label={row[1]}
                title={row[1] + " · Ctrl/⌘+" + row[4].toUpperCase()}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => format(row)}
              />
            ))}
          </div>
        )}
        <textarea
          ref={input}
          rows={1}
          maxLength={12000}
          readOnly={busy}
          aria-label={
            editing ? "Edit message" : parent ? "Reply to thread" : "Message " + target
          }
          placeholder={parent ? "Reply…" : "Message " + target}
          aria-autocomplete="list"
          aria-controls={menu?.trigger ? listId : undefined}
          aria-activedescendant={
            menu?.trigger && rows.length ? listId + "-" + selected : undefined
          }
          value={text}
          onInput={change}
          onCompositionEnd={(e) => suggest(e.currentTarget)}
          onClick={() => M(null)}
          onSelect={(e) => {
            if (
              menu?.trigger &&
              (e.currentTarget.selectionStart !== menu.end ||
                e.currentTarget.selectionEnd !== menu.end)
            )
              M(null);
          }}
          onKeyDown={keydown}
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
          {!editing && (
            <>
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
            </>
          )}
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
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => toggle(e, null)}
          />
          <IconButton
            icon="at"
            label="Mention someone"
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => toggle(e, "@")}
          />
          <div class="compose-space" />
          {uploading && <small>Uploading…</small>}
          {editing && (
            <button type="button" class="btn small" onClick={cancel}>
              Cancel
            </button>
          )}
          <button
            type="button"
            class={editing ? "btn small primary" : "send-msg"}
            disabled={busy || uploading || (!text.trim() && !files.length)}
            aria-label={editing ? "Save edit" : parent ? "Send reply" : "Send message"}
            title={editing ? "Save · Enter" : "Send · Enter"}
            onClick={send}
          >
            {editing ? "Save" : <I n="send" size={16} />}
          </button>
        </div>
        {menu &&
          (menu.trigger ? (
            <SuggestionList
              {...{ menu, rows, selected }}
              id={listId}
              select={Sel}
              pick={choose}
              close={() => M(null)}
            />
          ) : (
            <EmojiPicker
              user={user}
              anchor={menu.anchor}
              above
              close={() => M(null)}
              pick={(key) => choose({ key })}
            />
          ))}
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
  channel,
  editTarget,
  setEditTarget,
  api,
}) {
  const [menu, M] = useState(null),
    [privateItems, Private] = useState(null),
    [deleting, Del] = useState(false);
  const edit = editTarget?.id === m.id && editTarget.thread === thread;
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
    M(null);
    rememberEmoji(k, user);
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
      (e) => M(menu?.type === "emoji" ? null : { type: "emoji", anchor: e.currentTarget }),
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
    (e) => M(menu?.type === "more" ? null : { type: "more", anchor: e.currentTarget }),
  ]);
  const participants = [...new Set(replies.map((x) => x.author))].slice(0, 3);
  function receipt(a) {
    if (a.type.startsWith("issue.")) open("issue", a.id);
    else if (a.type.startsWith("run.") || a.type === "agent.delegate") open("run", a.id);
    else if (a.type === "repo.create") go("repo", a.id);
    else if (a.type === "theme.save") go("appearance", a.id);
    else go("channel", a.id);
  }
  return (
    <article
      class={"sl-post" + (group ? " grouped" : "") + (m.deleted ? " is-deleted" : "")}
      data-message-id={m.id}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Escape" && (deleting || edit)) {
          e.preventDefault();
          Del(false);
          setEditTarget(null);
        }
      }}
    >
      <div class="sl-face-col">{group ? <time>{time(m.at)}</time> : <Face m={m} />}</div>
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
        ) : edit ? (
          <Composer
            {...{ channel, user, data, mutate }}
            editing={m}
            cancel={() => setEditTarget(null)}
          />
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
                  onClick={() => act("message.react", { emoji: "lgtm", on: true })}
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
                ["repo.create", "channel.create", "agent.delegate", "theme.save"].includes(a.type)),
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
              {a.type === "theme.save" ? "Preview theme" : a.id}
              <I n="up" size={11} />
            </button>
          ))}
        {m.actions?.some((a) => a.private) && m.privateFor === user.id && (
          <button
            class="receipt-link"
            onClick={async () => {
              try {
                Private(
                  (await api("/api/chief/private/" + encodeURIComponent(m.jobKey))).results,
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
                title={v.map((p) => p.name).join(", ") + " reacted with :" + k + ":"}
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
                ? replies.length + (replies.length === 1 ? " reply" : " replies")
                : "Open chief thread"}
            </strong>
            {replies.length > 0 && <small>Last reply {time(replies.at(-1).at)}</small>}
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
      {!edit && (
        <div class={"post-actions" + (menu ? " open" : "")}>
          {editable &&
            !m.deleted &&
            ["thumbsup", "eyes", "raised_hands"].map((key) => (
              <button
                class="sl-icon quick-reaction"
                type="button"
                title={":" + key + ":"}
                aria-label={"React with :" + key + ":"}
                aria-pressed={!!m.reactions?.[key]?.some((p) => p.id === user.id)}
                onClick={() => react(key)}
              >
                {emoji[key]}
              </button>
            ))}
          {buttons.map(([ic, label, fn]) => (
            <IconButton
              icon={ic}
              label={label}
              selected={ic === "save" && saved}
              onClick={fn}
            />
          ))}
        </div>
      )}
      {menu?.type === "emoji" && (
        <EmojiPicker
          user={user}
          anchor={menu.anchor}
          alignRight
          close={() => M(null)}
          pick={react}
        />
      )}
      {menu?.type === "more" && (
        <Popover anchor={menu.anchor} alignRight close={() => M(null)} className="menu-list">
          {!m.deleted && editable && (
            <button
              onClick={() => {
                M(null);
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
                M(null);
                open("newIssue", null, { source: m });
              }}
            >
              <I n="issue" />
              Create issue from message
            </button>
          )}
          {!m.deleted && editable && data.channels.find((c) => c.id === m.channel)?.chief && (
            <button
              onClick={async () => {
                M(null);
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
              M(null);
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
                M(null);
                setEditTarget({ id: m.id, thread });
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
                  M(null);
                  Del(true);
                }}
              >
                <I n="x" />
                Delete message
              </button>
            )}
        </Popover>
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
    if (near.current || (rows.at(-1)?.authorId === user.id && last.current !== id))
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
            {channel.kind === "dm" ? <Avatar name={channel.name} /> : <I n="hash" size={25} />}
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
            <Post {...{ m, group, thread, data, user, channel, ...props }} />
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
    [editTarget, setEditTarget] = useState(null),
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
    fetch(u, { method: "POST", headers: { "X-Bitbay-Request": "1" } }).catch(() => {});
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
        {names.slice(0, 3).join(", ")} {names.length === 1 ? "is" : "are"} typing…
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
      if (e.key === "Escape" && !dialog && !e.defaultPrevented) go("channel", channel.id);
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
              : !m.parent || m.broadcast || !messages.some((p) => p.id === m.parent),
    );
  function editLast(thread) {
    const last = messages.findLast(
      (m) =>
        m.authorId === user.id && !m.deleted && (thread ? m.parent === root?.id : !m.parent),
    );
    if (last) setEditTarget({ id: last.id, thread });
  }
  const props = {
    editTarget,
    setEditTarget,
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
      (c.channel === channel.id || c.links?.some((l) => l.channel === channel.id)),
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
              mutate("channel.star", { channel: channel.id, on: !stars }).catch((e) =>
                notify(e.message),
              )
            }
          />
          <div class="compose-space" />
          {!dm && (
            <button
              class="ask-chief"
              aria-label="Ask chief"
              onClick={() => {
                T("Messages");
                go("channel", channel.id, "chief");
              }}
            >
              <ChiefMark />
              <span>Ask chief</span>
            </button>
          )}
          <IconButton
            icon="search"
            label="Search this conversation"
            onClick={() =>
              open("search", null, {
                query: "in:" + (dm ? channel.id : "#" + channel.name) + " ",
              })
            }
          />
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
            <button aria-current={tab === name ? "page" : undefined} onClick={() => T(name)}>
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
              <div
                class={
                  "chief-working " +
                  (activeJobs.some((j) => j.status === "working") ? "is-running" : "is-queued")
                }
                role="status"
              >
                <ChiefMark />
                {activeJobs.find((j) => j.status === "working")?.progress ||
                  activeJobs[0]?.progress ||
                  channel.chief.name + " request queued…"}
              </div>
            )}
            {typers("")}
            {editable && (
              <Composer
                {...props}
                editLast={() => editLast(false)}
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
            <div
              class={
                "chief-working " +
                (activeJobs.some((j) => j.thread === root.id && j.status === "working")
                  ? "is-running"
                  : "is-queued")
              }
              role="status"
            >
              <ChiefMark />
              {activeJobs.find((j) => j.thread === root.id)?.progress ||
                channel.chief.name + " request queued…"}
            </div>
          )}
          {typers(root.id)}
          {editable && (
            <Composer
              key={root.id}
              {...props}
              parent={root.id}
              editLast={() => editLast(true)}
            />
          )}
        </aside>
      )}
      {dialog && (
        <Modal
          title={
            dialog === "members" ? "Conversation members" : (dm ? "" : "#") + channel.name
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
                    {channel.chief.name}
                    <small>Channel agent</small>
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
                  href={"https://app.slack.com/client/" + mapping.team + "/" + slackChannel}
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
                    <textarea name="topic" defaultValue={channel.topic} maxLength={250} />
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
                      Mention @chief to create an issue, dispatch a coding agent or ask about
                      workspace activity.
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
