import { h } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { I, Avatar } from "./ui.jsx";
import { Popover } from "./popover.jsx";
import { catalog } from "./emoji.js";
import { commands } from "./completion.js";
import { agentDirectory } from "../public/team.js";
import { templateRoster } from "../public/templates.js";

const categories = {
  recent: ["🕘", "Recently used"],
  people: ["😀", "Smileys & people"],
  nature: ["🐻", "Animals & nature"],
  foods: ["🍔", "Food & drink"],
  activity: ["⚽", "Activities"],
  places: ["🚗", "Travel & places"],
  objects: ["💡", "Objects"],
  symbols: ["💟", "Symbols"],
  flags: ["🏁", "Flags"],
  bitbay: ["✅", "Bitbay approvals"],
};
const recentKey = (user) => "bitbay.emoji." + user.workspaceId + "." + user.id;
function recent(user) {
  try {
    const names = JSON.parse(localStorage.getItem(recentKey(user)));
    return Array.isArray(names) ? names.filter((k) => typeof k === "string") : [];
  } catch {
    return [];
  }
}
export function rememberEmoji(key, user) {
  if (key === "lgtm") return;
  try {
    localStorage.setItem(
      recentKey(user),
      JSON.stringify([key, ...recent(user).filter((k) => k !== key)].slice(0, 16)),
    );
  } catch {}
}

export function EmojiPicker({ user, pick, ...position }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("recent");
  const [selected, select] = useState(0);
  const input = useRef(),
    grid = useRef();
  const rows =
    query || category === "recent"
      ? catalog.search(query, recent(user))
      : catalog.sections[category];
  const current = rows[selected];
  useLayoutEffect(() => {
    input.current.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    grid.current.scrollTop = 0;
  }, [query, category]);
  function navigate(e) {
    if (e.isComposing || !rows.length) return;
    if (e.key === "Enter") {
      e.preventDefault();
      pick(current);
      return;
    }
    let next;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const step = e.key === "ArrowLeft" ? -1 : 1;
      next = (selected + step + rows.length) % rows.length;
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      // Stay in the same column, including when the final row is incomplete.
      const columns = 8;
      const column = selected % columns;
      const count = Math.ceil((rows.length - column) / columns);
      const step = e.key === "ArrowUp" ? -1 : 1;
      const row = (Math.floor(selected / columns) + step + count) % count;
      next = column + row * columns;
    } else return;
    e.preventDefault();
    select(next);
    grid.current.children[next].scrollIntoView({ block: "nearest" });
  }
  return (
    <Popover {...position} className="emoji-browser" role="dialog" aria-label="Choose emoji">
      <label class="picker-search">
        <I n="search" size={16} />
        <input
          ref={input}
          aria-label="Search emoji"
          placeholder="Search emoji"
          value={query}
          onInput={(e) => {
            setQuery(e.currentTarget.value);
            select(0);
          }}
          onKeyDown={navigate}
        />
      </label>
      <div class="emoji-categories">
        {Object.entries(categories).map(([id, [icon, label]]) => (
          <button
            key={id}
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={!query && category === id}
            onClick={() => {
              setQuery("");
              setCategory(id);
              select(0);
              input.current.focus();
            }}
          >
            {icon}
          </button>
        ))}
      </div>
      <strong>{query ? "Search results" : categories[category][1]}</strong>
      <div ref={grid} class="emoji-pick">
        {rows.map((key, index) => (
          <button
            key={key}
            type="button"
            title={":" + key + ":"}
            aria-label={":" + key + ":"}
            class={index === selected ? "active" : ""}
            onPointerMove={() => select(index)}
            onFocus={() => select(index)}
            onClick={() => pick(key)}
          >
            {catalog.icons[key]}
          </button>
        ))}
        {!rows.length && <small>No matching emoji</small>}
      </div>
      <footer aria-live="polite">
        {current && (
          <>
            <span>{catalog.icons[current]}</span> :{current}:{" "}
            {current === "lgtm" && " · Approve delivery"}
          </>
        )}
      </footer>
    </Popover>
  );
}

export function suggestions(menu, data, channel, user) {
  if (!menu?.trigger) return [];
  const q = menu.query.toLowerCase();
  if (menu.trigger === ":")
    return catalog
      .search(q, recent(user))
      .slice(0, 12)
      .map((key) => ({
        key,
        title: ":" + key + ":",
        detail: key === "lgtm" ? "Approve delivery" : "",
      }));
  if (menu.trigger === "/")
    return channel.chief
      ? commands
          .filter(([name]) => name.startsWith(q))
          .map(([name, detail]) => ({
            title: "/" + name,
            detail,
            icon: "terminal",
          }))
      : [];
  if (menu.trigger === "#")
    return data.channels
      .filter((c) => c.kind !== "dm" && c.name.toLowerCase().includes(q))
      .map((c) => ({ title: "#" + c.name, detail: c.topic, icon: "hash" }));
  const agents = channel.chief
    ? agentDirectory(data.providers, templateRoster(data)).map((a) => ({
        title: "@" + a.handle,
        detail: (a.id.startsWith("provider:") ? "Provider · " : "") + a.name,
        icon: a.icon,
      }))
    : [];
  return [
    ...agents,
    ...data.people.map((p) => ({
      title: "@" + p.name,
      detail: "Workspace member",
      person: p,
    })),
  ].filter((a) => (a.title + " " + a.detail).toLowerCase().includes(q));
}

const labels = { ":": "Emoji", "@": "People and agents", "#": "Channels", "/": "Commands" };
export function SuggestionList({ menu, rows, selected, select, pick, close, id }) {
  const list = useRef();
  useLayoutEffect(() => {
    list.current.children[selected]?.scrollIntoView({ block: "nearest" });
  }, [selected, menu.query]);
  return (
    <Popover above anchor={menu.anchor} close={close} className="composer-suggestions">
      <header>
        <strong>{labels[menu.trigger]}</strong>
        <small>↑ ↓ &nbsp; Tab or Enter</small>
      </header>
      <div
        class="mention-menu"
        id={id}
        role="listbox"
        aria-label={labels[menu.trigger]}
        ref={list}
      >
        {rows.map((r, index) => (
          <button
            type="button"
            role="option"
            tabIndex={-1}
            id={id + "-" + index}
            aria-selected={index === selected}
            onMouseDown={(e) => e.preventDefault()}
            onPointerMove={() => select(index)}
            onClick={() => pick(r)}
          >
            {r.key ? (
              <span class="emoji-glyph">{catalog.icons[r.key]}</span>
            ) : r.person ? (
              <Avatar name={r.person.name} />
            ) : (
              <span class="mention-icon">
                <I n={r.icon} size={16} />
              </span>
            )}
            <strong>{r.title}</strong>
            {r.detail && <small>{r.detail}</small>}
          </button>
        ))}
        {!rows.length && <p>No matching {labels[menu.trigger].toLowerCase()}</p>}
      </div>
    </Popover>
  );
}
