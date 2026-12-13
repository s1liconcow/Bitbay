import { demoPeople, demoReports, demoUsage } from "./demo.js";
import { chatAction, chiefId } from "./chat.js";
import { memberMentions } from "./address.js";
import { agentName } from "../public/team.js";
import { starterTemplates } from "../public/templates.js";
import { defaultLanes } from "../public/workflow.js";

export const starterFiles = (repo) => ({
  "README.md": "# " + repo + "\n\nWorkspace repository managed by Bitbay.\n",
  "src/index.js": 'export function health() {\n  return { status: "ok" };\n}\n',
});
export function blankState() {
  return {
    version: 1,
    workspace: "",
    channels: [
      {
        id: "engineering",
        name: "engineering",
        topic: "Engineering discussion and decisions.",
      },
    ],
    messages: [],
    issues: [],
    runs: [],
    providers: [],
    repos: [],
    events: [],
    receipts: [],
    seq: 0,
    roles: [],
    members: [],
  };
}

// Build a consistent snapshot from the browser's demo start time. Reading an
// untouched demo twice must produce the same IDs, links and unread boundaries.
export function demoState(now = Date.now()) {
  const s = blankState();
  const at = (minutes) => now - minutes * 60_000;
  const people = demoPeople();
  const [me, maya, alex, jordan, noah] = people;
  s.workspace = "Orbit Studio";
  s.channels = [
    ["engineering", "API development, incident triage and implementation notes.", "vector-api"],
    ["design", "Interaction reviews and prototypes for the console.", "console-web"],
    ["releases", "Release decisions, smoke tests and rollout notes.", "vector-api"],
    ["agent-ops", "Agent assignments, provider capacity and handoffs.", "infra-kit"],
    ["infrastructure", "Storage, reliability and edge performance.", "infra-kit"],
  ].map(([id, topic, repo]) => ({ id, name: id, topic, repo }));
  const dm = (person) =>
    chatAction(s, me, { type: "dm.open", person: person.id }, null, people).id;
  const mayaDM = dm(maya), jordanDM = dm(jordan);
  s.repos = [
    ["vector-api", "Core API, event streams and webhook delivery"],
    ["console-web", "Workspace console and onboarding"],
    ["infra-kit", "Deployment tools and telemetry jobs"],
  ].map(([name, description]) => ({
    id: name, name, description, refs: {}, keys: [], created: at(10000),
  }));
  s.providers = [
    ["p-codex", "Codex", "Codex CLI", "devbox-01"],
    ["p-claude", "Claude", "Claude Code", "studio-m2"],
    ["p-ollama", "Ollama", "Ollama", "local-gpu"],
    ["p-proto", "Antigravity", "Antigravity", "prototype-01"],
  ].map(([id, name, harness, machine]) => ({
    id, name, harness, machine, seen: now, sample: true,
  }));

  // Each public event links to an actual conversation, ticket, session or
  // repository. Private messages never enter the shared activity stream.
  function activity(minutes, type, actor, action, detail, ref, target) {
    s.events.push({
      id: "event-" + s.events.length, at: at(minutes),
      type, actor, action, detail, ref, target,
    });
  }
  function post(id, minutes, channel, who, body, options = {}) {
    const { parent, pinned, broadcast, reactions, report, ...fields } = options;
    const { mentioned } = memberMentions(body, people);
    const m = {
      id, at: at(minutes), channel, author: who.name, authorId: who.id,
      body, parent: parent || null,
      ...(mentioned.length && { mentions: mentioned }),
      ...(pinned && { pinned }), ...(broadcast && { broadcast }),
      ...fields,
    };
    if (reactions)
      m.reactions = Object.fromEntries(Object.entries(reactions).map(([emoji, members]) =>
        [emoji, members.map(({ id, name }) => ({ id, name }))],
      ));
    if (report) {
      const file = {
        id: "file-" + id, name: report, sample: true,
        size: new TextEncoder().encode(demoReports[report]).length,
      };
      m.files = [file];
      (s.uploads ||= []).push({ ...file, owner: who.id, channel });
    }
    s.messages.push(m);
    if (!channel.startsWith("dm-"))
      activity(minutes, "chat", who.name, (parent ? "replied in #" : "posted in #") + channel,
        body.slice(0, 160), "#" + channel, id);
    return m;
  }
  function reply(root, minutes, who, body, options) {
    return post("reply-" + s.messages.length, minutes, root.channel, who, body,
      { parent: root.id, ...options });
  }
  function issue(number, root, lane, priority, label, assignee, title, description) {
    const item = {
      id: "ENG-" + number, title, description, label, priority, assignee,
      source: root.id, created: root.at + 6000,
      stage: lane === "done" ? "Done" : defaultLanes.find((l) => l.id === lane).stage,
      lane: lane === "done" ? "review" : lane,
    };
    s.issues.push(item);
    s.seq = Math.max(s.seq, number);
    activity((now - item.created) / 60000, "issue", root.author, "opened an issue",
      title, item.id, item.id);
    return item;
  }

  // Older conversations keep the week view useful without repeating the
  // same event with a new timestamp.
  const kickoff = post("kickoff", 8960, "releases", jordan,
    "For 2.8 I’d like every release decision to live in the original issue thread. Who wants the first rotation?");
  reply(kickoff, 8902, maya, "I can cover the API. @Noah Park could you watch the canary?");
  reply(kickoff, 8875, noah, "Yes. I’ll put the dashboard links in the checklist.");
  const keyboard = post("keyboard", 7190, "design", alex,
    "Where do people expect the palette to open when they’re already editing a file?");
  reply(keyboard, 7145, jordan, "Over the editor. Keep the selection intact so I can go straight back to typing.");
  post("polling", 5910, "engineering", noah,
    "The console makes 120 requests per minute just to keep the activity list fresh. I’ll try a streaming response.");
  post("workers", 4360, "agent-ops", maya,
    "We now have a dedicated prototype machine. Use @template-prototyper for interaction experiments.",
    { reactions: { rocket: [alex, jordan] } });
  post("migration", 2780, "infrastructure", noah,
    "First pass on the snapshot migration is complete. The slow part is replaying pending work after a restore.");
  post("notes", 1395, "engineering", maya,
    "I’ve moved the edge logs into the same view as incoming webhooks. Search by delivery ID across both.");
  const retro = post("retro", 1314, "releases", jordan,
    "Yesterday we had to reconstruct the rollout from three separate threads. What would have saved the most time?");
  reply(retro, 1261, me, "A single rollback signal in the checklist, with a name next to it.");
  post("qa-rotation", 1205, "agent-ops", noah,
    "@Demo operator You’re on review rotation today. I’ll post any blocked sessions here.",
    { reactions: { thumbsup: [me] } });
  post("tokens", 1154, "design", alex,
    "New keyboard focus colors are up on the prototype machine. The ring now clears both light and dark backgrounds.");
  post("bench-plan", 1075, "infrastructure", jordan,
    "The next load test will use a mix of new and returning sessions. The last one only covered cold starts.");
  post("capacity-plan", 836, "agent-ops", maya,
    "I’ve reserved the local GPU for the export job once the checklist is drafted.");
  post("cutoff", 556, "releases", jordan,
    "@Maya Chen Can we land the request ID patch first? I’d like the new logging in place for the stream rollout.");
  post("edge-trace", 320, "engineering", noah,
    "I’m seeing one delivery ID under two attempts. I’ll pull the receipt timestamps from staging.");

  const retries = post("m-1", 37, "engineering", maya,
    "@chief Two receipts for one webhook after a timeout. Can you open a blocking bug and ask @template-engineer to trace the retry in vector-api?",
    { pinned: true, reactions: { eyes: [alex, noah] } });
  const retry = issue(142, retries, "build", "Urgent", "Bug", "Codex",
    "Fix retry logic in webhook delivery",
    "A timeout after a successful write can enqueue the same delivery twice. Reuse the delivery ID across retries and cover timeouts both before and after the write.");
  const events = post("m-5", 84, "engineering", noah,
    "@chief Please split the event stream out of the polling work. We need a small branch that clients can try today.",
    { reactions: { rocket: [maya, jordan] } });
  const stream = issue(141, events, "review", "High", "Feature", "Claude",
    "Add streaming to the events API",
    "Return a text/event-stream response from the API helper and document the content type. The client owns reconnects for this first release.");
  const snapshots = post("snapshots", 132, "infrastructure", jordan,
    "Before we switch snapshots to R2, can we try restoring a workspace with a pending review? @Maya Chen has the fixture.");
  issue(140, snapshots, "intake", "High", "Infrastructure", maya.name,
    "Migrate session storage to R2",
    "Read both storage formats during rollout. Restore a workspace with an open review and verify that the reviewed commit is still pinned.");
  const palette = post("palette", 192, "design", alex,
    "@chief Please have @template-design and @template-prototyper check the command palette. Escape drops focus when I close a nested result.",
    { pinned: true, reactions: { eyes: [maya, me] } });
  const shortcuts = issue(139, palette, "design", "High", "Design", alex.name,
    "Refine command palette shortcuts",
    "Escape should back out one level at a time and restore focus to the launcher. Test search, arrow navigation and screen reader announcements.");
  const checklist = post("checklist", 254, "releases", jordan,
    "We keep asking for the same smoke tests in every release thread. Let’s keep the checklist next to the deployment scripts.");
  const docs = issue(138, checklist, "review", "Medium", "Improvement", jordan.name,
    "Document the release checklist",
    "List the preflight checks, rollback signal and named approval step. Get the checklist reviewed before using it for the next release.");
  const headers = post("headers", 416, "engineering", maya,
    "The edge is forwarding request IDs with spaces. I’ll keep valid upstream IDs and replace anything outside the allowlist.");
  const edge = issue(137, headers, "done", "High", "Bug", maya.name,
    "Normalize edge request headers",
    "Validate incoming request IDs and keep them consistent across logs and downstream calls.");
  const exportRoot = post("export", 512, "agent-ops", noah,
    "The nightly export hit its memory ceiling at 2.4 million rows. @developer can we split it into hourly chunks and resume from a checkpoint?");
  const telemetry = issue(136, exportRoot, "build", "Medium", "Infrastructure", "Ollama",
    "Split the telemetry export job",
    "Export one hour at a time and persist the last successful hour. A restart must skip all completed partitions.");
  const cacheRoot = post("membership", 630, "infrastructure", maya,
    "Membership reads account for half of the console load time. Let’s measure warm reads and test what happens to a revoked member.");
  const cache = issue(135, cacheRoot, "build", "High", "Improvement", noah.name,
    "Invalidate cached memberships on revocation",
    "Expire the cached entry as soon as a role changes. Confirm that a revoked member cannot read from a warm cache.");
  const onboardingRoot = post("onboarding", 765, "design", jordan,
    "In the last two onboarding calls people created an issue but never found the agent picker. Could we show one example handoff?");
  const onboarding = issue(134, onboardingRoot, "design", "Medium", "Design", alex.name,
    "Show the first agent handoff in onboarding",
    "Preview the path from a message to a reviewed issue. Make the sample dismissible and preserve the new workspace’s empty board.");
  const readinessRoot = post("readiness", 934, "infrastructure", noah,
    "@qa What should readiness return while the worker is catching up on a backlog?");
  issue(133, readinessRoot, "intake", "Medium", "Research", noah.name,
    "Define a readiness probe for queue workers",
    "Compare queue lag and the age of the last successful heartbeat. Choose a threshold that tolerates a short spike.");
  const errorsRoot = post("errors", 1650, "design", maya,
    "The whole console disappears if a single preview fails. Can we isolate that failure and keep the issue open?");
  issue(132, errorsRoot, "intake", "Low", "Bug", alex.name,
    "Isolate errors in artifact previews",
    "Keep the session timeline usable if an artifact fails to render. Offer a retry and a download link.");
  const toolsRoot = post("toolchain", 3420, "agent-ops", jordan,
    "Our two build machines disagree about the runtime. Let’s lock the toolchain before the next release.");
  const tools = issue(131, toolsRoot, "done", "Low", "Infrastructure", "Codex",
    "Pin the runtime toolchain",
    "Align the runtime and package manager versions across the hosted job and local provider.");

  const source = (item) => s.messages.find((m) => m.id === item.source);
  function run(number, item, provider, role, status, start, last, steps, usage, extra = {}) {
    const root = source(item);
    const p = s.providers.find((p) => p.id === provider);
    const name = extra.template?.name || (role ? agentName(role) : p.name);
    const done = ["Completed", "Review", "Failed"].includes(status);
    const session = {
      id: "run-" + number, issue: item.id, status, sample: true,
      repo: s.channels.find((c) => c.id === root.channel).repo,
      channel: root.channel, thread: root.id, harness: p.harness,
      targetProvider: p.id, created: at(start),
      ...(role && { role }),
      ...(status !== "Queued" && { provider: p.id, started: at(start) }),
      ...(done && { completed: at(last), summary: steps.at(-1) }),
      ...(usage && {
        usage, runtime: { provider: p.name, model: usage.models[0], effort: "high" },
      }),
      log: steps.map((text, n) => ({
        text, at: Math.round(at(start) + n * (at(last) - at(start)) / (steps.length - 1)),
      })),
      ...extra,
      ...(extra.template && { template: structuredClone(extra.template) }),
    };
    s.runs.push(session);
    activity(start, "agent", name, status === "Queued" ? "queued a session" : "started a session",
      item.title, item.id, session.id);
    if (status !== "Queued")
      activity(last, "agent", name, ({
        Running: "reported progress", Paused: "paused a session", Review: "requested review",
        Completed: "completed a session", Failed: "reported a failure",
      })[status], steps.at(-1), item.id, session.id);
    return session;
  }
  function report(session, minutes, body, options = {}) {
    const root = source(s.issues.find((i) => i.id === session.issue));
    const role = session.role || "developer";
    const message = reply(root, minutes, {
      id: "agent:" + role,
      name: session.template?.name || (session.role ? agentName(role) : session.runtime.provider),
    }, body, {
      agent: role, bot: true, card: { issue: session.issue, run: session.id }, ...options,
    });
    if (message.files)
      session.artifacts = message.files.map((file) => ({
        ...file, kind: "report", mime: "text/plain", at: message.at,
      }));
    return message;
  }
  function handoff(item, minutes, body, sessions) {
    const root = source(item);
    root.chiefThread = true;
    const key = "chief-" + root.id;
    const actions = [
      { type: "issue.create", id: item.id },
      ...sessions.map((r) => ({ type: "agent.delegate", id: r.id })),
    ];
    reply(root, minutes, { id: chiefId(root.channel), name: "Chief of Staff" }, body,
      { bot: true, chief: true, jobKey: key, actions });
    // Closed records only. Demo history never wakes a queue or calls a model.
    (s.work ||= []).push({
      kind: "chief", key, sample: true, status: "done",
      principal: { id: root.authorId, name: root.author, role: "operator", demo: true },
      channel: root.channel, message: root.id, thread: root.id,
      at: root.at, started: root.at, completed: at(minutes),
      usage: demoUsage("gpt-oss-120b", 1500 + root.body.length * 4, 285, 0.0023),
      log: [
        { at: root.at + 1200, text: "Read the thread and checked for related issues." },
        { at: item.created, text: "Opened " + item.id + " · " + item.title },
        { at: at(minutes), text: body },
      ],
    });
    activity(minutes, "agent", "Chief of Staff", "coordinated a handoff", item.title, item.id, key);
  }

  const builder = run(84, retry, "p-codex", "developer", "Running", 34, 1, [
    "Claimed the webhook retry investigation on devbox-01.",
    "Reproduced two writes for delivery wh_715 after a timeout.",
    "Moved the idempotency check ahead of the enqueue step.",
    "The original timeout case now produces one receipt.",
    "Replaying 24 concurrent deliveries with the same ID.",
  ], demoUsage("gpt-5.4", 21480, 3260, 0.094, 7), {
    steers: [{ by: alex.name, at: at(19), applied: at(16), text: "Include a timeout before the write as a control." }],
  });
  handoff(retry, 36, "I opened ENG-142 as urgent. Codex has the failing delivery ID and the two timeout cases. I’ll keep the release thread linked.", [builder]);
  post("m-6", 31, "engineering", alex, "Here’s the replay from staging. Look at the second attempt for `wh_715`.",
    { parent: retries.id, report: "retry-replay.csv", reactions: { thumbsup: [maya] } });
  reply(retries, 19, alex, "@developer Include a timeout before the write as a control.");
  report(builder, 8, "The guard stopped the duplicate write. The control still retries correctly. Checking concurrent deliveries now.",
    { broadcast: true, reactions: { eyes: [jordan, noah] } });
  reply(retries, 3, maya, "@Demo operator Can you check the replay before we unblock the release?");
  post("m-2", 12, "engineering", noah,
    "@Alex Rivera I traced the duplicate to the worker. The request ID stays the same on both attempts.",
    { reactions: { thumbsup: [alex, me] } });
  post("standup", 6, "engineering", jordan,
    "The events API can ship on its own. I’ve kept webhook retries out of the release until the replay passes.");

  const design = run(83, shortcuts, "p-claude", "delegate", "Running", 18, 2, [
    "Loaded the keyboard review and the latest prototype.",
    "Checked Cmd+K and Ctrl+K in the console.",
    "Confirmed the nested list closes without clearing the search.",
    "Verifying focus restoration after Escape.",
  ], demoUsage("claude-sonnet-4-6", 12310, 1720, 0.051, 5),
  { template: starterTemplates.find((t) => t.id === "design") });
  const prototype = run(78, shortcuts, "p-proto", "delegate", "Completed", 187, 65, [
    "Mapped the palette keyboard states.",
    "Compared the launcher and nested list behavior.",
    "Three of four checks passed. Closing the root loses focus.",
  ], demoUsage("gemini-3-pro", 11940, 2060, 0.045, 4), {
    template: starterTemplates.find((t) => t.id === "prototyper"),
    findings: ["Store the launcher element before opening the palette and focus it on final dismissal."],
  });
  handoff(shortcuts, 190, "ENG-139 is in Design. The prototyper will reproduce the focus loss, then the design reviewer will check the fix.", [prototype]);
  report(prototype, 64, "Arrow keys and nested Escape work. Closing the last layer still sends focus to the page body.",
    { report: "keyboard-review.md", broadcast: true });
  prototype.artifacts.push({
    id: "demo-palette-mockup", name: "command-palette.html", kind: "mockup",
    mime: "application/octet-stream", sample: true, at: prototype.completed,
    size: new TextEncoder().encode(demoReports["command-palette.html"]).length,
  });
  reply(palette, 20, alex, "@template-design I’ve updated the launcher. Can you try the nested menu again?");
  report(design, 11, "The nested menu is fixed. I’ll check both shortcut paths with a screen reader.");
  post("focus", 15, "design", alex,
    "@Demo operator Should Escape keep the previous search when you go back a level?",
    { reactions: { eyes: [noah] } });
  post("design-tip", 48, "design", maya,
    "The active option needs a visible outline too. Color alone is hard to spot on the graphite theme.");
  reply(onboardingRoot, 710, alex, "I’ll start with a sample issue and show the message, assignment and result side by side.");
  reply(errorsRoot, 1510, alex, "I’ll keep the download link outside the preview boundary so it still works after a rendering error.");

  const review = run(82, stream, "p-claude", null, "Review", 80, 45, [
    "Read the API entry point and the current response helper.",
    "Added the stream response and documented the content type.",
    "Checked that the response preserves the supplied stream.",
    "Two files ready for review. The client still handles reconnects.",
  ], demoUsage("claude-sonnet-4-6", 23140, 4680, 0.119, 9),
  { branch: "runs/demo-events-review" });
  handoff(stream, 83, "I opened ENG-141 and assigned Claude the API helper and README. Reconnect handling stays with the client.", [review]);
  report(review, 44, "The branch is ready. It adds `src/events.js` and a short README example.",
    { broadcast: true, reactions: { rocket: [maya, noah] } });
  const qa = run(79, stream, "p-codex", "qa", "Completed", 43, 39, [
    "Inspected both files on the review branch.",
    "Read three events and closed the stream.",
    "The response has the expected content type and streams without buffering.",
  ], demoUsage("gpt-5.4", 4630, 670, 0.018, 2), { verdict: "pass" });
  report(qa, 38, "Smoke test passed with three events. @Noah Park the client can attach once the branch lands.");
  reply(events, 28, noah, "@Demo operator Please review the two-file diff for ENG-141. The smoke test is in this thread.");
  const security = run(77, stream, "p-ollama", "security", "Completed", 43, 41, [
    "Checked the public response surface.",
    "Verified no request headers are reflected.",
    "No new access paths. Keep authorization in the calling route.",
  ], demoUsage("qwen3:8b", 3970, 420, 0, 2), { verdict: "pass" });
  report(security, 40, "The helper only wraps a stream. The route still needs to check workspace access.");
  post("m-3", 36, "releases", jordan,
    "Release 2.8 · **Events API** is ready for review. Hold the webhook patch until the concurrent replay is green.",
    { pinned: true, card: { issue: stream.id, run: review.id }, reactions: { eyes: [noah, me] } });
  const checkRun = run(76, docs, "p-ollama", "developer", "Completed", 243, 176, [
    "Collected the last three release handoffs.",
    "Separated preflight checks from rollback triggers.",
    "Drafted a five-step release checklist for Jordan to review.",
  ], demoUsage("qwen3:8b", 8170, 990, 0, 3));
  report(checkRun, 175, "I added the approval and rollback criteria. @Jordan Lee please check the observation window.",
    { report: "release-checklist.md", broadcast: true, pinned: true, reactions: { thumbsup: [jordan, alex] } });
  reply(checklist, 120, jordan, "Fifteen minutes is right. Let’s use it for 2.8.");
  post("window", 7, "releases", jordan,
    "@Demo operator Can you cover the first 15 minutes after rollout? I’ll watch the error rate.",
    { card: { issue: docs.id, run: checkRun.id } });
  post("rollback", 56, "releases", maya, "Rollback target is still 2.7.4. We can revert the API helper without changing the data format.");
  post("release-27", 2880, "releases", jordan, "2.7.4 is out. Queue lag returned to normal in under three minutes.",
    { reactions: { tada: [maya, alex, noah] } });

  const exporter = run(86, telemetry, "p-ollama", "developer", "Running", 14, 4, [
    "Loaded the failed job’s last successful partition.",
    "Split the input into 24 hourly batches.",
    "Replayed 18 of 24 partitions within the memory budget.",
  ], demoUsage("qwen3:8b", 10420, 1650, 0, 4));
  const failed = run(75, telemetry, "p-ollama", "developer", "Failed", 504, 485, [
    "Loaded the previous day’s events.",
    "Reached the memory cap while encoding the last partition.",
    "Export stopped at 512 MB. The last checkpoint is intact.",
  ], demoUsage("qwen3:8b", 6580, 420, 0, 2));
  report(failed, 482, "The checkpoint survived. The exporter still holds all encoded batches in memory.");
  reply(exportRoot, 98, noah, "I’ve switched the writer to flush each batch. @developer try a full replay now.");
  report(exporter, 10, "Resuming from the saved checkpoint. Peak memory is down to 94 MB so far.", { broadcast: true });
  const queued = run(85, telemetry, "p-codex", "qa", "Queued", 9, 5, [
    "Queued the recovery check.", "Waiting for the hourly replay.",
  ], null, { waitingReason: "Waiting for the export replay to finish." });
  report(queued, 5, "Once the replay finishes I’ll interrupt an export at hour 12 and check for duplicate rows.");
  const locked = run(70, tools, "p-codex", "developer", "Completed", 3410, 3290, [
    "Compared runtime versions on both machines.",
    "Pinned the same runtime in CI and local setup.",
    "Both machines produced identical bundles.",
  ], demoUsage("gpt-5.4", 9860, 1400, 0.037, 4));
  report(locked, 3288, "The two checksums match. Both workers now use the pinned toolchain.", { reactions: { white_check_mark: [jordan] } });
  post("m-4", 50, "agent-ops", maya,
    "Provider rotation · Codex has retries, Claude has keyboard review, and the local GPU is free for telemetry.",
    { pinned: true });
  post("handover", 22, "agent-ops", noah, "@Alex Rivera Once the keyboard review is done, leave the prototype attached for the next shift.");
  post("capacity", 4, "agent-ops", alex, "The prototype report is in #design. The build machine is ready for another task.");

  const bench = run(74, cache, "p-codex", "qa", "Completed", 623, 575, [
    "Compared cold and warm lookups over 5,000 requests.",
    "Repeated 200 reads immediately after revocation.",
    "Two stale reads after revocation. Hold the rollout.",
  ], demoUsage("gpt-5.4", 8135, 920, 0.031, 3),
  { verdict: "changes_requested", findings: ["Invalidate on role change before returning success."] });
  report(bench, 574, "Warm reads are faster, but 2 of 200 revocation checks returned stale membership.",
    { report: "cache-benchmark.csv", pinned: true, broadcast: true });
  const paused = run(80, cache, "p-codex", "developer", "Paused", 422, 398, [
    "Traced the stale entry to the revocation handler.",
    "Located a second cache in the console API.",
    "Paused while Noah confirms which service owns invalidation.",
  ], demoUsage("gpt-5.4", 6150, 850, 0.026, 3));
  report(paused, 397, "The API and edge both hold a copy. Waiting for a single invalidation owner.");
  reply(cacheRoot, 74, noah, "The API owns it. I’ll take care of the edge notification.");
  post("cache-owner", 32, "infrastructure", noah,
    "@Demo operator The API team confirmed ownership. Please resume the cache session with that instruction.",
    { card: { issue: cache.id, run: paused.id } });
  reply(snapshots, 114, maya, "I can restore the fixture in 38 seconds. Next I’ll compare every branch and review link.");
  reply(readinessRoot, 883, jordan, "A busy queue is fine as long as the heartbeat is fresh. Let’s test a stalled worker separately.");
  post("r2", 268, "infrastructure", jordan, "Snapshot retention stays at seven days during the migration. I’ve scheduled a second restore test.");

  const firstRun = run(73, onboarding, "p-proto", "delegate", "Completed", 699, 644, [
    "Mapped the first-run path from channel to board.",
    "Tried a prefilled sample and a read-only example.",
    "Recommended a dismissible example that opens the source conversation.",
  ], demoUsage("gemini-3-pro", 7340, 1480, 0.032, 3),
  { template: starterTemplates.find((t) => t.id === "prototyper") });
  report(firstRun, 640, "The example works best next to the empty board. @Alex Rivera I’d open the thread first and keep the ticket one click away.",
    { broadcast: true, reactions: { heart: [alex, maya] } });
  const validation = run(81, edge, "p-ollama", "qa", "Completed", 395, 367, [
    "Checked missing, malformed and oversized request IDs.",
    "Confirmed valid IDs survive a round trip.",
    "All 18 request-header checks passed.",
  ], demoUsage("qwen3:8b", 5430, 840, 0, 3), { verdict: "pass" });
  report(validation, 366, "18 checks passed. The edge now replaces invalid IDs before forwarding the request.");
  reply(headers, 305, maya, "Shipped. The logs agree across both services.", { reactions: { rocket: [noah, jordan] } });
  activity(400, "git", maya.name, "pushed a commit", "Tighten validation on edge requests", "vector-api", "vector-api");
  activity(46, "git", "Claude", "pushed a review branch", stream.title, "vector-api", "vector-api");
  activity(45, "issue", "Claude", "moved an issue to In review", stream.title, stream.id, stream.id);
  activity(304, "issue", maya.name, "closed an issue", edge.title, edge.id, edge.id);
  activity(3290, "git", "Codex", "updated the build scripts", tools.title, "infra-kit", "infra-kit");
  activity(3280, "issue", jordan.name, "closed an issue", tools.title, tools.id, tools.id);
  activity(175, "issue", jordan.name, "requested a checklist review", docs.title, docs.id, docs.id);
  activity(21, "git", alex.name, "updated the palette prototype", "Restore focus to the launcher", "console-web", "console-web");

  post("dm-replay", 78, mayaDM, maya, "Do you have time to look at the staging replay with me?");
  post("dm-yes", 63, mayaDM, me, "Yes. Send me the delivery ID and I’ll compare it to the receipt log.");
  post("dm-id", 30, mayaDM, maya, "It’s wh_715. The retry fixture is in #engineering under ENG-142.",
    { card: { issue: retry.id, run: builder.id }, reactions: { eyes: [me] } });
  post("dm-followup", 2, mayaDM, maya, "The single retry looks good now. I’d like your take on the concurrent case.");
  post("dm-notes", 185, jordanDM, jordan, "I’m editing the release notes. Do we want to mention webhooks yet?");
  post("dm-hold", 161, jordanDM, me, "Let’s wait for the replay. We can ship streaming on its own.");
  post("dm-check", 58, jordanDM, jordan, "Agreed. The notes now cover the events API only.",
    { reactions: { thumbsup: [me] } });

  s.chatPrefs = {
    [me.id]: {
      stars: ["engineering", "releases"],
      saved: ["m-1", "m-3", "palette", "cache-owner"],
      read: {
        engineering: at(31), design: at(26), releases: at(30),
        infrastructure: at(23), "agent-ops": at(1),
        [mayaDM]: at(10), [jordanDM]: at(40),
      },
    },
  };
  s.runs.sort((a, b) => b.created - a.created);
  s.messages.sort((a, b) => b.at - a.at);
  s.events.sort((a, b) => b.at - a.at);
  s.work.sort((a, b) => a.at - b.at);
  return s;
}
