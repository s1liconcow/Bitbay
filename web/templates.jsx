import { h } from "preact";
import { useState } from "preact/hooks";
import { Button, I, Pill } from "./ui.jsx";
import { Field, Form } from "./pages.jsx";
import {
  templateOptions,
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
  const update = (key, val) => set((prev) => ({ ...prev, [key]: val }));
  const { devices, models, efforts, mcpServers, valid } = templateOptions(
    data,
    v,
  );
  const missingProvider =
    v.providerId && !devices.some((p) => p.id === v.providerId);
  const needsUpdate =
    v.kind === "chief" &&
    devices.length > 0 &&
    !devices.some(
      (p) => (!v.providerId || p.id === v.providerId) && p.protocol >= 5,
    );
  const missingModel = v.model && !models.includes(v.model);
  const missingEffort = !efforts.includes(v.effort);
  function selectRuntime(change) {
    const next = { ...v, ...change };
    let choices = templateOptions(data, next);
    if (next.model && !choices.models.includes(next.model)) {
      next.model = "";
      choices = templateOptions(data, next);
    }
    if (!choices.efforts.includes(next.effort))
      next.effort = choices.efforts[0];
    const supported = templateOptions(data, {
      ...next,
      mcpServers: [],
    }).mcpServers;
    next.mcpServers = next.mcpServers.filter((name) =>
      supported.includes(name),
    );
    set(next);
  }
  function setSkill(index, key, value) {
    update(
      "skills",
      v.skills.map((s, n) => (index === n ? { ...s, [key]: value } : s)),
    );
  }
  return (
    <Form
      label="Save template"
      disabled={!valid}
      submit={async () => {
        const result = await mutate("template.save", v);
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
            onChange={(e) =>
              selectRuntime({
                harness: e.target.value,
                providerId: "",
                model: "",
                effort: "default",
                mcpServers: [],
              })
            }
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
            onChange={(e) => selectRuntime({ providerId: e.target.value })}
          >
            <option value="">
              {v.harness === "Hosted"
                ? data.hostedModel
                  ? "Vertex AI"
                  : "Cloudflare Workers AI"
                : "Any compatible machine"}
            </option>
            {missingProvider && (
              <option value={v.providerId} disabled>
                Provider removed
              </option>
            )}
            {devices.map((p) => (
              <option value={p.id}>{p.name}</option>
            ))}
          </select>
        </Field>
      </div>
      <div class="field-grid">
        <Field label="Model">
          <select
            value={v.model}
            disabled={!models.length && !missingModel}
            onChange={(e) =>
              selectRuntime({ model: e.target.value, effort: "default" })
            }
          >
            <option value="">Provider default</option>
            {missingModel && (
              <option value={v.model} disabled>
                {v.model} (unavailable)
              </option>
            )}
            {models.map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Thinking effort">
          <select
            value={v.effort}
            disabled={
              !v.model ||
              !efforts.length ||
              (efforts.length === 1 && !missingEffort)
            }
            onChange={(e) => selectRuntime({ effort: e.target.value })}
          >
            {missingEffort && (
              <option value={v.effort} disabled>
                {v.effort} (unavailable)
              </option>
            )}
            {efforts.map((e) => (
              <option key={e} value={e}>
                {e === "default" ? "Provider default" : e}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {!valid && (
        <p class="form-error" role="alert">
          This configuration is unavailable. Choose a supported combination or
          use provider defaults.
        </p>
      )}
      {!models.length && (
        <p class="note">
          Link and run a {v.harness} provider to see available models and
          thinking efforts.
        </p>
      )}
      {v.kind === "chief" && v.harness !== "Hosted" && (
        <p class="note">
          The selected machine receives channel context and proposes actions.
          {needsUpdate
            ? "Download and restart the latest Bitbay provider before asking the chief."
            : "Use a trusted machine running the latest Bitbay provider."}
        </p>
      )}
      {mcpHarness(v.harness) && (
        <fieldset class="template-select">
          <legend>MCP servers</legend>
          <div class="template-choices">
            {[...new Set([...mcpServers, ...v.mcpServers])].map((name) => (
              <label key={name}>
                <input
                  type="checkbox"
                  checked={v.mcpServers.includes(name)}
                  disabled={
                    v.mcpServers.length >= 8 && !v.mcpServers.includes(name)
                  }
                  onChange={(e) =>
                    update(
                      "mcpServers",
                      e.target.checked
                        ? [...v.mcpServers, name]
                        : v.mcpServers.filter((n) => n !== name),
                    )
                  }
                />
                {name}
                {!mcpServers.includes(name) && " (unavailable)"}
              </label>
            ))}
          </div>
          {!mcpServers.length && !v.mcpServers.length && (
            <p class="note">No MCP servers advertised for this selection.</p>
          )}
        </fieldset>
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
