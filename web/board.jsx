import { TemplateChoices } from "./templates.jsx";
import { WorkStatus } from "./activity.jsx";
import { issueActivity } from "../public/activity.js";
import { templateRoster } from "../public/templates.js";
import { phaseNames } from "../public/team.js";
import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { I, Avatar, Priority, Button, Modal } from "./ui.jsx";
import { Field, Form, priorities } from "./pages.jsx";
import { boardLabels, boardColors, laneFor } from "../public/workflow.js";

const laneIcon = {
  intake: "inbox",
  design: "design",
  build: "code",
  review: "review",
};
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
                  ch === "+"
                    ? "#6da492"
                    : y < 3
                      ? "#e1ffcf"
                      : y < 7
                        ? "#b0f2c5"
                        : "#85d6ae"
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
function IssueCard({ issue: i, data, open, editable, details, owner }) {
  const runs = data.runs.filter((r) => r.issue === i.id),
    files = data.messages.find((m) => m.id === i.source)?.files || [];
  return (
    <button
      class={"work-card" + (i.stage === "Done" ? " complete" : "")}
      aria-label={i.id + " " + i.title}
      draggable={editable}
      onDragStart={(e) => {
        e.dataTransfer.setData("application/x-relaydeck-issue", i.id);
        e.dataTransfer.effectAllowed = "move";
      }}
      onClick={() => open("issue", i.id)}
    >
      <div class="work-meta">
        <span>{i.id}</span>
        <Priority value={i.priority} />
      </div>
      <h3>{i.title}</h3>
      <WorkStatus run={issueActivity(i, runs)} providers={data.providers} />
      {i.label && (
        <span class={"work-label label-" + i.label.toLowerCase()}>
          <i />
          {i.label}
        </span>
      )}
      {i.flow && (
        <span class={"board-delivery phase-" + i.flow.phase}>
          <i />
          {phaseNames[i.flow.phase]} · r{i.flow.cycle}
        </span>
      )}
      {details && runs.length > 0 && !i.flow && (
        <div
          class={
            "card-artifact " + (runs[0].status === "Review" ? "review-art" : "")
          }
        >
          <I
            n={runs[0].status === "Review" ? "review" : "terminal"}
            size={13}
          />
          <span>{runs[0].harness}</span>
          <em>{runs[0].status}</em>
        </div>
      )}
      <div class="work-foot">
        <span>
          {owner && i.assignee ? (
            <>
              <Avatar name={i.assignee} />
              {i.assignee}
            </>
          ) : owner ? (
            <>
              <I n="user" size={13} />
              Unassigned
            </>
          ) : null}
        </span>
        <span>
          {files.length > 0 && (
            <>
              <I n="clip" size={13} />
              {files.length}
            </>
          )}
          {i.source && <I n="chat" size={13} />}
          {i.stage === "Done" && <I n="done" size={15} />}
        </span>
      </div>
    </button>
  );
}
function Workflow({ data, mutate, close, editable, notify }) {
  const [lanes, set] = useState(() => data.lanes.map((l) => ({ ...l })));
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
        <p class="note">
          Set the order, status and owner of each step on the issue board.
        </p>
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
              <Field label="Status">
                <select
                  value={l.stage}
                  onChange={(e) => change(i, "stage", e.target.value)}
                >
                  {["Backlog", "In progress", "In review"].map((v) => (
                    <option>{v}</option>
                  ))}
                </select>
              </Field>
              <Field label="Color">
                <select
                  value={l.color}
                  onChange={(e) => change(i, "color", e.target.value)}
                >
                  {boardColors.map((v) => (
                    <option>{v}</option>
                  ))}
                </select>
              </Field>
            </div>
            <div class="stage-templates">
              <strong>Suggested agents</strong>
              <TemplateChoices
                templates={templateRoster(data)}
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
  const [pref, save] = useBoardPref(user.workspaceId + "." + user.id),
    [menu, M] = useState(""),
    [workflow, W] = useState(false),
    [filter, F] = useState({}),
    [drag, D] = useState(""),
    [busy, B] = useState(false);
  const tools = useRef();
  useEffect(() => {
    if (!menu) return;
    const close = (e) => {
        if (!tools.current?.contains(e.target)) M("");
      },
      esc = (e) => {
        if (e.key === "Escape") M("");
      };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [menu]);
  const items = data.issues
    .filter(
      (i) =>
        (pref.done || i.stage !== "Done") &&
        (!filter.q ||
          (i.id + " " + i.title)
            .toLowerCase()
            .includes(filter.q.toLowerCase())) &&
        (!filter.priority || i.priority === filter.priority) &&
        (!filter.label || i.label === filter.label) &&
        (!filter.assignee || i.assignee === filter.assignee),
    )
    .sort((a, b) =>
      pref.sort === "priority"
        ? priorities.indexOf(a.priority) - priorities.indexOf(b.priority)
        : pref.sort === "title"
          ? a.title.localeCompare(b.title)
          : (b.created || 0) - (a.created || 0),
    );
  const groups = data.lanes.map((l) => ({
    ...l,
    items: items.filter((i) => laneFor(i, data.lanes).id === l.id),
  }));
  const review = data.issues.filter(
    (i) => i.stage !== "Done" && !laneFor(i, data.lanes).staff,
  ).length;
  const chief =
    data.channels.find((c) => c.id === "engineering") ||
    data.channels.find((c) => c.chief);
  async function briefing() {
    if (!chief) return;
    if (!editable) {
      go("channel", chief.id);
      return;
    }
    B(true);
    try {
      const r = await mutate("message.post", {
        channel: chief.id,
        body: "/brief",
      });
      go("channel", chief.id, r.id);
    } catch (e) {
      notify(e.message);
    } finally {
      B(false);
    }
  }
  async function drop(e, l) {
    e.preventDefault();
    D("");
    const id = e.dataTransfer.getData("application/x-relaydeck-issue"),
      i = data.issues.find((i) => i.id === id);
    if (
      !editable ||
      !i ||
      (laneFor(i, data.lanes).id === l.id && i.stage !== "Done")
    )
      return;
    try {
      await mutate("issue.update", { id, lane: l.id });
      notify(id + " moved to " + l.name + ".");
    } catch (err) {
      notify(err.message);
    }
  }
  const n = Object.values(filter).filter(Boolean).length;
  return (
    <div class="issue-board">
      <div class="page-heading board-title">
        <div>
          <div class="page-context">
            <span />
            {(data.workspace || "Workspace").toUpperCase()}
          </div>
          <h1>Issue board</h1>
        </div>
        <div class="page-actions">
          <Button icon="nodes" onClick={() => W(true)}>
            Workflow
          </Button>
          {editable && (
            <Button primary icon="plus" onClick={() => open("newIssue")}>
              New issue
            </Button>
          )}
        </div>
      </div>
      <section class="chief-banner" aria-label="Channel briefing">
        <div class="brief-copy">
          <span>
            <I n="terminal" size={15} />
            {chief?.chief?.name || "Chief of Staff"}
          </span>
          <h2>
            {review
              ? review +
                (review === 1 ? " issue" : " issues") +
                " ready for review."
              : "Your review queue is clear."}
          </h2>
          <button
            class="brief-btn"
            onClick={briefing}
            disabled={busy || !chief}
          >
            <I n="chat" size={14} />
            {busy ? "Opening…" : "Open briefing"}
            <I n="right" size={13} />
          </button>
        </div>
        <div class="brief-art" aria-hidden="true">
          <i />
          <i />
          <i />
          <ChiefMark large />
        </div>
      </section>
      <div class="board-tools" ref={tools}>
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
        <small class="board-total">
          {items.length} {items.length === 1 ? "issue" : "issues"}
        </small>
        <div class="board-options">
          <button
            class="tool-btn"
            aria-expanded={menu === "filter"}
            onClick={() => M(menu === "filter" ? "" : "filter")}
          >
            <I n="filter" size={14} />
            Filter{n > 0 ? " · " + n : ""}
          </button>
          <button
            class="tool-btn"
            aria-expanded={menu === "display"}
            onClick={() => M(menu === "display" ? "" : "display")}
          >
            <I n="settings" size={14} />
            Display
          </button>
          {menu && (
            <div
              class="board-pop"
              role="group"
              aria-label={
                menu === "filter" ? "Issue filters" : "Display options"
              }
            >
              {menu === "filter" ? (
                <>
                  <Field label="Search">
                    <input
                      autoFocus
                      value={filter.q || ""}
                      placeholder="Issue title or ID"
                      onInput={(e) => F({ ...filter, q: e.target.value })}
                    />
                  </Field>
                  {[
                    ["Priority", "priority", priorities],
                    ["Label", "label", boardLabels],
                    [
                      "Assignee",
                      "assignee",
                      [
                        ...new Set(
                          data.issues.map((i) => i.assignee).filter(Boolean),
                        ),
                      ],
                    ],
                  ].map(([name, key, values]) => (
                    <Field label={name}>
                      <select
                        value={filter[key] || ""}
                        onChange={(e) =>
                          F({ ...filter, [key]: e.target.value })
                        }
                      >
                        <option value="">All</option>
                        {values.map((v) => (
                          <option>{v}</option>
                        ))}
                      </select>
                    </Field>
                  ))}
                  <button class="btn" onClick={() => F({})}>
                    Clear filters
                  </button>
                </>
              ) : (
                <>
                  <Field label="Sort issues">
                    <select
                      value={pref.sort || "newest"}
                      onChange={(e) => save({ sort: e.target.value })}
                    >
                      <option value="newest">Newest first</option>
                      <option value="priority">Priority</option>
                      <option value="title">Title</option>
                    </select>
                  </Field>
                  {[
                    ["done", "Completed issues", false],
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
            </div>
          )}
        </div>
      </div>
      {pref.mode === "list" ? (
        <div class="board-list">
          {items.map((i) => (
            <button onClick={() => open("issue", i.id)}>
              <span class="mono">{i.id}</span>
              <strong>{i.title}</strong>
              <span class={"lane-ink " + laneFor(i, data.lanes).color}>
                {i.stage === "Done" ? "Done" : laneFor(i, data.lanes).name}
              </span>
              <Priority value={i.priority} />
            </button>
          ))}
          {!items.length && <p>No matching issues.</p>}
        </div>
      ) : (
        <div class="work-lanes">
          {groups.map((l) => (
            <section
              key={l.id}
              aria-label={l.name + " lane"}
              class={
                "work-lane lane-" +
                l.color +
                (drag === l.id ? " drop-target" : "")
              }
              onDragOver={(e) => {
                if (
                  editable &&
                  e.dataTransfer.types.includes("application/x-relaydeck-issue")
                ) {
                  e.preventDefault();
                  D(l.id);
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) D("");
              }}
              onDrop={(e) => drop(e, l)}
              onDragEnd={() => D("")}
            >
              <header>
                <span class={"lane-dot " + l.color}>
                  <I n={laneIcon[l.id] || "circle"} size={15} />
                </span>
                <h2>{l.name}</h2>
                <span class="lane-count">{l.items.length}</span>
                {editable && (
                  <button
                    class="iconbtn"
                    aria-label={"New issue in " + l.name}
                    onClick={() => open("newIssue", null, { lane: l.id })}
                  >
                    <I n="plus" size={15} />
                  </button>
                )}
              </header>
              <div class="lane-owner">
                <I n={l.staff ? "bot" : "user"} size={12} />
                {l.staff || "Human review"}
              </div>
              <div class="lane-cards">
                {l.items.map((i) => (
                  <IssueCard
                    key={i.id}
                    {...{
                      issue: i,
                      data,
                      open,
                      editable,
                      details: pref.details !== false,
                      owner: pref.owner !== false,
                    }}
                  />
                ))}
              </div>
              {editable && (
                <button
                  class="lane-add"
                  onClick={() => open("newIssue", null, { lane: l.id })}
                >
                  <I n="plus" size={14} />
                  Add issue
                </button>
              )}
            </section>
          ))}
        </div>
      )}
      {workflow && (
        <Workflow
          {...{
            data,
            mutate,
            notify,
            editable: user.demo || ["admin", "owner"].includes(user.role),
            close: () => W(false),
          }}
        />
      )}
    </div>
  );
}
