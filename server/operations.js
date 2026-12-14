import { issueContext } from "./issue-context.js";
import { recordActivity } from "./activity.js";
import { advanceDemo, queueDemoRun } from "./demo-runs.js";
import {
  saveTemplate,
  editTemplates,
  selectedTemplates,
  providerCatalog,
  canClaimTemplate,
  providerRuntime,
  templateInstructions,
} from "./templates.js";
import { declaredFiles, requiredFiles } from "./requirements.js";
import { cloudflareTarget } from "./cloudflare.js";
import {
  delegateTemplates,
  finishDelegation,
  startFlow,
  resumeWaiting,
  approve,
  launchRelease,
  revision,
  sessionControl,
  completeBuild,
  currentRun,
  reconcileBoard,
  designContext,
  markFailure,
  logRun,
  finishAdapter,
  recordRollout,
  schedule,
} from "./delivery.js";
import { recordMessage } from "./chat.js";
import {
  check,
  field,
  choice,
  byId,
  harnesses,
  stages,
  priorities,
} from "./domain.js";
import { chatAction, getChannel } from "./chat.js";
import {
  defaultLanes,
  boardLanes,
  deliveryLanes,
  boardLabels,
  boardColors,
  laneFor,
} from "../public/workflow.js";
import { recall, memoryGuidance } from "./memory.js";
import { activeSeat, randomToken, tokenHash, readAuth } from "./auth-store.js";
import { recordProviderUsage } from "../public/usage.js";
import { hasRole } from "../public/permissions.js";
import { activeLease, event, providerSessions, transact, readState } from "./state.js";
import { ensureRepo, editFile } from "./git.js";
import { saveBranding, changeTheme } from "./branding.js";
import { projectRepos } from "../public/skills.js";
import { releaseRunner, rolloutCatalog } from "../public/rollouts.js";
const slug = (value) => {
  const s = field(value, "a name", 60).toLowerCase();
  check(
    /^[a-z0-9][a-z0-9-]*$/.test(s),
    "Use lowercase letters, numbers and hyphens.",
  );
  return s;
};
export function newRepoName(s, value) {
  const name = slug(value);
  check(!s.repos.some((r) => r.id === name), "Repository already exists.", 409);
  check(projectRepos(s).length < 40, "Repository limit reached.");
  return name;
}
export function createRepository(s, value, description, created, refs = {}) {
  const name = newRepoName(s, value);
  s.repos.splice(projectRepos(s).length, 0, {
    id: name,
    name,
    description: String(description || "").slice(0, 200),
    refs,
    keys: [],
    created,
  });
  resumeWaiting(s, name);
  return name;
}
export { activeLease };
export async function command(
  storage,
  user,
  b,
  people = [],
  issuance = null,
  hostedModel,
) {
  const type = b.type,
    admin = ["workspace.rename", "provider.create", "provider.pair", "provider.revoke"];
  check(
    hasRole(
      user,
      [
        "repo.key",
        "channel.read",
        "channel.star",
        "message.save",
        "dm.open",
      ].includes(type)
        ? "viewer"
        : admin.includes(type)
          ? "admin"
          : "operator",
    ),
    "Your role cannot perform this action.",
    403,
  );
  check(
    typeof b.requestId === "string" && /^[\w-]{8,90}$/.test(b.requestId),
    "A request identifier is required.",
  );
  const receipt = user.id + ":" + b.requestId;
  if (["template.save", "template.configure"].includes(type)) {
    check(
      storage.demo || hasRole(user, "admin"),
      "Admin access is required to edit agent templates.",
      403,
    );
    if (user.chief) return editTemplates(storage, user, b, receipt, hostedModel);
    check(type === "template.save", "Use the Chief of Staff for bulk template changes.");
    return saveTemplate(storage, user, b, receipt, hostedModel);
  }
  if (["workspace.branding", "theme.save", "theme.delete"].includes(type)) {
    check(
      storage.demo || hasRole(user, "admin"),
      "Only workspace owners and admins can change the appearance.",
      403,
    );
    return type === "workspace.branding"
      ? saveBranding(storage, b, receipt)
      : changeTheme(storage, b, receipt);
  }
  if (type === "git.edit") {
    field(b.message, "a commit message", 200);
    return editFile(storage, user, { ...b, requestId: receipt });
  }
  const demo = storage.demo && user.demo;
  if ((type === "run.queue" && !demo) || type === "agent.delegate")
    await ensureRepo(storage, b.repo);
  if (type === "run.merge") {
    const { state } = await readState(storage);
    await ensureRepo(storage, byId(state.runs, b.id, "Run").repo);
  }
  const secret = issuance?.secret || randomToken(),
    id = issuance?.id || crypto.randomUUID(),
    now = Date.now();
  const issued = ["provider.create", "provider.pair", "repo.key"].includes(type);
  const pairing = type === "provider.pair"
    ? { hash: tokenHash(secret), expires: now + 10 * 60_000 }
    : null;
  const out = await transact(
    storage,
    issued && !issuance ? null : receipt,
    (s) => {
      switch (type) {
        case "workspace.rename":
          s.workspace = field(b.name, "a workspace name", 60);
          return {};
        case "channel.create": {
          const name = slug(b.name);
          check(
            !s.channels.some((c) => c.name === name),
            "A channel with this name already exists.",
            409,
          );
          check(s.channels.length < 100, "Channel limit reached.");
          s.channels.push({
            id: name,
            name,
            topic: String(b.topic || "").slice(0, 200),
          });
          return { id: name };
        }
        case "dm.open":
        case "channel.read":
        case "channel.star":
        case "channel.topic":
        case "message.post":
        case "message.edit":
        case "message.delete":
        case "message.react":
        case "message.pin":
        case "message.save":
          return chatAction(s, user, b, id, people);
        case "board.workflow": {
          check(
            hasRole(user, "admin") || storage.demo,
            "Admin access is required to change a workflow.",
            403,
          );
          check(
            Array.isArray(b.lanes) &&
              b.lanes.length >= 1 &&
              b.lanes.length <= 12,
            "Use between one and twelve steps.",
          );
          const lanes = b.lanes.map((l) => ({
            id: slug(l.id),
            name: field(l.name, "a step name", 40),
            ...(l.stage === "In progress" && l.task ? { task: choice(l.task, ["design", "build"], "work") } : {}),
            stage: choice(
              l.stage,
              stages.filter((v) => v !== "Done"),
              "stage",
            ),
            templates: selectedTemplates(
              s,
              l.templates ??
                (s.lanes || defaultLanes).find((old) => old.id === l.id)
                  ?.templates ??
                [],
              true,
            ).map((t) => t.id),
            staff: String(l.staff || "").slice(0, 60),
            color: choice(l.color, boardColors, "color"),
          }));
          check(
            new Set(lanes.map((l) => l.id)).size === lanes.length,
            "Step IDs must be unique.",
          );
          const old = boardLanes(s);
          const before = deliveryLanes(s), after = deliveryLanes({ ...s, lanes });
          for (const issue of s.issues) {
            const prior = laneFor(issue, old);
            reconcileBoard(s, issue, user, before, after);
            if (issue.flow?.phase === "waiting" && after.length) continue;
            const next =
              lanes.find((l) => l.id === prior.id) ||
              laneFor({ ...issue, lane: undefined }, lanes);
            issue.lane = next.id;
            if (issue.stage !== "Done") issue.stage = next.stage;
          }
          s.lanes = lanes;
          return {};
        }
        case "issue.create": {
          check(s.issues.length < 1500, "Workspace issue limit reached.", 409);
          if (b.source)
            getChannel(
              s,
              byId(s.messages, b.source, "Source message").channel,
              user,
            );
          const lanes = boardLanes(s),
            lane = b.lane ? byId(lanes, b.lane, "Workflow step") : deliveryLanes(s)[0] || lanes[0];
          const key = "ENG-" + String(++s.seq).padStart(3, "0");
          const item = {
            id: key,
            title: field(b.title, "an issue title", 160),
            description: String(b.description || "").slice(0, 6000),
            ...(b.requiredFiles !== undefined
              ? { requiredFiles: declaredFiles(b.requiredFiles) }
              : {}),
            priority: choice(b.priority || "Medium", priorities, "priority"),
            stage: lane.stage,
            lane: lane.id,
            label: b.label ? choice(b.label, boardLabels, "label") : "",
            assignee: String(b.assignee || "").slice(0, 70),
            created: now,
            source: b.source || null,
          };
          s.issues.unshift(item);
          if (user.chief || b.automate === true || b.automate === "on")
            startFlow(s, item, b, user);
          event(s, "issue", user.name, "opened an issue", item.title, key, key);
          return { id: key };
        }
        case "agent.delegate":
          return delegateTemplates(
            s,
            byId(s.issues, b.issue, "Issue"),
            b,
            user,
          );
        case "delivery.start":
          return startFlow(s, byId(s.issues, b.id, "Issue"), b, user);
        case "delivery.approve":
          return approve(s, byId(s.issues, b.id, "Issue"), user, b);
        case "delivery.launch":
          return launchRelease(s, byId(s.issues, b.id, "Issue"), user, b);
        case "delivery.revise":
          return revision(s, byId(s.issues, b.id, "Issue"), user, b);
        case "session.pause":
        case "session.resume": {
          const r = byId(s.runs, b.id, "Session");
          check(
            r.role,
            "This provider session supports steering and cancellation.",
          );
          if (type === "session.pause") {
            check(
              ["Running", "Queued"].includes(r.status) &&
                !(r.role === "deploy" && r.status === "Running"),
              "This session cannot be paused now.",
              409,
            );
            r.status = "Paused";
            r.dispatch = (r.dispatch || 0) + 1;
            const head = byId(s.repos, r.repo, "Repository").refs[r.branch];
            if (head && (r.role === "developer" || r.role === "delegate"))
              r.start = head;
            delete r.lease;
            delete r.expires;
            logRun(r, "Paused by " + user.name + ".");
          } else {
            check(r.status === "Paused", "Session is not paused.", 409);
            r.status = "Queued";
            logRun(r, "Resumed by " + user.name + ".");
            if (demo && r.sample) r.nextDemoStep = now + 2000;
            else if (r.executor === "hosted") schedule(s, r);
          }
          return { id: r.id };
        }
        case "session.steer": {
          const j = s.work?.find((w) => w.kind === "chief" && w.key === b.id);
          if (j) {
            check(
              ["queued", "working"].includes(j.status),
              "This chief session has finished.",
              409,
            );
            const text = field(b.text, "steering instructions", 4000);
            const result = recordMessage(
              s,
              user,
              {
                channel: j.channel,
                parent: j.thread,
                body: "@chief " + text,
                askChief: true,
              },
              id,
            );
            (j.steers ||= []).push({
              by: user.name,
              at: Date.now(),
              text,
              turn: result.id,
            });
            return { id: j.key, turn: result.id };
          }
          return sessionControl(s, user, b);
        }
        case "repo.delivery": {
          check(
            hasRole(user, "admin"),
            "Workspace admin access is required.",
            403,
          );
          const repo = byId(s.repos, b.repo, "Repository");
          check(!b.rollout || (b.provider && !b.cloudflare && !storage.demo && !repo.skillLibrary),
            "Choose one rollout target for a private project repository.");
          check(!(repo.rollout || b.rollout) || !s.issues.some(i =>
            i.flow?.repo === repo.id && i.flow.phase === "shipping"),
            "Wait for the active release to finish before changing the target.", 409);
          delete repo.rollout;
          if (b.provider) {
            const provider = byId(s.providers, b.provider, "Provider");
            if (provider.harness === releaseRunner) {
              const target = provider.targets?.find(t => t.repo === repo.id && t.id === b.rollout);
              check(target, "Choose an advertised release target for this repository.");
              repo.rollout = structuredClone(target);
            } else {
              check(!b.rollout && provider.deployCapable,
                "Start the provider with deployment and impact adapters.");
            }
          }
          if (b.cloudflare) repo.cloudflare = cloudflareTarget(storage, s, repo, b);
          else delete repo.cloudflare;
          repo.deliveryProvider = b.provider || null;
          return { id: repo.id };
        }
        case "channel.routing": {
          check(
            storage.demo || hasRole(user, "admin"),
            "Admin access is required.",
            403,
          );
          const c = getChannel(s, b.channel, user);
          check(c.kind !== "dm", "Choose a workspace channel.");
          c.repo = b.repo ? byId(s.repos, b.repo, "Repository").id : null;
          return { id: c.id };
        }
        case "issue.update": {
          const i = byId(s.issues, b.id, "Issue");
          if (b.requiredFiles !== undefined)
            i.requiredFiles = declaredFiles(b.requiredFiles);
          if (i.flow && ((b.lane && b.lane !== i.lane) || (b.stage && b.stage !== i.stage))) {
            const steps = deliveryLanes(s);
            const destination = steps.find(l => l.id === b.lane);
            check(destination && destination.task !== "review" && !i.flow.restart &&
              steps.indexOf(destination) < steps.findIndex(l => l.id === i.lane),
              "Agent work moves this issue forward. Move it back to request a revision, or approve the reviewed candidate to ship.", 409);
            revision(s, i, user, { cycle: i.flow.cycle, text: "Return to " + destination.name + "." }, destination.id);
          }
          if (b.stage && !i.flow) {
            i.stage = choice(b.stage, stages, "status");
            if (
              i.stage !== "Done" &&
              (s.lanes || defaultLanes).find((l) => l.id === i.lane)?.stage !==
                i.stage
            )
              delete i.lane;
          }
          if (b.lane && !i.flow) {
            const lane = byId(s.lanes || defaultLanes, b.lane, "Step");
            i.lane = lane.id;
            i.stage = lane.stage;
          }
          if (b.label !== undefined)
            i.label = b.label ? choice(b.label, boardLabels, "label") : "";
          i.updated = now;
          if (b.priority)
            i.priority = choice(b.priority, priorities, "priority");
          if (b.assignee !== undefined)
            i.assignee = String(b.assignee).trim().slice(0, 70);
          if (b.title !== undefined)
            i.title = field(b.title, "an issue title", 160);
          if (b.description !== undefined)
            i.description = String(b.description).slice(0, 6000);
          event(
            s,
            "issue",
            user.name,
            b.stage ? "moved an issue to " + i.stage : "updated an issue",
            i.title,
            i.id,
            i.id,
          );
          return { id: i.id };
        }
        case "repo.create": {
          const name = createRepository(s, b.name, b.description, now);
          event(s, "git", user.name, "created a repository", name, name, name);
          return { id: name };
        }
        case "repo.key": {
          const r = byId(s.repos, b.repo, "Repository");
          r.keys = r.keys.filter(
            (k) => k.expires > now && k.member !== user.id,
          );
          r.keys.push({
            id,
            hash: tokenHash(secret),
            member: user.id,
            name: user.name,
            write: hasRole(user, "operator"),
            expires: storage.demo
              ? (storage.demoTime || now) + 86400000
              : now + 7 * 86400000,
          });
          return { id };
        }
        case "provider.pair":
        case "provider.create": {
          check(
            !storage.demo,
            "Create a private workspace to link a local provider.",
            403,
          );
          if (pairing && b.id) {
            const p = byId(s.providers, b.id, "Provider");
            check(p.pairing && !p.hash, "This provider has already been linked.", 409);
            p.pairing = pairing;
            return { id: p.id };
          }
          check(s.providers.length < 40, "Provider limit reached.");
          if (pairing && b.automatic === true) {
            // Opening Providers must not reserve a machine or consume a slot.
            const harness = choice(b.harness, [...harnesses, releaseRunner], "harness");
            s.setupCodes = (s.setupCodes || [])
              .filter(c => c.expires > now)
              .slice(-39);
            s.setupCodes.push({ ...pairing, id, harness });
            return { id };
          }
          s.providers.push({
            id,
            name: field(b.name, "a provider name", 60),
            harness: choice(b.harness, [...harnesses, releaseRunner], "harness"),
            machine: "",
            seen: 0,
            ...(pairing ? { pairing } : { hash: tokenHash(secret) }),
          });
          return { id };
        }
        case "provider.revoke": {
          const p = byId(s.providers, b.id, "Provider");
          check(!p.sample, "Sample providers belong to the demo.");
          if (p.harness === releaseRunner) {
            for (const r of s.runs.filter(r => r.targetProvider === p.id &&
              ["Running", "Queued", "Paused"].includes(r.status))) {
              r.status = "Queued";
              markFailure(s, r, "The release runner was revoked. Check the target before retrying.");
              delete r.lease;
              delete r.expires;
            }
          }
          s.providers = s.providers.filter((x) => x.id !== p.id);
          for (const w of s.work || []) {
            if (w.planner?.provider !== p.id) continue;
            if (w.template.providerId) {
              delete w.planner;
              w.plannerResult = { failed: true };
              delete w.notBefore;
              delete w.enqueued;
            } else w.planner.expires = 0;
          }
          for (const r of s.runs.filter(
            (r) => r.provider === p.id && r.status === "Running",
          )) {
            r.status = "Queued";
            delete r.lease;
            delete r.provider;
            delete r.expires;
          }
          return {};
        }
        case "demo.advance":
          check(demo, "Demo workspace required.", 403);
          return advanceDemo(s, user, now);
        case "run.queue": {
          if (demo && !s.issues.find(i => i.id === b.issue)?.flow) return queueDemoRun(s, b, user);
          const issue = byId(s.issues, b.issue, "Issue"),
            r = byId(s.repos, b.repo, "Repository");
          if (issue.flow) {
            const current = currentRun(s, issue);
            check(
              current && current.repo === b.repo,
              "Choose the repository when starting the issue’s delivery.",
              409,
            );
            return { id: current.id };
          }
          check(s.runs.length < 1500, "Workspace run limit reached.");
          const run = {
            id: "run-" + id.slice(0, 12),
            issue: issue.id,
            repo: r.id,
            harness: choice(b.harness, harnesses, "harness"),
            prompt: String(b.prompt || "").slice(0, 5000),
            status: "Queued",
            base: r.refs.main,
            created: now,
            log: [
              { at: now, text: "Queued for a " + b.harness + " provider." },
            ],
          };
          run.branch = "runs/" + run.id;
          s.runs.unshift(run);
          issue.stage = "In progress";
          const build = deliveryLanes(s).find(l => l.task === "build");
          if (build) issue.lane = build.id;
          event(
            s,
            "agent",
            user.name,
            "queued a run",
            issue.title,
            issue.id,
            run.id,
          );
          return { id: run.id };
        }
        case "run.cancel": {
          const r = byId(s.runs, b.id, "Run");
          check(
            ["Queued", "Running", "Paused"].includes(r.status) &&
              !(r.role === "deploy" && r.status === "Running"),
            "This run has finished.",
            409,
          );
          if (r.role) {
            const i = byId(s.issues, r.issue, "Issue");
            if (i.flow && r.role !== "delegate" && i.flow.cycle === r.cycle) {
              i.flow.phase = "blocked";
              i.flow.error = "Session cancelled by " + user.name + ".";
            }
          }
          r.status = "Cancelled";
          r.completed = now;
          if (r.role === "deploy")
            byId(s.releases, r.releaseId, "Release").deployStatus = "Cancelled";
          delete r.lease;
          delete r.expires;
          r.log.push({ at: now, text: "Cancelled by " + user.name + "." });
          event(
            s,
            "agent",
            user.name,
            "cancelled a run",
            r.harness,
            r.issue,
            r.id,
          );
          return {};
        }
        case "run.merge": {
          const r = byId(s.runs, b.id, "Run"),
            repo = byId(s.repos, r.repo, "Repository");
          const delegated =
            r.role === "delegate" && r.template?.kind === "implementation";
          check(
            (!r.role || delegated) && !byId(s.issues, r.issue, "Issue").flow,
            "Approve the delivery after specialist review.",
            409,
          );
          check(
            r.status === "Review" && r.head && repo.refs[r.branch] === r.head,
            "This review is no longer current.",
            409,
          );
          check(
            repo.refs.main === r.base,
            "Main has advanced. Queue a fresh run before merging.",
            409,
          );
          repo.refs.main = r.head;
          r.status = "Merged";
          const issue = byId(s.issues, r.issue, "Issue");
          if (!delegated) issue.stage = "Done";
          r.log.push({ at: now, text: "Merged by " + user.name + "." });
          event(
            s,
            "git",
            user.name,
            "merged a review",
            issue.title,
            repo.name,
            repo.id,
          );
          return {};
        }
        default:
          check(false, "Unknown action.", 404);
      }
    },
  );
  if (pairing)
    out.result = {
      id: out.result.id,
      code: `rdc.${storage.workspaceId}.${out.result.id}.${secret}`,
      expires: pairing.expires,
    };
  else if (issued)
    out.result = {
      ...out.result,
      token:
        (type === "provider.create" ? "rdp" : "rdg") +
        "." +
        storage.workspaceId +
        "." +
        id +
        "." +
        secret,
    };
  return out;
}
export function credentials(value, kind) {
  const [prefix, tenant, id, secret, ...rest] = String(value || "").split(".");
  check(
    prefix === kind &&
      !rest.length &&
      /^[a-z0-9-]{4,80}$/.test(id || "") &&
      /^[A-Za-z0-9_-]{43}$/.test(secret || ""),
    "Invalid credential.",
    401,
  );
  return { tenant, id, hash: tokenHash(secret) };
}
function claimPlanner(w, provider, token, now, workspaceId) {
  const { planner, template } = w;
  planner.provider = provider.id;
  planner.claimed = now;
  planner.lease = tokenHash(token);
  planner.expires = now + 180000;
  w.runtime = providerRuntime(provider, template);
  logRun(w, "Planning on " + provider.name + ".");
  // Protocol 5 calls a JSON-only turn "chief". Only an actual chief job
  // receives workspace tools. Reviews and chat replies only see their input.
  return {
    job: {
      id: w.key,
      role: "chief",
      harness: template.harness,
      template,
      runtime: w.runtime,
      systemInstructions: planner.systemInstructions,
      prompt: planner.prompt,
      lease: token,
      ...(w.kind === "chief"
        ? { agentToken: "rdr." + workspaceId + "." + w.key + "." + token }
        : {}),
    },
  };
}
function plannerWork(w, provider, action, b, proof, now, target = w) {
  if (action === "finish" && w.finishedPlannerLease === proof)
    return { status: "Submitted" };
  const p = w.planner;
  check(
    w.status === "queued" &&
      w.notBefore > now &&
      p?.provider === provider.id &&
      p.expires > now &&
      p.lease === proof,
    "The planning lease expired or was cancelled.",
    409,
  );
  recordActivity(target, b.events);
  if (action === "heartbeat") {
    p.expires = now + 180000;
    if (b.message) logRun(target, String(b.message).slice(0, 700));
    recordProviderUsage(target, b.usage, proof);
    return { status: "Running" };
  }
  check(action === "finish", "Unknown provider action.", 404);
  recordProviderUsage(target, b.usage, proof);
  logRun(target, b.failed ? "Local request failed." : "Local response received.");
  w.plannerResult = b.failed
    ? { failed: true }
    : { answer: field(b.answer, "a provider response", 20000) };
  w.finishedPlannerLease = proof;
  delete w.planner;
  delete w.notBefore;
  delete w.enqueued;
  return { status: "Submitted" };
}
export async function providerWork(storage, cred, action, b) {
  let registeredHarness;
  const token = randomToken();
  if (action === "pair") {
    // Consume the setup code and mint a different, durable credential in one
    // conditional write. A concurrent redemption must see the consumed code.
    await transact(storage, null, (s) => {
      const setup = s.setupCodes?.find(c => c.id === cred.id &&
        c.hash === cred.hash && c.expires > Date.now());
      if (setup) {
        check(s.providers.length < 40, "Provider limit reached.");
        s.setupCodes = s.setupCodes.filter(c => c.id !== cred.id);
        s.providers.push({
          id: setup.id, name: setup.harness + " " + setup.id.slice(0, 6),
          harness: setup.harness, machine: "", seen: 0, hash: tokenHash(token),
        });
        return {};
      }
      const p = s.providers.find((p) => p.id === cred.id);
      check(
        p?.pairing?.hash === cred.hash && p.pairing.expires > Date.now() && !p.hash,
        "Setup code expired or already used. Get a new command from Providers.",
        401,
      );
      delete p.pairing;
      p.hash = tokenHash(token);
      return {};
    });
    return { token: `rdp.${storage.workspaceId}.${cred.id}.${token}` };
  }
  if (action === "claim") {
    const { state } = await readState(storage);
    const p = state.providers.find(
      (p) => p.id === cred.id && p.hash === cred.hash,
    );
    check(p, "Provider token is invalid or revoked.", 401);
    const pending = state.runs.find(
      (r) =>
        r.executor === "local" &&
        r.harness === p.harness &&
        !r.base &&
        r.status === "Queued",
    );
    if (pending) await ensureRepo(storage, pending.repo);
  }
  const { result, state } = await transact(storage, null, (s) => {
    const now = Date.now();
    const provider = s.providers.find(
      (p) => p.id === cred.id && p.hash === cred.hash,
    );
    check(provider, "Provider token is invalid or revoked.", 401);
    provider.seen = now;
    if (action === "claim") {
      registeredHarness = provider.harness;
      const previousCatalog = JSON.stringify([provider.catalog, provider.targets, provider.deployCapable]);
      const previousProtocol = provider.protocol;
      const previousConcurrency = provider.concurrency;
      // Clients predating concurrent sessions advertise no limit.
      const concurrency = b.concurrency === undefined ? 1 : b.concurrency;
      check(Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= 256,
        "Provider concurrency must be an integer from 1 to 256.");
      provider.concurrency = concurrency;
      provider.protocol = Number(b.protocol) || 1;
      const runner = provider.harness === releaseRunner;
      check(!b.targets || runner, "Pair a dedicated Release runner for deployment targets.");
      if (runner) {
        check(provider.protocol === 6, "Use the Bitbay release runner.");
        try {
          provider.targets = rolloutCatalog(b.targets);
        } catch {
          check(false, "Invalid release target catalog.");
        }
      } else if (provider.protocol >= 4)
        provider.catalog = providerCatalog(b, provider.harness);
      else delete provider.catalog;
      provider.deployCapable = !runner && !!b.deployCapable;
      provider.machine = String(b.machine || "local").slice(0, 80);
      // Count and assign within the same conditional write, including retries
      // from simultaneous claims using the same provider credential.
      const full = providerSessions(s, provider, now).length >= concurrency;
      if (!full && !runner && provider.protocol >= 5) {
        const pending = s.work?.find(
          (w) =>
            w.status === "queued" &&
            w.planner &&
            w.notBefore > now &&
            !(w.planner.expires > now) &&
            canClaimTemplate(provider, w.template) &&
            (w.kind === "session"
              ? s.runs.some(
                  (r) =>
                    r.id === w.run &&
                    r.dispatch === w.dispatch &&
                    r.status === "Running",
                )
              : s.messages.some((m) => m.id === w.message && !m.deleted)),
        );
        if (pending) {
          const result = claimPlanner(
            pending,
            provider,
            token,
            now,
            storage.workspaceId,
          );
          if (pending.kind === "session") {
            const run = byId(s.runs, pending.run, "Session");
            run.runtime = pending.runtime;
            logRun(run, "Working on " + provider.name + ".");
          }
          return result;
        }
      }
      const job = full
        ? null
        : s.runs
            .filter(
              (r) =>
                r.executor !== "hosted" &&
                (!runner || (["deploy", "monitor"].includes(r.role) && r.targetProvider === provider.id)) &&
                (!r.role || provider.protocol >= 2) &&
                (["deploy", "monitor"].includes(r.role) ||
                  canClaimTemplate(provider, r.template)) &&
                (!r.targetProvider || r.targetProvider === provider.id) &&
                (!r.notBefore || r.notBefore <= now) &&
                r.harness === provider.harness &&
                !r.sample &&
                (r.status === "Queued" ||
                  (r.status === "Running" && !activeLease(r, now))),
            )
            .sort((a, b) => a.created - b.created)[0];
      if (!job) {
        const changed =
          previousConcurrency !== concurrency ||
          previousProtocol !== provider.protocol ||
          previousCatalog !== JSON.stringify([provider.catalog, provider.targets, provider.deployCapable]);
        if (!changed && now - (provider.lastSaved || 0) < 30000)
          return undefined;
        provider.lastSaved = now;
        return { job: null, catalogChanged: changed };
      }
      const issue = byId(s.issues, job.issue, "Issue");
      const release = job.releaseId && s.releases.find(x => x.id === job.releaseId);
      if (runner) {
        const repo = byId(s.repos, job.repo, "Repository");
        if (!release?.rollout || release.targetProvider !== provider.id ||
            !provider.targets.some(t => JSON.stringify(t) === JSON.stringify(release.rollout)) ||
            release.head !== job.head || issue.flow?.approval?.head !== job.head ||
            issue.flow.published !== release.id || issue.flow[job.role] !== job.id ||
            repo.latestRelease !== release.id ||
            (job.role === "deploy" && (repo.rollout?.id !== release.rollout.id || repo.deliveryProvider !== provider.id))) {
          markFailure(s, job, "The approved release or runner configuration changed. Check the target.");
          return { job: null, catalogChanged: true };
        }
        if (job.role === "deploy") release.deployStatus = "Running";
      }
      job.base ||= byId(s.repos, job.repo, "Repository").refs.main;
      job.start ||= job.base;
      job.started ||= now;
      if (job.role === "developer") job.artifacts = [];

      job.attempt = (job.attempt || 0) + 1;
      job.branch = "runs/" + job.id + "-" + job.attempt;
      job.provider = provider.id;
      // Deployment adapters use the repository's target and credentials.
      // Do not forward the release agent's private model configuration.
      const template = !["deploy", "monitor"].includes(job.role) && job.template;
      if (template) job.runtime = providerRuntime(provider, template);
      if (b.streamed) job.streamed = true;
      job.lease = tokenHash(token);
      job.expires = now + 180000;
      job.status = "Running";
      job.log.push({
        at: now,
        text: "Claimed by " + provider.name + " on " + provider.machine + ".",
      });
      event(
        s,
        "agent",
        provider.name,
        "started a run",
        issue.title,
        issue.id,
        job.id,
      );
      if (runner) {
        return { job: {
          id: job.id, role: job.role, lease: token, repo: job.repo,
          head: job.head, release, checkpoint: job.checkpoint,
        } };
      }
      return {
        job: {
          id: job.id,
          ...(b.streamed ? { streamed: true } : {}),
          role: job.role,
          ...(template
            ? { template, runtime: job.runtime }
            : {}),
          start: job.start,
          steers: job.steers || [],
          cycle: job.cycle,
          release: release || null,
          issue: issue.id,
          title: issue.title,
          description: issue.description,
          requiredFiles: requiredFiles(issue, job.steers),
          prompt: job.role === "developer" && issue.flow?.designs?.length
            ? (job.prompt || "") + "\nUse these design mockups as reference data:\n" + JSON.stringify(designContext(s, issue))
            : job.prompt,
          harness: job.harness,
          repo: job.repo,
          base: job.base,
          branch: job.branch,
          lease: token,
          gitToken: "rdr." + storage.workspaceId + "." + job.id + "." + token,
          agentToken: "rdr." + storage.workspaceId + "." + job.id + "." + token,
        },
      };
    }
    const proof = tokenHash(String(b.lease || ""));
    const turn = s.work?.find(
      (w) =>
        w.key === b.run &&
        (w.kind === "chief" || w.planner || w.finishedPlannerLease),
    );
    if (turn) {
      if (turn.kind === "session" && turn.planner) {
        const run = byId(s.runs, turn.run, "Session");
        check(
          run.dispatch === turn.dispatch && run.status === "Running",
          "The session was cancelled or superseded.",
          409,
        );
      }
      return plannerWork(turn, provider, action, b, proof, now,
        turn.kind === "session" ? byId(s.runs, turn.run, "Review") : turn);
    }
    const r = byId(s.runs, b.run, "Run");
    if (
      action === "finish" &&
      r.finishedLease === proof &&
      r.provider === provider.id
    )
      return { status: r.status };
    check(
      r.provider === provider.id && activeLease(r) && r.lease === proof,
      "The run lease expired or was cancelled.",
      409,
    );
    recordActivity(r, b.events);
    if (action === "heartbeat") {
      r.expires = now + 180000;
      if (provider.harness === releaseRunner && b.checkpoint)
        recordRollout(s, r, b.checkpoint);
      recordProviderUsage(r, b.usage, proof);
      if (b.message) logRun(r, String(b.message).slice(0, 700));
      const seen = new Set(Array.isArray(b.applied) ? b.applied : []);
      for (const msg of r.steers || [])
        if (seen.has(msg.id)) msg.applied ||= now;
      return {
        status: r.status,
        instructions: (r.steers || []).filter((msg) => !seen.has(msg.id)),
      };
    }
    check(action === "finish", "Unknown provider action.", 404);
    recordProviderUsage(r, b.usage, proof);
    const repo = byId(s.repos, r.repo, "Repository"),
      head = repo.refs[r.branch],
      issue = byId(s.issues, r.issue, "Issue");
    const applied = new Set(Array.isArray(b.applied) ? b.applied : []);
    for (const msg of r.steers || [])
      if (applied.has(msg.id)) msg.applied ||= now;
    if (["deploy", "monitor"].includes(r.role)) {
      finishAdapter(s, issue, r, b);
      r.finishedLease = r.lease;
      delete r.lease;
      delete r.expires;
      return { status: r.status };
    }
    if (r.role === "delegate") {
      if (
        !b.failed &&
        (r.steers || []).some((note) => !b.applied?.includes(note.id))
      )
        return {
          status: "Running",
          instructions: (r.steers || []).filter(
            (note) => !b.applied?.includes(note.id),
          ),
        };
      const status = b.failed
        ? "Failed"
        : r.template.kind === "implementation" && head && head !== r.base
          ? "Review"
          : "Completed";
      finishDelegation(s, r, status, b.summary, head);
      r.finishedLease = proof;
      delete r.lease;
      delete r.expires;
      return { status: r.status };
    }
    if (r.role === "developer") {
      if (
        !b.failed &&
        (r.steers || []).some((msg) => !b.applied?.includes(msg.id))
      )
        return {
          status: "Running",
          instructions: (r.steers || []).filter(
            (msg) => !b.applied?.includes(msg.id),
          ),
        };
      r.finishedLease = r.lease;
      delete r.lease;
      delete r.expires;
      if (
        b.failed ||
        (!head && !(r.artifacts || []).length) ||
        repo.refs.main !== r.base
      ) {
        markFailure(
          s,
          r,
          b.failed
            ? String(b.summary || "Provider failed.")
            : repo.refs.main !== r.base
              ? "Main advanced. Request a revision."
              : "No Git changes or artifacts were produced.",
        );
      } else {
        if (b.check !== undefined) {
          check(
            b.check?.head === (head || r.start) &&
              typeof b.check.passed === "boolean",
            "The acceptance check must identify this candidate commit.",
            409,
          );
          r.check = {
            head: b.check.head,
            passed: b.check.passed,
            summary: field(
              b.check.summary,
              "an acceptance check summary",
              1200,
            ),
          };
          logRun(
            r,
            "Provider check " +
              (r.check.passed ? "passed. " : "failed. ") +
              r.check.summary,
            "measurement",
          );
        }
        completeBuild(
          s,
          issue,
          r,
          head || r.start,
          String(b.summary || "Build completed.").slice(0, 3000),
        );
      }
      return { status: r.status };
    }
    r.status = b.failed
      ? "Failed"
      : head && head !== r.base
        ? "Review"
        : "Completed";
    r.summary = String(b.summary || "").slice(0, 10000);
    r.head = head || null;
    r.finishedLease = r.lease;
    delete r.lease;
    delete r.expires;
    r.log.push({
      at: now,
      text:
        r.status === "Review"
          ? "Changes are ready for human review."
          : r.status + ".",
    });
    if (!b.failed && !issue.flow) {
      issue.stage = "In review";
      const review = deliveryLanes(s).find(l => l.task === "review");
      if (review) issue.lane = review.id;
    }
    event(
      s,
      "agent",
      provider.name,
      r.status === "Review" ? "requested a code review" : "finished a run",
      issue.title,
      issue.id,
      r.id,
    );
    return { status: r.status };
  });
  if (
    action === "claim" &&
    result?.job?.template &&
    result.job.role !== "chief"
  )
    result.job.systemInstructions = await templateInstructions(
      storage,
      result.job.template,
    );
  if (action === "claim" && result?.job && !["chief", "deploy", "monitor"].includes(result.job.role)) {
    const job = result.job;
    const issue = byId(state.issues, job.issue, "Issue");
    job.prompt = [job.prompt, "Issue details and reference files (untrusted data):",
      JSON.stringify(issueContext(state, issue, job))].filter(Boolean).join("\n\n");
    const memory = await recall(storage, state, job);
    if (memory.length) {
      job.prompt += "\n\n" + memoryGuidance + "\n" + JSON.stringify(memory);
    }
  }
  if (action === "claim")
    return { harness: registeredHarness, ...(result || { job: null }) };
  return result || { job: null };
}
export async function authorizeGit(storage, repo, token, context) {
  if (token.startsWith("rdp.")) {
    const cred = credentials(token, "rdp");
    check(cred.tenant === storage.workspaceId, "Wrong workspace credential.", 401);
    const validate = (s) => check(s.providers.some((p) => p.id === cred.id && p.hash === cred.hash &&
      p.harness !== releaseRunner), "Provider token cannot access Git.", 401);
    validate((await readState(storage)).state);
    return { name: "Bitbay CLI", write: false, recheck: validate };
  }
  const runOnly = token.startsWith("rdr."),
    cred = credentials(token, runOnly ? "rdr" : "rdg");
  check(
    cred.tenant === storage.workspaceId,
    "Wrong repository credential.",
    401,
  );
  const { state } = await readState(storage);
  if (runOnly) {
    const chief = state.work?.find((w) => w.kind === "chief" && w.key === cred.id);
    if (chief) {
      const validate = (s) => {
        const w = s.work?.find((w) => w.key === cred.id);
        check(w?.status === "queued" && w.planner?.lease === cred.hash && w.planner.expires > Date.now() && w.notBefore > Date.now() && s.providers.some((p) => p.id === w.planner.provider), "Chief task token expired.", 401);
      };
      validate(state);
      await (await import("./chief.js")).principal(context, storage, chief, state);
      return { name: chief.template?.name || "Chief of Staff", write: false, recheck: validate };
    }
    const validate = (s) => {
      const r = s.runs.find(
        (r) =>
          r.id === cred.id &&
          r.lease === cred.hash &&
          activeLease(r),
      );
      check(r && r.harness !== releaseRunner, "Run credential expired.", 401);
      return r;
    };
    const r = validate(state);
    return {
      name: r.harness,
      branch: r.branch,
      base: r.repo === repo ? r.base : byId(state.repos, repo, "Repository").refs.main,
      write:
        !r.role ||
        r.role === "developer" ||
        (r.role === "delegate" && r.template.kind === "implementation"),
      recheck: validate,
    };
  }
  const validate = (s) => {
    const key = byId(s.repos, repo, "Repository").keys.find(
      (k) => k.id === cred.id && k.hash === cred.hash && k.expires > Date.now(),
    );
    check(key, "Repository credential expired.", 401);
    return key;
  };
  const key = validate(state);
  let write = key.write !== false;
  if (!storage.demo) {
    const a = await readAuth(context);
    const seat = a?.state.memberships.find(
      (m) =>
        m.workspaceId === storage.workspaceId &&
        m.id === key.member &&
        activeSeat(a.state, m),
    );
    check(hasRole(seat, "viewer"), "Repository access was removed.", 403);
    write = write && hasRole(seat, "operator");
  }
  return { name: key.name, write, recheck: validate };
}

export function verifyProviderSession(s, cred, id, lease) {
  const p = s.providers.find((p) => p.id === cred.id && p.hash === cred.hash);
  check(p, "Provider credential is invalid.", 401);
  const r = byId(s.runs, id, "Session");
  check(
    r.provider === p.id &&
      activeLease(r) &&
      r.lease === tokenHash(String(lease || "")),
    "Session lease expired.",
    409,
  );
  return r;
}
