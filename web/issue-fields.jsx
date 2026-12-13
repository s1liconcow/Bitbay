import { h } from "preact";
import { useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { boardLabels, laneFor, deliveryLanes } from "../public/workflow.js";
import { Avatar, Button, CopyButton, I, Priority } from "./ui.jsx";
import { Form, priorities } from "./pages.jsx";
import { Popover } from "./popover.jsx";

export const doneLane = { id: "__done", name: "Done", stage: "Done", color: "blue" };
export const statusOf = (issue, lanes) =>
  issue.stage === "Done" ? doneLane : laneFor(issue, lanes);
export const fieldLabels = {
  lane: "Status",
  priority: "Priority",
  assignee: "Assignee",
  label: "Label",
};
const shortcuts = { s: "lane", p: "priority", a: "assignee", l: "label" };
export const fieldNames = Object.keys(fieldLabels);
export const fieldPatch = (field, value) =>
  field === "lane" && value === doneLane.id ? { stage: "Done" } : { [field]: value };
export function isTyping(e) {
  return (
    e.defaultPrevented ||
    e.isComposing ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.target.closest?.("input, textarea, select, [contenteditable=true], .floating-menu")
  );
}
export function issueLink(id) {
  const url = new URL(location.href);
  url.hash = "issues/" + encodeURIComponent(id);
  return url.href;
}
export function fieldShortcut(e, target) {
  const field = shortcuts[e.key.toLowerCase()];
  const button = field && target?.querySelector('button[data-property="' + field + '"]');
  if (!button) return false;
  e.preventDefault();
  button.click();
  return true;
}
export function StatusIcon({ lane }) {
  return (
    <span class={"issue-status lane-ink " + lane.color} aria-hidden="true">
      {lane.stage === "Done" ? (
        <I n="done" size={15} />
      ) : lane.stage === "Backlog" ? (
        <I n="backlog" size={15} />
      ) : (
        <i class={lane.stage === "In review" ? "review" : ""} />
      )}
    </span>
  );
}
function valueLabel(field, value, data) {
  if (field === "lane")
    return value === doneLane.id ? "Done" : data.lanes.find((l) => l.id === value)?.name;
  return value || (field === "assignee" ? "Unassigned" : "No label");
}
function FieldValue({ field, value, data, compact }) {
  const label = valueLabel(field, value, data);
  if (field === "priority") return <Priority value={value} />;
  if (field === "label" && value)
    return (
      <span class={"work-label label-" + value.toLowerCase()}>
        <i />
        {label}
      </span>
    );
  return (
    <>
      {field === "lane" ? (
        <StatusIcon lane={data.lanes.find((l) => l.id === value) || doneLane} />
      ) : field === "assignee" && value ? (
        <Avatar name={value} />
      ) : (
        <I n={field === "label" ? "tag" : "user"} size={14} />
      )}
      {!compact && <span class="issue-value">{label}</span>}
    </>
  );
}

function PropertyMenu({ anchor, close, field, value, data, creating, pick }) {
  const [q, query] = useState(""),
    [index, select] = useState(0);
  const input = useRef(),
    list = useRef(),
    id = useId();
  const options =
    field === "lane"
      ? [...data.lanes.map((l) => l.id), ...(creating ? [] : [doneLane.id])]
      : field === "priority"
        ? priorities
        : field === "label"
          ? ["", ...boardLabels]
          : [
              ...new Set([
                "",
                ...data.people.map((p) => p.name),
                ...data.issues.map((i) => i.assignee || ""),
              ]),
            ];
  const term = q.trim().toLowerCase();
  const rows = options.filter((v) => valueLabel(field, v, data)?.toLowerCase().includes(term));
  if (field === "assignee" && term && !rows.some((v) => v.toLowerCase() === term))
    rows.push(q.trim());
  const active = index < rows.length ? index : 0;
  useLayoutEffect(() => {
    input.current.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    list.current.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, term]);
  function keydown(e) {
    if (e.isComposing) return;
    if (e.key === "Tab") {
      e.preventDefault();
      close();
      anchor.focus();
      return;
    }
    if (e.key === "Enter") e.preventDefault();
    if (!rows.length) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      select((active + (e.key === "ArrowUp" ? -1 : 1) + rows.length) % rows.length);
    } else if (e.key === "Enter") {
      pick(rows[active]);
    } else if (field === "priority" && !term && /^[1-4]$/.test(e.key)) {
      e.preventDefault();
      pick(priorities[Number(e.key) - 1]);
    }
  }
  return (
    <Popover anchor={anchor} close={close} className="property-menu">
      <label class="picker-search">
        <I n="search" size={15} />
        <input
          ref={input}
          role="combobox"
          aria-label={"Set " + fieldLabels[field].toLowerCase()}
          placeholder={
            field === "assignee"
              ? "Find or enter a name…"
              : "Set " + fieldLabels[field].toLowerCase() + "…"
          }
          value={q}
          maxLength={70}
          aria-expanded="true"
          aria-controls={id}
          aria-activedescendant={rows.length ? id + "-" + active : undefined}
          onInput={(e) => {
            query(e.currentTarget.value);
            select(0);
          }}
          onKeyDown={keydown}
        />
      </label>
      <div role="listbox" id={id} ref={list} aria-label={fieldLabels[field]}>
        {rows.map((v, n) => (
          <button
            key={v}
            type="button"
            role="option"
            tabIndex={-1}
            id={id + "-" + n}
            aria-selected={v === value}
            class={active === n ? "active" : ""}
            onPointerMove={() => select(n)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(v)}
          >
            <FieldValue field={field} value={v} data={data} />
            <span class="compose-space" />
            {v === value && <I n="check" size={15} />}
            {field === "priority" && <kbd>{priorities.indexOf(v) + 1}</kbd>}
          </button>
        ))}
        {!rows.length && <p>No results</p>}
      </div>
    </Popover>
  );
}

export function Property({ field, issue, data, compact, change, creating = false }) {
  const [anchor, show] = useState(null);
  const value =
    field === "lane" && !creating ? statusOf(issue, data.lanes).id : issue[field] || "";
  const label = fieldLabels[field] + " · " + valueLabel(field, value, data);
  const shortcut = Object.keys(shortcuts)
    .find((k) => shortcuts[k] === field)
    .toUpperCase();
  const props = {
    class: "issue-property " + field + (compact ? " compact" : ""),
    title: label + (change ? " (" + shortcut + ")" : ""),
    "aria-label": label,
    "data-property": field,
  };
  const render = <FieldValue {...{ field, value, data, compact }} />;
  if (!change) return <span {...props}>{render}</span>;
  return (
    <>
      <button
        type="button"
        {...props}
        aria-haspopup="listbox"
        aria-expanded={!!anchor}
        aria-keyshortcuts={shortcut}
        onClick={(e) => show(anchor ? null : e.currentTarget)}
      >
        {render}
      </button>
      {anchor && (
        <PropertyMenu
          {...{ anchor, field, value, data, creating }}
          close={() => show(null)}
          pick={(v) => {
            show(null);
            anchor.focus({ preventScroll: true });
            if (value !== v) change(fieldPatch(field, v));
          }}
        />
      )}
    </>
  );
}

function Properties(props) {
  const ref = useRef();
  useLayoutEffect(() => {
    function key(e) {
      if (!isTyping(e) && !document.querySelector(".floating-menu"))
        fieldShortcut(e, ref.current);
    }
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  return (
    <div class="issue-properties" ref={ref}>
      {fieldNames.map((field) => (
        <Property key={field} field={field} {...props} />
      ))}
    </div>
  );
}

export function NewIssue({ data, modal, mutate, open, notify }) {
  const first = deliveryLanes(data)[0];
  const [fields, setFields] = useState({
    lane: modal.lane || first?.id || data.lanes[0].id,
    priority: modal.priority || "Medium",
    assignee: modal.assignee || "",
    label: modal.label || "",
  });
  const [more, setMore] = useState(false);
  const [start, setStart] = useState(!!first && fields.lane === first.id);
  const source = modal.source;
  const title = useRef(),
    description = useRef();
  return (
    <div
      class="dialog-body issue-create"
      onKeyDown={(e) => {
        if (
          e.key === "Enter" &&
          (e.metaKey || e.ctrlKey) &&
          !e.isComposing &&
          !e.defaultPrevented
        ) {
          e.preventDefault();
          title.current.form.requestSubmit();
        }
      }}
    >
      <Form
        label="Create issue"
        icon="plus"
        submit={async (b) => {
          const r = await mutate("issue.create", { ...b, ...fields, source: source?.id });
          notify(r.id + " created.");
          if (!more) open("issue", r.id);
          else {
            title.current.value = description.current.value = "";
            title.current.focus();
          }
        }}
        secondary={
          !source && (
            <label class="check-line">
              <input
                type="checkbox"
                checked={more}
                onChange={(e) => setMore(e.target.checked)}
              />{" "}
              Create more
            </label>
          )
        }
      >
        {source && (
          <blockquote>
            {source.author} · #{source.channel}
            <p>{source.body}</p>
          </blockquote>
        )}
        <input
          class="issue-title"
          name="title"
          ref={title}
          data-focus
          required
          maxLength={160}
          aria-label="Title"
          defaultValue={source?.body.slice(0, 150) || ""}
          placeholder="Issue title"
        />
        <textarea
          class="issue-description"
          name="description"
          ref={description}
          rows="5"
          maxLength={6000}
          aria-label="Description"
          defaultValue={source?.body || ""}
          placeholder="Add description…"
        />
        <Properties
          data={data}
          issue={fields}
          creating
          change={(v) => {
            if (v.lane && v.lane !== first?.id) setStart(false);
            setFields({ ...fields, ...v });
          }}
        />
        <label class="check-line">
          <input type="checkbox" name="automate" checked={start} disabled={!first}
            onChange={e => {
              setStart(e.target.checked);
              if (e.target.checked) setFields({ ...fields, lane: first.id });
            }} /> Start agent delivery{first && " in " + first.name}
        </label>
      </Form>
    </div>
  );
}

function InlineText({ issue, field, mutate }) {
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const editor = useRef(), cancelled = useRef(false);
  const editing = draft !== null;
  useLayoutEffect(() => {
    if (editing) editor.current.focus();
  }, [editing]);
  const title = field === "title";
  const value = issue[field] || "";
  const label = title ? "Title" : "Description";
  const placeholder = title ? "Issue title" : "Add description…";
  const className = "issue-" + field;
  async function save() {
    if (cancelled.current || saving || !editing) return;
    if (draft === value) {
      setDraft(null);
      return;
    }
    if (title && !draft.trim()) {
      setError("Enter a title.");
      return;
    }
    setSaving(true);
    try {
      await mutate("issue.update", { id: issue.id, [field]: draft });
      setDraft(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }
  if (draft == null)
    return (
      <button
        type="button"
        class={className}
        aria-label={"Edit " + field}
        onClick={() => {
          setError("");
          cancelled.current = false;
          setDraft(value);
        }}
      >
        {value || placeholder}
      </button>
    );
  const Editor = title ? "input" : "textarea";
  return (
    <>
      <Editor
        ref={editor}
        readOnly={saving}
        class={className}
        value={draft}
        aria-label={label}
        maxLength={title ? 160 : 6000}
        placeholder={placeholder}
        rows={4}
        onInput={(e) => {
          setError("");
          setDraft(e.currentTarget.value);
        }}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.isComposing) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            if (!saving) {
              // Removing a focused editor can fire blur before unmount finishes.
              cancelled.current = true;
              setDraft(null);
            }
          }
          if (e.key === "Enter" && (title || e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            save();
          }
        }}
      />
      {error && (
        <p role="alert" class="form-error">
          {error}
        </p>
      )}
    </>
  );
}
export function IssueHeader({ data, issue, editable, mutate, notify, open }) {
  const change = (patch) =>
    mutate("issue.update", { id: issue.id, ...patch }).catch((e) => notify(e.message));
  return (
    <div class="issue-header">
      <div class="issue-id">
        <span>{issue.id}</span>
        <CopyButton value={issueLink(issue.id)} label="Copy link" />
        {editable && !issue.flow && (
          <Button icon="play" onClick={() => open("queue", issue.id)}>
            Queue run
          </Button>
        )}
      </div>
      {editable ? (
        <>
          <InlineText issue={issue} field="title" mutate={mutate} />
          <InlineText issue={issue} field="description" mutate={mutate} />
        </>
      ) : (
        <>
          <h3 class="detail-title">{issue.title}</h3>
          <p class="prose">{issue.description || "No description provided."}</p>
        </>
      )}
      <Properties issue={issue} data={data} change={editable && change} />
    </div>
  );
}
