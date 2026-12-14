import { Buffer } from "node:buffer";
import { byId, check, choice, field, Problem } from "./domain.js";
import { GitStore, ensureRepo, validPath } from "./git.js";
import { readState, transact } from "./state.js";
import {
  enabledSkills,
  maxSkills,
  maxSkillBytes,
  starterSkill,
  starterSkills,
} from "../public/skills.js";
import {
  hostedCatalog,
  effortChoices,
  mcpHarness,
  templateHarnesses,
  templateHandle,
  templateOptions,
  supportsModel,
  templateRoster,
  workflowAgent,
} from "../public/templates.js";

const oid = /^[a-f0-9]{40}$/;
const modelId = /^[@a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,119}$/;
const mcpId = /^[a-z][a-z0-9_-]{0,47}$/;

function names(list, pattern, limit, label) {
  check(
    Array.isArray(list) &&
      list.length <= limit &&
      list.every((v) => typeof v === "string" && pattern.test(v)),
    "Invalid " + label + ".",
  );
  check(new Set(list).size === list.length, "Duplicate " + label + ".");
  return list;
}
export function selectedTemplates(s, ids, allowEmpty = false) {
  check(
    Array.isArray(ids) &&
      ids.length <= 6 &&
      (allowEmpty || ids.length > 0) &&
      new Set(ids).size === ids.length,
    "Choose up to six distinct worker templates.",
  );
  return ids.map((id) => {
    const t = byId(templateRoster(s), id, "Agent template");
    check(
      t.kind !== "chief",
      "The channel chief delegates to worker templates.",
    );
    return t;
  });
}
async function pinSkill(storage, ref, repositories, previous) {
  check(
    ref &&
      typeof ref.repo === "string" &&
      typeof ref.path === "string" &&
      validPath(ref.path) &&
      /(^|\/)SKILL\.md$/.test(ref.path),
    "Choose a repository path ending in SKILL.md.",
  );
  check(
    ref.enabled === undefined || typeof ref.enabled === "boolean",
    "Skill enabled must be true or false.",
  );
  // A toggle can reuse a previously validated immutable pin. Never trust
  // client-supplied blob IDs or byte counts, and always resolve main afresh.
  const saved = previous?.find(
    (s) =>
      s.repo === ref.repo && s.path === ref.path && s.commit === ref.commit,
  );
  if (saved && oid.test(saved.commit)) {
    const { repo, path, commit, blob, bytes } = saved;
    return {
      repo,
      path,
      commit,
      blob,
      bytes,
      ...(ref.enabled === false ? { enabled: false } : {}),
    };
  }
  // Several guides can be the very first use of the same repository.
  if (!repositories.has(ref.repo))
    repositories.set(ref.repo, ensureRepo(storage, ref.repo));
  const repo = await repositories.get(ref.repo);
  const commit =
    !ref.commit || ref.commit === "main" ? repo.refs.main : ref.commit;
  check(
    typeof commit === "string" && oid.test(commit),
    "Use main or a full Git commit SHA for a skill.",
  );
  const db = new GitStore(storage, repo.id);
  const file = await db.entryAt(commit, ref.path);
  check(
    file && ["100644", "100755"].includes(file.mode),
    "Skill file was not found at the selected commit.",
    404,
  );
  const { type, body } = await db.object(file.oid);
  check(
    type === "blob" && body.length && body.length <= 16384 && !body.includes(0),
    "Use a non-empty SKILL.md of up to 16 KiB.",
  );
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    check(false, "SKILL.md must contain UTF-8 text.");
  }
  return {
    repo: repo.id,
    path: ref.path,
    commit,
    blob: file.oid,
    bytes: body.length,
    ...(ref.enabled === false ? { enabled: false } : {}),
  };
}
export async function saveTemplate(storage, user, b, receipt, hostedModel) {
  const before = (await readState(storage)).state;
  const priorReceipt = before.receipts.find((r) => r.id === receipt);
  if (priorReceipt) return { state: before, result: priorReceipt.result };
  const apply = await prepareTemplate(storage, before, user, b, hostedModel);
  return transact(storage, receipt, apply);
}

// The Chief edits only requested fields and pins the existing revisions before
// saving. Validate every target before committing the entire roster in one CAS.
export async function editTemplates(storage, user, action, receipt, hostedModel) {
  const { state } = await readState(storage);
  const prior = state.receipts.find((r) => r.id === receipt);
  if (prior) return { state, result: prior.result };
  const roster = templateRoster(state);
  const bulk = action.type === "template.configure";
  const fields = ["harness", "providerId", "model", "effort", "mcpServers", "autoRoute"];
  if (!bulk) fields.push("name", "description", "kind", "systemPrompt", "skills");
  const changes = Object.fromEntries(fields.filter(k => Object.hasOwn(action, k)).map(k => [k, action[k]]));
  check(Object.keys(changes).length, "Specify which template settings to change.");
  if (!bulk && !action.id) return saveTemplate(storage, user, changes, receipt, hostedModel);
  const ids = bulk ? action.templateIds : [action.id];
  const all = bulk && action.all === true;
  check(all ? ids === undefined : Array.isArray(ids) && ids.length && ids.length <= roster.length &&
    new Set(ids).size === ids.length, "Select distinct template IDs or explicitly choose all templates.");
  const targets = all ? roster : ids.map(id => byId(roster, id, "Agent template"));
  const apply = await Promise.all(targets.map(t => {
    const switched = changes.harness && changes.harness !== t.harness;
    const patch = {
      ...t,
      ...(switched && { providerId: "", model: "", autoRoute: false }),
      ...(switched || (changes.model !== undefined && changes.model !== t.model) ? { effort: "default" } : {}),
      ...changes,
    };
    if (!patch.model && patch.effort && patch.effort !== "default" && patch.harness !== "Hosted") {
      const rows = state.providers
        .filter(p => !p.sample && p.harness === patch.harness && (!patch.providerId || p.id === patch.providerId))
        .flatMap(p => p.catalog?.models || [])
        .filter(r => r.efforts.includes(patch.effort));
      const defaults = rows.filter(r => r.isDefault);
      const choices = new Set((defaults.length ? defaults : rows).map(r => r.model));
      check(choices.size === 1, "Choose an available model for this thinking effort.");
      patch.model = [...choices][0];
    }
    if (action.revision !== undefined && !bulk) patch.revision = action.revision;
    return prepareTemplate(storage, state, user, patch, hostedModel);
  }));
  return transact(storage, receipt, s => {
    if (all) check(templateRoster(s).length === targets.length, "The template list changed. Try again.", 409);
    const saved = apply.map(fn => fn(s));
    if (targets.some(t => t.id === "chief")) {
      const chief = byId(s.agentTemplates, "chief", "Chief of Staff");
      check(chief.harness === "Hosted" || s.providers.some(p => !p.sample && canClaimTemplate(p, chief)),
        "Link a compatible provider before moving the Chief of Staff to this harness.", 409);
    }
    return bulk ? { templates: saved.map(t => t.id) } : saved[0];
  });
}

async function prepareTemplate(storage, before, user, b, hostedModel) {
  const id = b.id || "agent-" + crypto.randomUUID();
  const prior = templateRoster(before).find((t) => t.id === id);
  check(b.id ? !!prior : !b.revision, "Agent template was not found.", 404);
  if (prior)
    check(
      b.revision === prior.revision,
      "This template changed. Reopen it before saving.",
      409,
    );
  const chief = id === "chief";
  const harness = choice(b.harness, templateHarnesses, "harness");
  const kind = choice(
    b.kind,
    prior && workflowAgent(prior) ? [prior.kind] : ["advice", "implementation"],
    "session type",
  );
  const model = b.model ?? "";
  check(
    typeof model === "string" && (!model || modelId.test(model)),
    "Choose an available model.",
  );
  const effort = choice(
    b.effort ?? "default",
    effortChoices[harness],
    "thinking effort",
  );
  check(
    effort === "default" || !!model,
    "Choose a model when pinning a thinking effort.",
  );
  const mcpServers = names(b.mcpServers || [], mcpId, 8, "MCP server names");
  check(
    !mcpServers.length || mcpHarness(harness),
    "Select Claude Code or Codex CLI for MCP servers.",
  );
  const refs = b.skills ?? [];
  const library = before.repos.find((r) => r.skillLibrary);
  check(
    Array.isArray(refs) &&
      refs.length <= maxSkills + starterSkills.length &&
      refs.every((ref) => ref && typeof ref === "object") &&
      enabledSkills(refs).length <= maxSkills &&
      refs.filter((ref) => !starterSkill(library, ref)).length <= maxSkills,
    "Save up to six custom skills and enable up to six skills at a time.",
  );
  const repositories = new Map();
  const skills = await Promise.all(
    refs.map((ref) => pinSkill(storage, ref, repositories, prior?.skills)),
  );
  check(
    enabledSkills(skills).reduce((n, ref) => n + ref.bytes, 0) <=
      maxSkillBytes &&
      new Set(skills.map((ref) => ref.repo + "/" + ref.path)).size ===
        skills.length,
    "Use unique skills totaling at most 32 KiB.",
  );
  const template = {
    id,
    name: field(b.name, "template name", 64),
    description: String(b.description || "")
      .trim()
      .slice(0, 240),
    kind,
    harness,
    ...(id === "developer" &&
    harness === "Hosted" &&
    !model &&
    b.autoRoute === true
      ? { autoRoute: true }
      : {}),
    systemPrompt: field(b.systemPrompt, "system prompt", 10000),
    model,
    effort,
    providerId: b.providerId || "",
    mcpServers,
    skills,
    revision: (prior?.revision || 0) + 1,
    updatedBy: user.id,
  };
  if (!chief) template.handle = templateHandle(prior || template);
  return (s) => {
    const roster = templateRoster(s);
    const current = roster.find((t) => t.id === id);
    if (b.id)
      check(
        current && b.revision === current.revision,
        "This template changed. Reopen it before saving.",
        409,
      );
    else
      check(
        roster.length < 48,
        "This workspace has reached its limit of 48 templates.",
        409,
      );
    check(
      !roster.some(
        (t) =>
          t.id !== id && t.name.toLowerCase() === template.name.toLowerCase(),
      ),
      "A template already has this name.",
      409,
    );
    if (template.providerId) {
      const provider = byId(
        s.providers,
        template.providerId,
        "Linked provider",
      );
      check(
        harness !== "Hosted" &&
          provider.harness === harness &&
          !provider.sample,
        "Choose a linked provider for this harness.",
      );
    }
    check(
      templateOptions({ providers: s.providers, hostedModel }, template).valid,
      "Choose a model, thinking effort and MCP servers available together on the selected provider.",
    );
    s.agentTemplates = current
      ? roster.map((t) => (t.id === id ? template : t))
      : [...roster, template];
    return { id, revision: template.revision };
  };
}
export function configureTemplate(s, template) {
  if (template.providerId) {
    const p = s.providers.find(
      (p) => p.id === template.providerId && p.harness === template.harness,
    );
    check(
      p,
      "This template’s provider was removed. Choose another provider before dispatching.",
      409,
    );
  }
  return {
    template: structuredClone(template),
    executor: template.harness === "Hosted" ? "hosted" : "local",
    harness: template.harness === "Hosted" ? "Hosted AI" : template.harness,
    ...(template.providerId ? { targetProvider: template.providerId } : {}),
  };
}
export async function templateInstructions(storage, t) {
  if (!t) return "";
  const sections = await Promise.all(
    enabledSkills(t.skills).map(async (skill) => {
      const { body } = await new GitStore(storage, skill.repo).object(
        skill.blob,
      );
      return (
        "Skill: " +
        skill.repo +
        "/" +
        skill.path +
        " @ " +
        skill.commit +
        "\n" +
        Buffer.from(body).toString("utf8")
      );
    }),
  );
  if (t.id === "release")
    sections.push(`Use the repository's release target and approved commit. Explain the target, evidence and next action. Never run deployment tools from chat or a consultation. Only the review and human approval workflow can ship.
For rollout plans, check target identity, artifact compatibility, migrations and rollback readiness. Recommend staged health checks before promotion, canary steps where traffic splitting is supported, and a verified return to the previous version on failure. Use revisions or slots for AWS, Google Cloud and Azure, preview promotion for Vercel, version traffic for Cloudflare Workers, healthy Machine replacements for Fly.io and atomic release directories for SSH. Other MCP servers need explicit tool mappings on a linked Release runner. Do not assume these capabilities are configured. Distinguish packaging, deployment and measured health. Never request credentials in chat.`);
  return [t.systemPrompt, ...sections].join("\n\n");
}
export function hostedModel(ctx, t) {
  const catalog = hostedCatalog(ctx.hostedModel);
  const row = t?.model ? catalog.find((r) => r.model === t.model) : catalog[0];
  check(
    row && row.efforts.includes(t?.effort || "default"),
    "The template model or thinking effort is unavailable on this hosted backend.",
    422,
  );
  return row;
}
export async function hostedInference(ctx, template, input) {
  const { model, api } = hostedModel(ctx, template);
  const effort = template?.effort !== "default" && template?.effort;
  const schema = input.response_format?.json_schema;
  if (api === "responses") {
    const result = await ctx.ai.run(model, {
      input: [
        {
          role: "system",
          content:
            input.messages[0].content +
            (schema
              ? "\nReturn only JSON matching this schema: " +
                JSON.stringify(schema)
              : ""),
        },
        input.messages[1],
      ],
      max_output_tokens: input.max_tokens + 8192,
      ...(schema ? { response_format: input.response_format } : {}),
      ...(ctx.progress && { stream: true }),
      ...(effort && { reasoning: { effort } }),
    });
    return (
      result.output
        ?.find((item) => item.type === "message")
        ?.content?.find((part) => part.type === "output_text")?.text ??
      result.response
    );
  }
  if (api === "chat") {
    const result = await ctx.ai.run(model, {
      messages: input.messages,
      max_completion_tokens: input.max_tokens + 8192,
      ...(effort && { reasoning_effort: effort }),
      ...(schema
        ? {
            response_format: {
              type: "json_schema",
              json_schema: { name: "bitbay", schema },
            },
          }
        : {}),
    });
    return result.choices?.[0]?.message?.content ?? result.response;
  }
  return (await ctx.ai.run(model, input)).response;
}
// Protocol 5 supports a JSON response in an empty checkout. Non-chief turns
// receive no task credential, and their answers never enter the action planner.
export function localInference(state, job, template, messages, schema) {
  check(!job.planner, "The linked provider did not respond in time.", 408);
  if (job.plannerResult) {
    check(
      !job.plannerResult.failed,
      "The linked provider could not answer.",
      422,
    );
    try {
      return { response: JSON.parse(job.plannerResult.answer) };
    } catch {
      throw new Problem("The linked provider returned invalid JSON.", 422);
    }
  }
  check(
    state.providers.some(
      (p) => !p.sample && p.protocol >= 5 && canClaimTemplate(p, template),
    ),
    "No matching provider. Start the latest Bitbay provider or update the agent template.",
    409,
  );
  return {
    planner: {
      systemInstructions:
        messages[0].content +
        "\nReturn only JSON matching this schema: " +
        JSON.stringify(schema),
      prompt: messages[1].content,
    },
  };
}
export function providerCatalog(b, harness) {
  const rows = b.models || [];
  check(
    Array.isArray(rows) && rows.length <= 128,
    "Invalid provider model catalog.",
  );
  const models = rows
    .filter((r) => r && r.harness === harness)
    .map((r) => {
      check(
        typeof r.model === "string" && modelId.test(r.model),
        "Invalid provider model identifier.",
      );
      const efforts = names(
        r.efforts || ["default"],
        /^(default|none|minimal|low|medium|high|xhigh|max|ultra)$/,
        9,
        "model efforts",
      );
      return {
        model: r.model,
        efforts,
        ...(r.isDefault === true ? { isDefault: true } : {}),
        ...(efforts.includes(r.defaultEffort)
          ? { defaultEffort: r.defaultEffort }
          : {}),
      };
    });
  return {
    models,
    mcpServers: mcpHarness(harness)
      ? names(b.mcpServers || [], mcpId, 64, "advertised MCP servers")
      : [],
  };
}
export function canClaimTemplate(p, t) {
  if (!t) return true;
  // Automatic builds have no pinned runtime and predate template support.
  if (t.kind === "implementation" && t.autoRoute && t.harness !== "Hosted")
    return (
      p.protocol >= 2 &&
      p.harness === t.harness &&
      (!t.providerId || p.id === t.providerId)
    );
  return (
    p.harness === t.harness &&
    p.protocol >= (t.kind === "chief" ? 5 : 4) &&
    (!t.providerId || t.providerId === p.id) &&
    (!t.model || p.catalog?.models.some((row) => supportsModel(row, t))) &&
    t.mcpServers.every((name) => p.catalog?.mcpServers.includes(name))
  );
}
export function providerRuntime(provider, template) {
  const row = provider.catalog?.models.find((m) =>
    template.model ? supportsModel(m, template) : m.isDefault,
  );
  return {
    provider: provider.name,
    model: template.model || row?.model || "",
    effort:
      template.effort === "default"
        ? row?.defaultEffort || "default"
        : template.effort,
  };
}
