import { h } from "preact";
import { useState } from "preact/hooks";
import { mentionPattern } from "../public/team.js";
import { I, Avatar, Empty, ago } from "./ui.jsx";

export function mentionsFor(data, user) {
  return data.messages
    .filter((m) => !m.deleted && m.authorId !== user.id && m.mentions?.includes(user.id))
    .map((m) => ({ ...m, unread: m.at > (data.prefs.read[m.channel] || 0) }))
    .sort((a, b) => b.at - a.at);
}

function Highlight({ body, name }) {
  const match = mentionPattern(name).exec(body);
  if (!match) return body;
  return <>
    {body.slice(0, match.index)}
    <mark>{match[0]}</mark>
    {body.slice(match.index + match[0].length)}
  </>;
}

export function Mentions({ data, user, mentions, go, compact = false }) {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [scope, setScope] = useState("");
  const unread = mentions.filter((m) => m.unread).length;
  const filtered = mentions.filter((m) =>
    (!unreadOnly || m.unread) && (!scope || scope === m.channel));
  const channels = new Map(data.channels.map((c) => [c.id, c]));
  const label = (c) => (c.kind === "dm" ? "DM · " : "#") + c.name;
  return (
    <section class={"panel mentions-panel" + (compact ? " compact" : "")}>
      <header class="panel-heading">
        <div class="heading-with-icon">
          <I n="at" /><h2>{compact ? "Mentions" : "Inbox"}</h2>
          {unread > 0 && <span class="count mention-count">{unread} unread</span>}
        </div>
        {!compact && (
          <label class="compact-select">
            <I n="list" size={13} />
            <select aria-label="Filter conversations" value={scope}
              onChange={(e) => setScope(e.target.value)}>
              <option value="">All conversations</option>
              {data.channels.filter((c) => mentions.some((m) => m.channel === c.id))
                .map((c) => <option value={c.id}>{label(c)}</option>)}
            </select>
            <I n="down" size={11} />
          </label>
        )}
        <button class="mention-filter" aria-pressed={unreadOnly}
          onClick={() => setUnreadOnly(!unreadOnly)}>
          <I n={unreadOnly ? "checks" : "filter"} size={12} /> Unread
        </button>
      </header>
      {(compact ? filtered.slice(0, 4) : filtered).map((m) => (
        <button key={m.id} class={"mention-row" + (m.unread ? " unread" : "")}
          onClick={() => go("channel", m.channel, m.id)}>
          <Avatar name={m.author} />
          <span class="mention-content">
            <span class="mention-byline">
              <strong>{m.author}</strong>
              {m.parent && <I n="thread" size={12} />}
              <span>{label(channels.get(m.channel))}</span>
              <time title={new Date(m.at).toLocaleString()}>{ago(m.at)}</time>
            </span>
            <span class="mention-preview"><Highlight body={m.body} name={user.name} /></span>
          </span>
        </button>
      ))}
      {!filtered.length && (
        <Empty icon={unreadOnly ? "checks" : "at"}
          title={unreadOnly ? "No unread mentions" : "No mentions here"}>
          {unreadOnly ? "Switch off the filter to see earlier mentions." : "When someone mentions you in a conversation, it will appear here."}
        </Empty>
      )}
      {compact && <button class="panel-link" onClick={() => go("mentions")}>
        View all mentions <I n="right" size={13} />
      </button>}
    </section>
  );
}
