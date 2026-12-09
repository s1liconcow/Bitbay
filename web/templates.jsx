import { h } from "preact";
import { useState } from "preact/hooks";
import { Button, I, Pill } from "./ui.jsx";
import { Field, Form } from "./pages.jsx";
import {
  cloudModels,
  effortChoices,
  mcpHarness,
  templateHarnesses,
  templateHandle,
  templateIcons,
  templateRoster,
} from "../public/templates.js";
import { laneFor } from "../public/workflow.js";

const kinds = {
  chief: "Coordinator",
  advice: "Consultation",
  implementation: "Implementation",
};
const canManage = (user) => user.demo || ["owner", "admin"].includes(user.role);
const blank = {
  name: "",
  description: "",
  kind: "advice",
  systemPrompt: "",
  harness: "Hosted",
  providerId: "",
  model: "",
  effort: "default",
  skills: [],
  mcpServers: [],
};

export function TemplateDetails({ template: t, data }) {
  return (
    <div class="template-details">
      <dl>
        {Object.entries({
          "Chat mention":
            "@" + (t.kind === "chief" ? "chief" : templateHandle(t)),
          "Session type": kinds[t.kind],
          Harness: t.harness,
          Provider:
            t.harness === "Hosted"
              ? "Workspace cloud"
              : t.providerId
                ? data.providers.find((p) => p.id === t.providerId)?.name ||
                  t.providerId
                : "Any compatible machine",
          Model: t.model || "Provider default",
          "Thinking effort": t.effort,
          "MCP servers": t.mcpServers.join(", ") || "None",
        }).map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <h4>System prompt</h4>
      <pre>{t.systemPrompt}</pre>
      {t.skills.length > 0 && (
        <>
          <h4>Git skills</h4>
          <ul>
            {t.skills.map((s) => (
              <li key={s.repo + s.path}>
                <code>
                  {s.repo}/{s.path}
                </code>{" "}
                <small title={s.commit}>{s.commit.slice(0, 12)}</small>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
export function AgentTemplates({ data, user, open }) {
  return (
    <section class="template-roster">
      <div class="roster-actions">
        {user.role !== "viewer" && (
          <Button icon="play" onClick={() => open("delegate")}>
            Delegate work
          </Button>
        )}
        {canManage(user) && (
          <Button icon="plus" primary onClick={() => open("editTemplate")}>
            New template
          </Button>
        )}
      </div>
      <div class="roster-grid">
        {templateRoster(data).map((t) => (
          <button
            key={t.id}
            class={"panel roster-card kind-" + t.kind}
            onClick={() => open("template", t.id)}
          >
            <span class="card-line">
              <span class="roster-icon">
                <I n={templateIcons[t.kind]} size={22} />
              </span>
              <small>v{t.revision}</small>
            </span>
            <span class="roster-kind">{kinds[t.kind]}</span>
            <h2>{t.name}</h2>
            <p>{t.description || t.systemPrompt}</p>
            <span class="roster-meta">
              <I n="terminal" size={13} />
              {t.harness}
              {t.model && <span> · {t.model}</span>}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
export function TemplateProfile({ template: t, data, user, open }) {
  return (
    <div class="dialog-body">
      <header class="template-heading">
        <Pill>
          {kinds[t.kind]} · v{t.revision}
        </Pill>
        <h3>{t.name}</h3>
        <p>{t.description}</p>
      </header>
      <TemplateDetails template={t} data={data} />
      {canManage(user) && (
        <footer class="roster-actions">
          <Button icon="copy" onClick={() => open("copyTemplate", t.id)}>
            Duplicate
          </Button>
          <Button
            primary
            icon="edit"
            onClick={() => open("editTemplate", t.id)}
          >
            Edit template
          </Button>
        </footer>
      )}
    </div>
  );
}
export function TemplateEditor({
  template,
  duplicate,
  data,
  mutate,
  open,
  notify,
}) {
  const [v, set] = useState(() =>
    duplicate
      ? {
          ...template,
          id: undefined,
          revision: undefined,
          name: (template.name + " copy").slice(0, 64),
          kind: template.kind === "chief" ? "advice" : template.kind,
        }
      : template || blank,
  );
  const [aliases, setAliases] = useState(v.mcpServers.join(", "));
  const update = (key, val) => set((prev) => ({ ...prev, [key]: val }));
  const devices = data.providers.filter(
    (p) => p.harness === v.harness && !p.sample,
  );
  const catalogs = devices
    .filter((p) => !v.providerId || p.id === v.providerId)
    .map((p) => p.catalog)
    .filter(Boolean);
  const models =
      v.harness === "Hosted"
        ? (data.hostedModel ? [data.hostedModel] : cloudModels).map(
            (model) => ({ model, efforts: ["default"] }),
          )
        : catalogs.flatMap((c) => c.models),
    known = models.filter((r) => r.model === v.model);
  const efforts = effortChoices[v.harness].filter(
    (e) =>
      e === "default" ||
      !known.length ||
      known.some((r) => r.efforts.includes(e)),
  );
  const options = [...new Set(catalogs.flatMap((c) => c.mcpServers))];
  function setSkill(index, key, value) {
    update(
      "skills",
      v.skills.map((s, n) => (index === n ? { ...s, [key]: value } : s)),
    );
  }
  return (
    <Form
      label="Save template"
      submit={async () => {
        const result = await mutate("template.save", {
          ...v,
          mcpServers: mcpHarness(v.harness)
            ? aliases
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
            : [],
        });
        notify("Agent template saved.");
        open("template", result.id);
      }}
    >
      <div class="field-grid">
        <Field label="Name">
          <input
            data-focus
            required
            maxLength={64}
            value={v.name}
            onInput={(e) => update("name", e.target.value)}
          />
        </Field>
        <Field label="Session type">
          <select
            disabled={v.kind === "chief"}
            value={v.kind}
            onChange={(e) => update("kind", e.target.value)}
          >
            {Object.keys(kinds)
              .filter((k) =>
                v.kind === "chief" ? k === "chief" : k !== "chief",
              )
              .map((k) => (
                <option value={k}>{kinds[k]}</option>
              ))}
          </select>
        </Field>
      </div>
      <Field label="Description">
        <input
          value={v.description}
          maxLength={240}
          onInput={(e) => update("description", e.target.value)}
          placeholder="When should the chief delegate to this agent?"
        />
      </Field>
      <Field label="System prompt">
        <textarea
          required
          rows={4}
          maxLength={10000}
          value={v.systemPrompt}
          onInput={(e) => update("systemPrompt", e.target.value)}
        />
      </Field>
      <div class="field-grid">
        <Field label="Harness">
          <select
            value={v.harness}
            disabled={v.kind === "chief"}
            onChange={(e) => {
              set({
                ...v,
                harness: e.target.value,
                providerId: "",
                model: "",
                effort: "default",
                mcpServers: [],
              });
              setAliases("");
            }}
          >
            {templateHarnesses.map((h) => (
              <option>{h}</option>
            ))}
          </select>
        </Field>
        <Field label="Provider">
          <select
            disabled={v.harness === "Hosted"}
            value={v.providerId}
            onChange={(e) => update("providerId", e.target.value)}
          >
            <option value="">
              {v.harness === "Hosted"
                ? data.hostedModel
                  ? "Vertex AI"
                  : "Cloudflare Workers AI"
                : "Any compatible machine"}
            </option>
            {devices.map((p) => (
              <option value={p.id}>{p.name}</option>
            ))}
          </select>
        </Field>
      </div>
      <div class="field-grid">
        <Field label="Model">
          <input
            list="template-models"
            value={v.model}
            placeholder="Provider default"
            maxLength={120}
            onInput={(e) =>
              set({ ...v, model: e.target.value.trim(), effort: "default" })
            }
          />
          <datalist id="template-models">
            {[...new Set(models.map((r) => r.model))].map((m) => (
              <option value={m} />
            ))}
          </datalist>
        </Field>
        <Field label="Thinking effort">
          <select
            value={v.effort}
            disabled={!v.model || efforts.length === 1}
            onChange={(e) => update("effort", e.target.value)}
          >
            {efforts.map((e) => (
              <option>{e}</option>
            ))}
          </select>
        </Field>
      </div>
      {mcpHarness(v.harness) && (
        <Field label="MCP servers">
          <input
            value={aliases}
            onInput={(e) => setAliases(e.target.value)}
            placeholder="Comma-separated provider aliases"
          />
          <small>
            {options.length
              ? "Available on linked machines: " + options.join(", ")
              : "Enter aliases from the provider’s local MCP configuration."}
          </small>
        </Field>
      )}
      <section class="template-skills">
        <h4>Git skills</h4>
        <p class="note">
          Choose a SKILL.md in a workspace repository. Saving resolves main to a
          commit so every session loads the same instructions.
        </p>
        {v.skills.map((s, n) => (
          <div class="skill-inputs" key={n}>
            <Field label="Skill repository">
              <select
                required
                value={s.repo}
                onChange={(e) => setSkill(n, "repo", e.target.value)}
              >
                {data.repos.map((r) => (
                  <option value={r.id}>{r.name}</option>
                ))}
              </select>
            </Field>
            <Field label="Skill path">
              <input
                required
                value={s.path}
                placeholder="skills/design/SKILL.md"
                onInput={(e) => setSkill(n, "path", e.target.value)}
              />
            </Field>
            <Field label="Revision">
              <input
                required
                value={s.commit}
                placeholder="main or commit SHA"
                onInput={(e) => setSkill(n, "commit", e.target.value.trim())}
              />
            </Field>
            <Button
              type="button"
              aria-label="Remove skill"
              icon="x"
              onClick={() =>
                update(
                  "skills",
                  v.skills.filter((_, i) => i !== n),
                )
              }
            />
          </div>
        ))}
        <Button
          type="button"
          disabled={!data.repos.length || v.skills.length >= 6}
          icon="plus"
          onClick={() =>
            update("skills", [
              ...v.skills,
              { repo: data.repos[0].id, path: "", commit: "main" },
            ])
          }
        >
          Add Git skill
        </Button>
      </section>
    </Form>
  );
}
export function TemplateChoices({ templates, ids, onChange }) {
  return (
    <div class="template-choices">
      {templates
        .filter((t) => t.kind !== "chief")
        .map((t) => (
          <label key={t.id}>
            <input
              type="checkbox"
              checked={ids.includes(t.id)}
              disabled={ids.length >= 6 && !ids.includes(t.id)}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...ids, t.id]
                    : ids.filter((id) => id !== t.id),
                )
              }
            />
            {t.name}
          </label>
        ))}
    </div>
  );
}
export function DelegationForm({ data, initialIssue, mutate, open, notify }) {
  const roster = templateRoster(data);
  const initial = initialIssue || data.issues[0];
  const suggestions = (issue) =>
    (issue && laneFor(issue, data.lanes)?.templates) || [];
  const [issueId, setIssue] = useState(initial?.id || ""),
    [ids, select] = useState(() => suggestions(initial));
  const issue = data.issues.find((i) => i.id === issueId);
  return (
    <Form
      label={
        ids.length > 1
          ? "Delegate to " + ids.length + " agents"
          : "Delegate work"
      }
      icon="play"
      disabled={!issue || !ids.length || !data.repos.length}
      submit={async (b) => {
        const r = await mutate("agent.delegate", {
          ...b,
          issue: issueId,
          templateIds: ids,
        });
        notify(
          r.runs.length +
            " session" +
            (r.runs.length === 1 ? "" : "s") +
            " queued.",
        );
        open(
          r.runs.length === 1 ? "run" : "issue",
          r.runs.length === 1 ? r.id : issueId,
        );
      }}
    >
      <Field label="Issue">
        <select
          required
          value={issueId}
          onChange={(e) => {
            setIssue(e.target.value);
            select(
              suggestions(data.issues.find((i) => i.id === e.target.value)),
            );
          }}
        >
          {data.issues.map((i) => (
            <option value={i.id}>
              {i.id} · {i.title}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Repository">
        <select
          key={issueId}
          name="repo"
          required
          defaultValue={issue?.flow?.repo || data.repos[0]?.id}
        >
          {data.repos.map((r) => (
            <option value={r.id}>{r.name}</option>
          ))}
        </select>
      </Field>
      <fieldset class="template-select">
        <legend>Worker templates</legend>
        <TemplateChoices templates={roster} ids={ids} onChange={select} />
        {suggestions(issue).length > 0 && (
          <p class="note">
            Suggested for {laneFor(issue, data.lanes).name}:{" "}
            {suggestions(issue)
              .map((id) => roster.find((t) => t.id === id)?.name)
              .filter(Boolean)
              .join(", ")}
            .
          </p>
        )}
      </fieldset>
      <Field label="Assignment">
        <textarea
          name="prompt"
          rows={3}
          maxLength={5000}
          placeholder="Use the issue description, or give these agents a specific assignment."
        />
      </Field>
      {!data.repos.length && (
        <p class="note">Create a workspace repository to delegate work.</p>
      )}
    </Form>
  );
}
