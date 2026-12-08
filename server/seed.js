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
export function demoState(now = Date.now()) {
  const s = blankState(),
    minute = 60000;
  s.workspace = "Vector Labs";
  s.channels.push(
    {
      id: "releases",
      name: "releases",
      topic: "Release notes and rollout coordination.",
    },
    {
      id: "agent-ops",
      name: "agent-ops",
      topic: "Agent handoffs, reviews and local providers.",
    },
  );
  s.repos = ["vector-api", "console-web", "infra-kit"].map((name, i) => ({
    id: name,
    name,
    description: [
      "Core API and edge services",
      "Engineering console frontend",
      "Infrastructure and deployment tooling",
    ][i],
    refs: {},
    keys: [],
    created: now - 48 * 3600000,
  }));
  const titles = [
    "Fix retry logic in webhook delivery",
    "Add streaming to the events API",
    "Migrate session storage to R2",
    "Refine command palette shortcuts",
    "Document the release checklist",
    "Normalize edge request headers",
    "Split the telemetry export job",
    "Cache workspace membership lookups",
    "Update the onboarding flow",
    "Add a readiness endpoint",
    "Improve error boundaries",
    "Pin the runtime toolchain",
  ];
  s.seq = 142;
  s.issues = titles.map((title, i) => ({
    label: [
      "Bug",
      "Feature",
      "Infrastructure",
      "Design",
      "Research",
      "Improvement",
    ][i % 6],
    ...(i === 3 || i === 9 ? { lane: "design" } : {}),
    id: "ENG-" + (142 - i),
    title,
    description: [
      "Webhook retries occasionally enqueue the same delivery twice. Add an idempotent guard and cover the retry path.",
      "Stream workspace events as they arrive and recover cleanly after a disconnect.",
      "Move session snapshots to R2 and preserve the existing restore flow.",
    ][i % 3],
    priority: [
      "Urgent",
      "High",
      "High",
      "Medium",
      "Low",
      "High",
      "Medium",
      "Medium",
      "Medium",
      "Low",
      "Low",
      "Low",
    ][i],
    stage: [
      "In progress",
      "In review",
      "Backlog",
      "In progress",
      "Backlog",
      "Done",
    ][i % 6],
    assignee: ["Codex", "Claude", "Maya Chen", "Alex Rivera"][i % 4],
    created: now - (i + 2) * 3600000,
  }));
  s.providers = [
    ["p-codex", "Codex", "Codex CLI", "devbox-01"],
    ["p-claude", "Claude", "Claude Code", "studio-m2"],
    ["p-ollama", "Ollama", "Ollama", "local-gpu"],
  ].map(([id, name, harness, machine]) => ({
    id,
    name,
    harness,
    machine,
    seen: now,
    sample: true,
  }));
  s.runs = [
    ["run-84", 0, 0, "Running"],
    ["run-83", 1, 3, "Running"],
    ["run-82", 1, 1, "Review"],
    ["run-81", 2, 5, "Completed"],
  ].map(([id, p, i, status]) => ({
    id,
    provider: s.providers[p].id,
    harness: s.providers[p].harness,
    issue: s.issues[i].id,
    repo: id === "run-82" ? "vector-api" : s.repos[p % 2].id,
    ...(id === "run-82"
      ? {
          branch: "runs/demo-events-review",
          summary:
            "Adds an event-stream response and documents its content type. Review the two changed files before merging.",
        }
      : {}),
    status,
    created: now - (i + 4) * minute,
    log: [
      {
        at: now - 4 * minute,
        text:
          status === "Running"
            ? "Provider claimed this task."
            : status === "Review"
              ? "Pushed changes to the review branch."
              : "Run completed. Findings are ready in the issue.",
      },
    ],
    sample: true,
  }));
  const messages = [
    [
      "m-1",
      "engineering",
      "Maya Chen",
      "The reconnect fix is looking good. Can we cover the timeout case before the next deploy?",
      8,
    ],
    [
      "m-2",
      "engineering",
      "Alex Rivera",
      "I'll check the webhook retries and bring the trace back here.",
      32,
    ],
    [
      "m-3",
      "releases",
      "Jordan Lee",
      "Release branch is ready for the final smoke test.",
      45,
    ],
    [
      "m-4",
      "agent-ops",
      "Maya Chen",
      "The local GPU worker is available for the documentation pass.",
      54,
    ],
    [
      "m-5",
      "engineering",
      "Noah Park",
      "The new stream endpoint is ready for another pair of eyes.",
      72,
    ],
  ];
  s.messages = messages.map(([id, channel, author, body, m]) => ({
    id,
    channel,
    author,
    body,
    at: now - m * minute,
  }));
  const people = ["Maya Chen", "Alex Rivera", "Jordan Lee", "Noah Park"];
  for (const m of s.messages) m.authorId = "sample-" + people.indexOf(m.author);
  const retry = s.messages.find((m) => m.id === "m-1"),
    stream = s.messages.find((m) => m.id === "m-5");
  retry.reactions = {
    eyes: [
      { id: "sample-1", name: "Alex Rivera" },
      { id: "sample-3", name: "Noah Park" },
    ],
  };
  stream.pinned = true;
  stream.reactions = {
    rocket: [
      { id: "sample-0", name: "Maya Chen" },
      { id: "sample-2", name: "Jordan Lee" },
    ],
  };
  s.messages.push({
    id: "m-6",
    channel: "engineering",
    author: "Alex Rivera",
    authorId: "sample-1",
    parent: "m-1",
    body: "I’ll add a timeout fixture to the retry tests and link the run here.",
    at: now - 6 * minute,
  });
  s.issues[0].source = "m-1";
  s.issues[1].source = "m-5";
  const recent = [
    [
      "agent",
      "Codex",
      "started a run",
      "Fix retry logic in webhook delivery",
      "ENG-142",
      "run-84",
      2,
    ],
    [
      "git",
      "Maya Chen",
      "pushed a commit",
      "Tighten validation on edge requests",
      "vector-api",
      "vector-api",
      5,
    ],
    [
      "chat",
      "Maya Chen",
      "posted in #engineering",
      messages[0][3],
      "#engineering",
      "m-1",
      8,
    ],
    [
      "issue",
      "Claude",
      "moved an issue to In review",
      titles[1],
      "ENG-141",
      "ENG-141",
      14,
    ],
    [
      "agent",
      "Claude",
      "requested a code review",
      "Add streaming to the events API",
      "ENG-141",
      "run-82",
      23,
    ],
    [
      "chat",
      "Alex Rivera",
      "posted in #engineering",
      messages[1][3],
      "#engineering",
      "m-2",
      32,
    ],
    [
      "git",
      "Noah Park",
      "pushed a commit",
      "Add a readiness probe",
      "infra-kit",
      "infra-kit",
      38,
    ],
    [
      "issue",
      "Jordan Lee",
      "opened an issue",
      titles[2],
      "ENG-140",
      "ENG-140",
      43,
    ],
    [
      "chat",
      "Jordan Lee",
      "posted in #releases",
      messages[2][3],
      "#releases",
      "m-3",
      45,
    ],
  ];
  s.events = recent.map(([type, actor, action, detail, ref, target, m], i) => ({
    id: "recent-" + i,
    type,
    actor,
    action,
    detail,
    ref,
    target,
    at: now - m * minute,
  }));
  const shape = [
    1, 2, 1, 2, 3, 4, 7, 5, 3, 3, 4, 7, 11, 8, 5, 4, 7, 11, 15, 10, 6, 8, 6, 3,
  ];
  for (let h = 0; h < 23; h++)
    for (let n = 0; n < shape[h]; n++) {
      const i = (h * 7 + n) % recent.length,
        [type, actor, action, detail, ref, target] = recent[i];
      s.events.push({
        id: "history-" + h + "-" + n,
        type,
        actor,
        action,
        detail,
        ref,
        target,
        at: now - (24 - h - (n + 0.5) / shape[h]) * 3600000,
      });
    }
  s.events.sort((a, b) => b.at - a.at);
  return s;
}
