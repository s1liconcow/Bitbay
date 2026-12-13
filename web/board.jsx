import { TemplateChoices } from "./templates.jsx";
import { WorkStatus } from "./activity.jsx";
import { issueActivity } from "../public/activity.js";
import { templateRoster } from "../public/templates.js";
import { phaseNames } from "../public/team.js";
import { h } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { I, Button, Modal } from "./ui.jsx";
import { Field, Form, priorities } from "./pages.jsx";
import { boardLabels, boardColors, laneFor, boardLanes } from "../public/workflow.js";

import {
  doneLane,
  fieldLabels,
  fieldNames,
  fieldPatch,
  fieldShortcut,
  isTyping,
  Property,
  statusOf,
  StatusIcon,
} from "./issue-fields.jsx";
import { Popover } from "./popover.jsx";

export function ChiefMark({ large = false }) {
  const rows = [
    "....++++....",
    "...+oooo+...",
    "..+oooooo+..",
    "..oo....oo..",
    ".oo.o..o.oo.",
    ".oo.o..o.oo.",
    ".oo......oo.",
    "..oooooooo..",
    "...oo++oo...",
    "..+oo..oo+..",
    ".+oo....oo+.",
    "..++....++..",
  ];
  return (
    <svg
      aria-hidden="true"
      class={large ? "chief-pixels large" : "chief-pixels"}
      viewBox="0 0 12 12"
      shape-rendering="crispEdges"
    >
      {rows.flatMap((row, y) =>
        Array.from(
          row,
          (ch, x) =>
            ch !== "." && (
              <rect
                x={x}
                y={y}
                width={large ? 0.85 : 1}
                height={large ? 0.85 : 1}
                fill={
                  ch === "+" ? "#6da492" : y < 3 ? "#e1ffcf" : y < 7 ? "#b0f2c5" : "#85d6ae"
                }
              />
            ),
        ),
      )}
    </svg>
  );
}
function useBoardPref(scope) {
  const key = "relaydeck.board." + scope;
  const [pref, set] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(key)) || {};
    } catch {
      return {};
    }
  });
  function change(v) {
    const next = { ...pref, ...v };
    set(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {}
  }
  return [pref, change];
}
function IssueCard({ issue, data, open, change, pref, list }) {
  const runs = data.runs.filter((r) => r.issue === issue.id);
  const files = [...(data.messages.find((m) => m.id === issue.source)?.files || []), ...runs.flatMap(r => r.artifacts || [])];
  const property = (field) => <Property {...{ issue, data, change, field }} compact />;
  const details = pref.details !== false && (runs.length > 0 || issue.flow);
  return (
    <article
      class={(list ? "issue-row" : "work-card") + (issue.stage === "Done" ? " complete" : "")}
      data-issue={issue.id}
      draggable={!!change}
      onDragStart={(e) => {
        e.dataTransfer.setData("application/x-relaydeck-issue", issue.id);
        e.dataTransfer.effectAllowed = "move";
      }}
    >
      <span class="issue-key">{issue.id}</span>
      <button
        class="issue-open"
        aria-label={issue.id + " " + issue.title}
        onClick={() => open("issue", issue.id)}
      >
        {issue.title}
      </button>
      {property("lane")}
      {property("priority")}
      {property("label")}
      {pref.owner !== false && property("assignee")}
      {(files.length > 0 || issue.source) && (
        <span class="issue-links">
          {files.length > 0 && (
            <>
              <I n="clip" size={13} />
              {files.length}
            </>
          )}
          {issue.source && <I n="chat" size={13} />}
        </span>
      )}
      {details && (
        <span class="issue-progress">
          <WorkStatus
            run={issueActivity(issue, runs)}
            providers={data.providers}
            compact={list}
          />
          {!list &&
            (issue.flow ? (
              <span>
                {phaseNames[issue.flow.phase]} · r{issue.flow.cycle}
              </span>
            ) : (
              <span>
                <I n="terminal" size={12} /> {runs[0].harness} · {runs[0].status}
              </span>
            ))}
        </span>
      )}
      {list && issue.created && (
        <time title={new Date(issue.created).toLocaleString()}>
          {new Date(issue.created).toLocaleDateString([], { month: "short", day: "numeric" })}
        </time>
      )}
    </article>
  );
}

function issueGroups(data, pref, filter) {
  const group = fieldNames.includes(pref.group) ? pref.group : "lane";
  const showDone = filter.lane ? filter.lane === doneLane.id : pref.done;
  const options = {
    lane: [...data.lanes, doneLane],
    priority: priorities.map((name) => ({ id: name, name })),
    assignee: [
      ...new Set([
        "",
        ...data.people.map((p) => p.name),
        ...data.issues.map((i) => i.assignee || ""),
      ]),
    ].map((id) => ({ id, name: id || "Unassigned" })),
    label: ["", ...boardLabels].map((id) => ({ id, name: id || "No label" })),
  };
  const groups = options[group]
    .filter((l) => group !== "lane" || showDone || l.id !== doneLane.id)
    .map((l) => ({ ...l, items: [] }));
  const byId = new Map(groups.map((l) => [l.id, l]));
  const q = filter.q?.trim().toLowerCase();
  for (const i of data.issues) {
    if (!showDone && i.stage === "Done") continue;
    if (q && !(i.id + " " + i.title + " " + (i.description || "")).toLowerCase().includes(q))
      continue;
    const value = (key) => (key === "lane" ? statusOf(i, data.lanes).id : i[key] || "");
    if (fieldNames.some((key) => filter[key] != null && value(key) !== filter[key])) continue;
    byId.get(value(group))?.items.push(i);
  }
  for (const l of groups) {
    l.items.sort((a, b) =>
      pref.sort === "priority"
        ? priorities.indexOf(a.priority) - priorities.indexOf(b.priority)
        : pref.sort === "title"
          ? a.title.localeCompare(b.title)
          : pref.sort === "updated"
            ? (b.updated || b.created || 0) - (a.updated || a.created || 0)
            : (b.created || 0) - (a.created || 0),
    );
  }
  return { group, groups, options };
}

function BoardShortcuts({ close }) {
  return (
    <Modal title="Issue shortcuts" close={close}>
      <div class="dialog-body shortcut-list">
        {[
          ["Create issue", "C"],
          ["Submit new issue", "Ctrl/⌘ Enter"],
          ["Filter issues", "F"],
          ["Move between issues", "J K ↑ ↓"],
          ["Switch columns", "← →"],
          ["Open issue", "Enter"],
          ["Change status", "S"],
          ["Set priority", "P"],
          ["Assign", "A"],
          ["Assign to me", "I"],
          ["Set label", "L"],
          ["Command palette", "Ctrl/⌘ K"],
          ["Dismiss", "Esc"],
        ].map(([name, keys]) => (
          <div>
            {name}
            <span>
              {keys.split(" ").map((key) => (
                <kbd>{key}</kbd>
              ))}
            </span>
          </div>
        ))}
      </div>
    </Modal>
  );
}

function LaneOwner({ data, lane }) {
  const agents = (lane.templates || []).map(id => templateRoster(data).find(t => t.id === id)?.name).filter(Boolean);
  const names = [...new Set([...agents, lane.staff].filter(Boolean))];
  if (!lane.staff) names.push("Human review");
  return <div class="lane-owner" title={names.join(" · ")}>
    <I n={agents.length || lane.staff ? "bot" : "user"} size={12} />
    {names.join(" · ")}
  </div>;
}

function Workflow({ data, mutate, close, editable, notify }) {
  const [lanes, set] = useState(() => boardLanes(data));
  function change(i, prop, v) {
    set(lanes.map((l, n) => (n === i ? { ...l, [prop]: v } : l)));
  }
  function move(i, d) {
    const next = lanes.slice();
    [next[i], next[i + d]] = [next[i + d], next[i]];
    set(next);
  }
  return (
    <Modal title="Workflow" close={close} wide>
      <Form
        label={editable ? "Save workflow" : "Close"}
        submit={async () => {
          if (editable) {
            await mutate("board.workflow", { lanes });
            notify("Workflow updated.");
          }
          close();
        }}
      >
        <p class="note">Agent delivery follows these steps in order, starting after intake. Design agents attach mockups. Builders work in sequence. Reviewers check the same commit independently.</p>
        <p class="note">Security, product design and QA are required. Any of these agents left unassigned will review in the last review step.</p>
        <p class="note">Unmodified starter agents can use hosted AI when their local harness is unlinked. Edited templates keep their runtime settings.</p>
        {lanes.map((l, i) => (
          <fieldset class="flow-step" disabled={!editable} key={l.id}>
            <legend>Step {i + 1}</legend>
            <div class="flow-inputs">
              <Field label="Name">
                <input
                  required
                  value={l.name}
                  maxLength={40}
                  onInput={(e) => change(i, "name", e.target.value)}
                />
              </Field>
              <Field label="Owner">
                <input
                  value={l.staff}
                  placeholder="Human review"
                  onInput={(e) => change(i, "staff", e.target.value)}
                />
              </Field>
              <Field label="Work">
                <select value={l.task} onChange={e => {
                  const task = e.target.value;
                  const stage = task === "intake" ? "Backlog" : task === "review" ? "In review" : "In progress";
                  set(lanes.map((row, n) => n === i ? { ...row, task, stage } : row));
                }}>
                  <option value="intake">Backlog</option>
                  <option value="design">Design mockups</option>
                  <option value="build">Build candidate</option>
                  <option value="review">Review candidate</option>
                </select>
              </Field>
              <Field label="Color">
                <select value={l.color} onChange={(e) => change(i, "color", e.target.value)}>
                  {boardColors.map((v) => (
                    <option>{v}</option>
                  ))}
                </select>
              </Field>
            </div>
            <div class="stage-templates">
              <strong>{l.stage === "Backlog" ? "Suggested agents" : "Assigned agents"}</strong>
              <TemplateChoices
                templates={templateRoster(data).filter(t => l.task !== "build" || t.kind === "implementation" || l.templates?.includes(t.id))}
                ids={l.templates || []}
                onChange={(ids) => change(i, "templates", ids)}
              />
            </div>
            {editable && (
              <div class="flow-actions">
                <button type="button" disabled={!i} onClick={() => move(i, -1)}>
                  Move up
                </button>
                <button
                  type="button"
                  disabled={i === lanes.length - 1}
                  onClick={() => move(i, 1)}
                >
                  Move down
                </button>
                <button
                  type="button"
                  disabled={lanes.length < 2}
                  onClick={() => set(lanes.filter((x) => x !== l))}
                >
                  Remove
                </button>
              </div>
            )}
          </fieldset>
        ))}
        {editable && lanes.length < 12 && (
          <Button
            type="button"
            icon="plus"
            onClick={() =>
              set([
                ...lanes,
                {
                  id: "step-" + crypto.randomUUID().slice(0, 8),
                  name: "New step",
                  task: "design",
                  stage: "In progress",
                  staff: "",
                  color: "blue",
                },
              ])
            }
          >
            Add workflow step
          </Button>
        )}
      </Form>
    </Modal>
  );
}
export function IssueBoard({ data, user, open, go, mutate, notify, editable }) {
  const [pref, save] = useBoardPref(user.workspaceId + "." + user.id);
  const [menu, setMenu] = useState(null),
    [dialog, setDialog] = useState("");
  const [filter, setFilter] = useState({}),
    [drag, setDrag] = useState(null);
  const [busy, setBusy] = useState(false),
    [collapsed, collapse] = useState([]);
  const board = useRef(),
    filterButton = useRef(),
    search = useRef();
  useLayoutEffect(() => {
    if (menu?.name === "filter") search.current?.focus({ preventScroll: true });
  }, [menu]);
  const { group, groups, options } = issueGroups(data, pref, filter);
  const list = pref.mode === "list";
  const total = groups.reduce((n, l) => n + l.items.length, 0);
  const review = data.issues.filter(
    (i) => i.flow ? i.flow.phase === "approval" : i.stage !== "Done" && !laneFor(i, data.lanes).staff,
  ).length;
  const chief =
    data.channels.find((c) => c.id === "engineering") || data.channels.find((c) => c.chief);
  async function briefing() {
    if (!chief) return;
    if (!editable) return go("channel", chief.id);
    setBusy(true);
    try {
      const r = await mutate("message.post", { channel: chief.id, body: "/brief" });
      go("channel", chief.id, r.id);
    } catch (err) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function change(id, patch) {
    try {
      await mutate("issue.update", { id, ...patch });
    } catch (err) {
      notify(err.message);
    }
  }
  function drop(e, lane) {
    e.preventDefault();
    setDrag(null);
    const id = e.dataTransfer.getData("application/x-relaydeck-issue");
    if (
      !editable ||
      !data.issues.some((i) => i.id === id) ||
      lane.items.some((i) => i.id === id)
    )
      return;
    change(id, fieldPatch(group, lane.id));
  }
  function toggle(name, anchor) {
    setMenu(menu?.name === name ? null : { name, anchor });
  }
  function updateFilter(key, value) {
    const next = { ...filter, [key]: value };
    if (value == null || (key === "q" && !value)) delete next[key];
    setFilter(next);
    collapse([]);
  }
  useLayoutEffect(() => {
    function keys(e) {
      if (isTyping(e) || document.querySelector(".overlay, .floating-menu, .mobile-open"))
        return;
      const key = e.key.toLowerCase();
      if (key === "?") {
        setDialog("shortcuts");
        return;
      }
      if (key === "c" && editable) {
        e.preventDefault();
        open("newIssue");
        return;
      }
      if (key === "f" || key === "/") {
        e.preventDefault();
        filterButton.current.click();
        return;
      }
      const root = board.current;
      const current =
        document.activeElement?.closest("[data-issue]") ||
        root.querySelector("[data-issue]:hover");
      const cards = [...root.querySelectorAll("[data-issue]")];
      if (!cards.length) return;
      let target = current || cards[0];
      if (["j", "k", "arrowup", "arrowdown"].includes(key)) {
        const step = ["j", "arrowdown"].includes(key) ? 1 : -1;
        if (current) target = cards[cards.indexOf(current) + step] || current;
        else if (step === -1) target = cards.at(-1);
      } else if (!list && ["arrowleft", "arrowright"].includes(key)) {
        const lanes = [...root.querySelectorAll(".work-lane")].filter((l) =>
          l.querySelector("[data-issue]"),
        );
        const from = target.closest(".work-lane");
        const position = [...from.querySelectorAll("[data-issue]")].indexOf(target);
        const lane = lanes[lanes.indexOf(from) + (key === "arrowleft" ? -1 : 1)];
        const rows = lane?.querySelectorAll("[data-issue]");
        if (rows) target = rows[Math.min(position, rows.length - 1)];
      } else if (key === "escape") {
        current?.querySelector(":focus")?.blur();
        return;
      } else if (editable && fieldShortcut(e, target)) return;
      else if (editable && current && key === "i") {
        change(current.dataset.issue, { assignee: user.name });
        return;
      } else return;
      e.preventDefault();
      target.querySelector(".issue-open").focus();
    }
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
  }, [editable, user.name, list]);

  return (
    <div class="issue-board" ref={board}>
      <div class="issues-heading">
        <h1>Issues</h1>
        <span class="board-total">{total}</span>
        <button
          class="review-link"
          disabled={busy || !chief}
          onClick={briefing}
          aria-label="Open briefing"
          title={"Open briefing from " + (chief?.chief?.name || "Chief of Staff")}
        >
          <ChiefMark />
          {busy ? "Opening…" : review + " ready for review"}
        </button>
        <div class="page-actions">
          <button
            type="button"
            class="iconbtn"
            onClick={() => setDialog("shortcuts")}
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts (?)"
          >
            <I n="keyboard" size={17} />
          </button>
          <Button icon="nodes" onClick={() => setDialog("workflow")}>
            Workflow
          </Button>
          {editable && (
            <Button
              primary
              icon="plus"
              title="New issue (C)"
              aria-keyshortcuts="c"
              onClick={() => open("newIssue")}
            >
              New issue
            </Button>
          )}
        </div>
      </div>
      <div class="board-tools">
        <div class="view-modes" role="group" aria-label="Board layout">
          {[
            ["board", "columns", "Board"],
            ["list", "rows", "List"],
          ].map(([id, ic, name]) => (
            <button
              aria-pressed={(pref.mode || "board") === id}
              onClick={() => save({ mode: id })}
            >
              <I n={ic} size={14} />
              {name}
            </button>
          ))}
        </div>
        <div class="board-options">
          <button
            class="tool-btn"
            ref={filterButton}
            title="Filter issues (F)"
            aria-keyshortcuts="f"
            aria-expanded={menu?.name === "filter"}
            onClick={(e) => toggle("filter", e.currentTarget)}
          >
            <I n="list" size={15} />
            Filter{Object.keys(filter).length ? " · " + Object.keys(filter).length : ""}
          </button>
          <button
            class="tool-btn"
            aria-expanded={menu?.name === "display"}
            onClick={(e) => toggle("display", e.currentTarget)}
          >
            <I n="settings" size={14} />
            Display
          </button>
          {menu && (
            <Popover
              className="board-pop"
              role="group"
              alignRight
              anchor={menu.anchor}
              close={() => setMenu(null)}
              aria-label={menu.name === "filter" ? "Issue filters" : "Display options"}
            >
              {menu.name === "filter" ? (
                <>
                  <Field label="Search">
                    <input
                      ref={search}
                      value={filter.q || ""}
                      placeholder="Search issues…"
                      onInput={(e) => updateFilter("q", e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.isComposing) {
                          e.preventDefault();
                          setMenu(null);
                          board.current.querySelector(".issue-open")?.focus();
                        }
                      }}
                    />
                  </Field>
                  {fieldNames.map((key) => (
                    <Field label={fieldLabels[key]}>
                      <select
                        value={filter[key] ?? "__all"}
                        onChange={(e) =>
                          updateFilter(key, e.target.value === "__all" ? null : e.target.value)
                        }
                      >
                        <option value="__all">All</option>
                        {options[key].map((v) => (
                          <option value={v.id}>{v.name}</option>
                        ))}
                      </select>
                    </Field>
                  ))}
                  <button class="btn" onClick={() => setFilter({})}>
                    Clear filters
                  </button>
                </>
              ) : (
                <>
                  <Field label="Grouping">
                    <select
                      value={group}
                      onChange={(e) => {
                        save({ group: e.target.value });
                        collapse([]);
                      }}
                    >
                      {fieldNames.map((key) => (
                        <option value={key}>{fieldLabels[key]}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Sort issues">
                    <select
                      value={pref.sort || "newest"}
                      onChange={(e) => save({ sort: e.target.value })}
                    >
                      <option value="newest">Newest first</option>
                      <option value="updated">Last updated</option>
                      <option value="priority">Priority</option>
                      <option value="title">Title</option>
                    </select>
                  </Field>
                  {[
                    ["done", "Completed issues", false],
                    ["empty", "Empty groups", true],
                    ["details", "Linked work", true],
                    ["owner", "Assignees", true],
                  ].map(([key, label, def]) => (
                    <label class="check-line">
                      <input
                        type="checkbox"
                        checked={pref[key] ?? def}
                        onChange={(e) => save({ [key]: e.target.checked })}
                      />
                      {label}
                    </label>
                  ))}
                </>
              )}
            </Popover>
          )}
        </div>
      </div>
      {!!Object.keys(filter).length && (
        <div class="filter-chips">
          {Object.entries(filter).map(([key, value]) => (
            <button onClick={() => updateFilter(key, null)}>
              {fieldLabels[key] || "Search"}{" "}
              <strong>{options[key]?.find((v) => v.id === value)?.name ?? value}</strong>
              <I n="x" size={12} />
            </button>
          ))}
          <button onClick={() => setFilter({})}>Clear filters</button>
        </div>
      )}
      {!total && (
        <div class="board-empty">
          {Object.keys(filter).length ? "No matching issues." : "No issues in this view."}
        </div>
      )}
      <div class={list ? "board-list" : "work-lanes"}>
        {groups
          .filter((l) => pref.empty !== false || l.items.length)
          .map((l) => {
            const folded = collapsed.includes(l.id);
            const create = editable && !(group === "lane" && l.id === doneLane.id);
            return (
              <section
                key={group + l.id}
                aria-label={l.name + " lane"}
                class={
                  (list ? "issue-group" : "work-lane") + (drag === l.id ? " drop-target" : "")
                }
                onDragOver={(e) => {
                  if (
                    editable &&
                    e.dataTransfer.types.includes("application/x-relaydeck-issue")
                  ) {
                    e.preventDefault();
                    setDrag(l.id);
                  }
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget)) setDrag(null);
                }}
                onDrop={(e) => drop(e, l)}
                onDragEnd={() => setDrag(null)}
              >
                <header>
                  <button
                    class="group-toggle"
                    aria-expanded={!folded}
                    onClick={() =>
                      collapse(
                        folded ? collapsed.filter((id) => id !== l.id) : [...collapsed, l.id],
                      )
                    }
                  >
                    {group === "lane" ? (
                      <StatusIcon lane={l} />
                    ) : (
                      <I
                        n={group === "assignee" ? "user" : group === "label" ? "tag" : "list"}
                        size={14}
                      />
                    )}
                    <h2>{l.name}</h2>
                    <span class="lane-count">{l.items.length}</span>
                    <I n={folded ? "next" : "down"} size={12} />
                  </button>
                  {create && (
                    <button
                      class="iconbtn"
                      aria-label={"New issue in " + l.name}
                      onClick={() => open("newIssue", null, { [group]: l.id })}
                    >
                      <I n="plus" size={16} />
                    </button>
                  )}
                </header>
                {!folded && (
                  <>
                    {group === "lane" && !list && l.id !== doneLane.id && (
                      <LaneOwner lane={l} data={data} />
                    )}
                    <div class="lane-cards">
                      {l.items.map((issue) => (
                        <IssueCard
                          key={issue.id}
                          {...{ issue, data, open, pref, list }}
                          change={editable && ((patch) => change(issue.id, patch))}
                        />
                      ))}
                    </div>
                    {create && !list && (
                      <button
                        class="lane-add"
                        onClick={() => open("newIssue", null, { [group]: l.id })}
                      >
                        <I n="plus" size={14} /> Add issue
                      </button>
                    )}
                  </>
                )}
              </section>
            );
          })}
      </div>
      {dialog === "workflow" && (
        <Workflow
          {...{ data, mutate, notify }}
          editable={user.demo || ["admin", "owner"].includes(user.role)}
          close={() => setDialog("")}
        />
      )}
      {dialog === "shortcuts" && <BoardShortcuts close={() => setDialog("")} />}
    </div>
  );
}
