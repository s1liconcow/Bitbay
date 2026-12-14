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
  orderedTemplates,
  templateRoster,
  workflowAgent,
} from "../public/templates.js";
import { laneFor } from "../public/workflow.js";
import {
  enabledSkills,
  librarySkills,
  maxSkills,
  projectRepos,
  starterSkill,
} from "../public/skills.js";

const kinds = {
  chief: "Coordinator",
  advice: "Consultation",
  implementation: "Implementation",
};
const sessionType = (t) =>
  ({
    developer: "Delivery builder",
    security: "Security review",
    design: "Design review",
    qa: "QA review",
    release: "Release & monitoring",
  })[workflowAgent(t)?.id] || kinds[t.kind];
const canManage = (user) => user.demo || ["owner", "admin"].includes(user.role);
const localHarnesses = templateHarnesses.filter((name) => name !== "Hosted");
const connected = (p) => !p.sample && !p.awaitingPairing && Date.now() - p.seen < 110000;
const blank = {
  name: "",
  description: "",
  kind: "advice",
  systemPrompt: "",
  skills: [],
};

export function TemplateDetails({ template: t, data }) {
  const library = data.repos.find((r) => r.skillLibrary);
  return (
    <div class="template-details">
      <dl>
        {Object.entries({
          "Chat mention": "@" + templateHandle(t),
          "Session type": sessionType(t),
          ...(t.autoRoute
            ? { "Delivery routing": "Prefer a connected provider" }
            : {}),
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
                {starterSkill(library, s)?.name}{" "}
                <code>
                  {s.repo}/{s.path}
                </code>{" "}
                <small title={s.commit}>{s.commit.slice(0, 12)}</small>
                {s.enabled === false && <small> · Disabled</small>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
export function AgentTemplates({ data, user, open, go }) {
  const library = data.repos.find((r) => r.skillLibrary);
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const templates = orderedTemplates(data).filter((t) =>
    [t.name, "@" + templateHandle(t), sessionType(t), t.description].some(
      (value) => value?.toLowerCase().includes(search),
    ),
  );
  return (
    <section class="template-roster">
      <div class="roster-actions">
        <label class="input-search">
          <I n="search" size={15} />
          <input
            type="search"
            placeholder="Find by name or @handle"
            aria-label="Search agent templates"
            value={query}
            onInput={(e) => setQuery(e.target.value)}
          />
        </label>
        {library && (
          <a class="btn" href={"#repo/" + library.id}>
            <I n="book" size={15} /> Skills repository
          </a>
        )}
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
      {!data.providers.some(connected) && (
        <p class="note">
          Connect a local provider to run agents on your machine.{" "}
          <Button onClick={() => go("providers")}>View providers</Button>
        </p>
      )}
      <div class="roster-grid">
        {!templates.length && <p role="status">No agents match your search.</p>}
        {templates.map((t) => (
          <button
            key={t.id}
            class={"panel roster-card kind-" + t.kind}
            onClick={() => open("template", t.id)}
          >
            <span class="card-line">
              <span class="roster-icon">
                <I
                  n={workflowAgent(t)?.icon || templateIcons[t.kind]}
                  size={22}
                />
              </span>
              <small>v{t.revision}</small>
            </span>
            <span class="roster-kind">{sessionType(t)}</span>
            <h2>{t.name}</h2>
            <small class="mono">@{templateHandle(t)}</small>
            <p>{t.description || t.systemPrompt}</p>
            <span class="roster-meta">
              <I n="terminal" size={13} />
              {t.harness}
              {t.model && <span> · {t.model}</span>}
            </span>
            <span class="roster-skills">
              <I n="book" size={13} />
              {enabledSkills(t.skills)
                .map(
                  (s) =>
                    starterSkill(library, s)?.name || s.repo + "/" + s.path,
                )
                .join(", ") || "No skills enabled"}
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
          {sessionType(t)} · v{t.revision}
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
  const localDefaults = {
    harness: data.providers.find(connected)?.harness || localHarnesses[0],
    model: "",
    effort: "default",
    providerId: "",
    mcpServers: [],
  };
  const [v, set] = useState(() =>
    duplicate
      ? {
          ...template,
          ...(template.harness === "Hosted" ? localDefaults : {}),
          id: undefined,
          handle: undefined,
          autoRoute: undefined,
          revision: undefined,
          name: (template.name + " copy").slice(0, 64),
          kind: template.kind === "chief" ? "advice" : template.kind,
        }
      : template || { ...blank, ...localDefaults },
  );
  const update = (key, val) => set((prev) => ({ ...prev, [key]: val }));
  const { devices, models, efforts, mcpServers, valid } = templateOptions(
    data,
    v,
  );
  const missingProvider =
    v.providerId && !devices.some((p) => p.id === v.providerId);
  const needsUpdate =
    workflowAgent(v) &&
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
            disabled={!!workflowAgent(v)}
            value={v.kind}
            onChange={(e) => update("kind", e.target.value)}
          >
            {workflowAgent(v) ? (
              <option value={v.kind}>
                {sessionType(v)} · @{templateHandle(v)}
              </option>
            ) : (
              Object.keys(kinds)
                .filter((k) => k !== "chief")
                .map((k) => <option value={k}>{kinds[k]}</option>)
            )}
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
      {v.id === "release" && (
        <p class="note">
          The prompt guides release answers and consultations. Set monitoring
          rules with “Take 5 samples” or “Alert if errors &gt; 0”. Publishing
          still requires all three reviews and human approval. Deployment
          targets come from the repository.
        </p>
      )}
      <div class="field-grid">
        <Field label="Harness">
          <select
            value={v.harness === "Hosted" ? "" : v.harness}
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
            {v.harness === "Hosted" && (
              <option value="" hidden disabled>Keep current runtime</option>
            )}
            {localHarnesses.map((h) => (
              <option>{h}</option>
            ))}
          </select>
        </Field>
        {v.harness !== "Hosted" && <Field label="Provider">
          <select
            value={v.providerId}
            onChange={(e) => selectRuntime({ providerId: e.target.value })}
          >
            <option value="">
              Any compatible machine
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
        </Field>}
      </div>
      {v.harness !== "Hosted" && <div class="field-grid">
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
      </div>}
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
      {v.id === "developer" && v.harness === "Hosted" && !v.model && (
        <label class="check-line">
          <input
            type="checkbox"
            checked={!!v.autoRoute}
            onChange={(e) => update("autoRoute", e.target.checked)}
          />
          Prefer a connected provider for automatic builds. Chat stays hosted.
        </label>
      )}
      {workflowAgent(v) && v.harness !== "Hosted" && (
        <p class="note">
          The selected machine receives channel context
          {v.kind === "chief"
            ? " and proposes actions."
            : v.kind === "implementation"
              ? " and runs builds."
              : v.id === "release"
                ? " for release questions."
                : " and candidate evidence for reviews."}
          {needsUpdate
            ? " Download and restart the latest Bitbay provider."
            : " Use a trusted machine running the latest Bitbay provider."}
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
      <SkillPicker
        data={data}
        skills={v.skills}
        onChange={(skills) => update("skills", skills)}
      />
    </Form>
  );
}
function SkillPicker({ data, skills, onChange }) {
  const library = data.repos.find((r) => r.skillLibrary);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  // Show current selections first without moving a row under the pointer.
  const [initial] = useState(
    () =>
      new Set(enabledSkills(skills).map((ref) => starterSkill(library, ref))),
  );
  const active = enabledSkills(skills).length;
  const selected = new Map();
  const custom = [];
  for (const ref of skills) {
    const guide = starterSkill(library, ref);
    if (guide && !selected.has(guide)) selected.set(guide, ref);
    else custom.push(ref);
  }
  const blobs =
    library?.skillIndex?.head === library?.refs.main
      ? library?.skillIndex?.blobs
      : null;
  const catalog = library
    ? librarySkills(library).filter(
        (s) => !blobs || blobs[s.path] || selected.has(s),
      )
    : [];
  const categories = [...new Set(catalog.map((s) => s.category))].sort();
  const search = query.trim().toLowerCase();
  const visible = catalog
    .filter((s) => {
      if (filter === "enabled") {
        if (!selected.has(s) || selected.get(s).enabled === false) return false;
      } else if (filter && s.category !== filter) return false;
      return [
        s.name,
        s.description,
        s.author,
        s.tools,
        s.repo,
        s.category,
        s.id,
      ].some((value) => value.toLowerCase().includes(search));
    })
    .sort(
      (a, b) =>
        Number(initial.has(b)) - Number(initial.has(a)) ||
        a.name.localeCompare(b.name),
    );
  const edit = (ref, change) =>
    onChange(skills.map((s) => (s === ref ? { ...s, ...change } : s)));
  function toggle(ref, guide) {
    const checked = !!ref && ref.enabled !== false;
    return (
      <input
        type="checkbox"
        aria-label={guide?.name || "Enable " + ref.repo + "/" + ref.path}
        checked={checked}
        disabled={!checked && active >= maxSkills}
        onChange={(e) =>
          ref
            ? edit(ref, { enabled: e.target.checked })
            : onChange([
                ...skills,
                { repo: library.id, path: guide.path, commit: "main" },
              ])
        }
      />
    );
  }
  return (
    <section class="template-skills">
      <div class="card-line">
        <h4>Git skills</h4>
        <small aria-live="polite">
          {active} of {maxSkills} enabled
        </small>
      </div>
      <p class="note">
        New sessions load the selected Bitbay guides. Saving pins each guide to
        a commit. Disabled skills keep their pins. Tools are installed
        separately.
      </p>
      {library && (
        <>
          <div class="skill-filters">
            <input
              type="search"
              aria-label="Search skills"
              placeholder="Search skills"
              title="Search by name, author or tool"
              value={query}
              onInput={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.preventDefault();
              }}
            />
            <select
              aria-label="Filter skills"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">All skills ({catalog.length})</option>
              <option value="enabled">Enabled</option>
              {categories.map((category) => (
                <option key={category}>{category}</option>
              ))}
            </select>
          </div>
          <div
            class="skill-library"
            role="group"
            aria-label="Workspace skills"
            key={filter + "/" + search}
          >
            {!visible.length && (
              <p class="note" role="status">
                No skills match these filters.
              </p>
            )}
            {visible.map((guide) => {
              const ref = selected.get(guide);
              const pin = ref?.commit;
              const updated = blobs
                ? blobs[guide.path] && blobs[guide.path] !== ref?.blob
                : pin !== library.refs.main;
              return (
                <div class="skill-row" key={guide.path}>
                  <label>
                    {toggle(ref, guide)}
                    <span>
                      <strong>{guide.name}</strong>
                      <small>{guide.description}</small>
                      <small class="skill-tools">
                        <I n="terminal" size={12} /> {guide.tools}
                      </small>
                    </span>
                  </label>
                  <div class="skill-version">
                    <a
                      href={guide.source}
                      aria-label={guide.name + " source by " + guide.author}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {guide.author} <I n="up" size={11} />
                    </a>
                    {pin && <code title={pin}>{pin.slice(0, 8)}</code>}
                    {blobs && !blobs[guide.path] && (
                      <small>Removed on main</small>
                    )}
                    {pin && pin !== "main" && updated && (
                      <button
                        type="button"
                        onClick={() => edit(ref, { commit: "main" })}
                      >
                        Use latest
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
      {custom.map((s, n) => (
        <div class="skill-inputs" key={n}>
          {toggle(s)}
          <Field label="Skill repository">
            <select
              required
              value={s.repo}
              onChange={(e) =>
                edit(s, { repo: e.target.value, commit: "main" })
              }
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
              onInput={(e) => edit(s, { path: e.target.value })}
            />
          </Field>
          <Field label="Revision">
            <input
              required
              value={s.commit}
              placeholder="main or commit SHA"
              onInput={(e) => edit(s, { commit: e.target.value.trim() })}
            />
          </Field>
          <Button
            type="button"
            aria-label="Remove skill"
            icon="x"
            onClick={() => onChange(skills.filter((ref) => ref !== s))}
          />
        </div>
      ))}
      <Button
        type="button"
        disabled={
          !data.repos.length ||
          custom.length >= maxSkills ||
          active >= maxSkills
        }
        icon="plus"
        onClick={() =>
          onChange([
            ...skills,
            { repo: library?.id || data.repos[0].id, path: "", commit: "main" },
          ])
        }
      >
        Add Git skill
      </Button>
    </section>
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
  const projects = projectRepos(data);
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
      disabled={!issue || !ids.length || !projects.length}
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
          defaultValue={issue?.flow?.repo || projects[0]?.id}
        >
          {projects.map((r) => (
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
      {!projects.length && (
        <p class="note">Create a workspace repository to delegate work.</p>
      )}
    </Form>
  );
}
