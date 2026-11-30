export const PROVIDERS = ["Codex", "Claude", "Antigravity"];
export const PRIORITIES = ["Low", "Medium", "High", "Urgent"];
export const LABELS = [
  "Feature",
  "Design",
  "Infrastructure",
  "Bug",
  "Research",
  "Improvement",
];
export const COLORS = ["violet", "blue", "mint", "amber", "rose", "slate"];

export function defaultSteps() {
  return [
    {
      id: "intake",
      name: "Intake",
      color: "slate",
      agents: ["chief"],
      next: ["design", "build"],
      glyph: "intake",
    },
    {
      id: "design",
      name: "Design",
      color: "violet",
      agents: ["claude", "antigravity"],
      next: ["build", "review"],
      glyph: "design",
    },
    {
      id: "build",
      name: "Build",
      color: "blue",
      agents: ["codex", "claude"],
      next: ["review"],
      glyph: "build",
    },
    {
      id: "review",
      name: "Review",
      color: "amber",
      agents: [],
      next: ["design", "build"],
      glyph: "review",
    },
  ];
}

export function createInitialState(now = Date.now()) {
  const projects = [
    {
      id: "platform",
      name: "Platform v2",
      prefix: "PLT",
      color: "violet",
      nextNumber: 35,
      steps: defaultSteps(),
    },
    {
      id: "devtools",
      name: "Developer tools",
      prefix: "DEV",
      color: "mint",
      nextNumber: 1,
      steps: defaultSteps(),
    },
    {
      id: "infrastructure",
      name: "Infrastructure",
      prefix: "INF",
      color: "amber",
      nextNumber: 1,
      steps: defaultSteps(),
    },
  ];
  const profiles = [
    {
      id: "chief",
      name: "Chief of Staff",
      provider: "Built-in",
      model: "Workspace planner",
      thinking: "Standard",
      prompt:
        "Translate team intent into scoped, reviewable issues. Read the current board, surface human handoffs, and coordinate follow-up work.",
      role: "Planning & coordination",
    },
    {
      id: "codex",
      name: "Codex",
      provider: "Codex",
      model: "gpt-5.4",
      thinking: "High",
      prompt:
        "Implement focused changes in the connected repository. Read the issue and its artifacts, verify your work, and leave a clear handoff for the next step.",
      role: "Software engineering",
    },
    {
      id: "claude",
      name: "Claude",
      provider: "Claude",
      model: "sonnet",
      thinking: "High",
      prompt:
        "Turn product intent into thoughtful designs and well-reviewed code. Record design decisions and identify follow-up issues for the Chief of Staff.",
      role: "Design & code review",
    },
    {
      id: "antigravity",
      name: "Antigravity",
      provider: "Antigravity",
      model: "gemini-3-pro",
      thinking: "Medium",
      prompt:
        "Develop and validate interaction prototypes. Attach findings and coordinate with the team before handing work to the next step.",
      role: "Prototyping & validation",
    },
  ];
  const members = [
    { id: "mira", name: "Mira Chen", avatar: "rose" },
    { id: "noah", name: "Noah Kim", avatar: "teal" },
    { id: "jules", name: "Jules Rivera", avatar: "gold" },
  ];
  const rows = [
    [
      34,
      "intake",
      "Add workspace-level permissions",
      "Feature",
      "High",
      "chief",
      "Define workspace roles and make project access explicit for owners, members, and guests.",
    ],
    [
      31,
      "intake",
      "Investigate slow cold starts",
      "Research",
      "Medium",
      "chief",
      "Measure startup latency on a clean environment and identify the largest contributor.",
    ],
    [
      29,
      "intake",
      "Surface deployment health in the dashboard",
      "Improvement",
      "Low",
      "antigravity",
      "Show the latest deployment result and health checks on the project dashboard.",
    ],
    [
      32,
      "design",
      "Design the onboarding flow",
      "Design",
      "High",
      "claude",
      "Design a first-run experience that takes a team from an empty workspace to its first agent handoff.",
    ],
    [
      28,
      "design",
      "Map the agent handoff states",
      "Research",
      "Medium",
      "antigravity",
      "Capture waiting, working, and human-review states. Specify the transitions and their visual treatment.",
    ],
    [
      33,
      "build",
      "Implement the event stream API",
      "Feature",
      "High",
      "codex",
      "Expose an ordered stream of workspace events with a resumable cursor and stable event identifiers.",
    ],
    [
      30,
      "build",
      "Fix retry logic in the job queue",
      "Bug",
      "Urgent",
      "claude",
      "Preserve the job identity across retries and stop repeated delivery of completed work.",
    ],
    [
      26,
      "build",
      "Add indexes for issue search",
      "Infrastructure",
      "Low",
      "codex",
      "Index project, status, and updated time. Measure the change against typical board searches.",
    ],
    [
      27,
      "review",
      "Review the API versioning spec",
      "Infrastructure",
      "Medium",
      "mira",
      "Confirm the proposed version policy with the team and leave a decision before implementation.",
    ],
    [
      25,
      "review",
      "Polish settings navigation",
      "Design",
      "Low",
      "noah",
      "Review the updated grouping, focus order, and keyboard navigation in workspace settings.",
    ],
  ];
  const issues = rows.map(
    ([n, stepId, title, label, priority, assignee, description], i) => ({
      id: "plt-" + n,
      key: "PLT-" + String(n).padStart(3, "0"),
      projectId: "platform",
      stepId,
      title,
      label,
      priority,
      assignee,
      description,
      parentId: null,
      done: false,
      createdAt: now - (i + 12) * 3600000,
      updatedAt: now - (i + 1) * 61000,
      notes: [],
      artifacts: [],
    }),
  );
  const notes = {
    34: [
      [
        "chief",
        "update",
        "Scoped the owner, member, and guest roles for design.",
      ],
      ["mira", "note", "Project-level overrides should be explicit."],
    ],
    31: [["chief", "update", "Added the baseline measurement to the issue."]],
    32: [
      [
        "claude",
        "update",
        "The first-run wireframes are ready. I kept the initial setup to two decisions.",
      ],
      [
        "mira",
        "note",
        "The workspace preview makes the second step much clearer.",
      ],
      [
        "antigravity",
        "update",
        "The prototype covers the empty and returning-workspace states.",
      ],
    ],
    28: [
      [
        "antigravity",
        "update",
        "Documented the transition back to design after human review.",
      ],
    ],
    33: [
      [
        "codex",
        "update",
        "The cursor contract is implemented. I’m checking the reconnect path.",
      ],
      ["noah", "note", "Please include a sample event in the handoff."],
    ],
    30: [
      [
        "claude",
        "update",
        "Found two paths that retry a finished job. The fix uses a stable operation identifier.",
      ],
    ],
    27: [
      [
        "codex",
        "update",
        "Attached the proposed version policy for human review.",
      ],
      ["mira", "note", "I’ll review the deprecation window with the API team."],
    ],
    25: [
      [
        "claude",
        "update",
        "The new settings grouping is ready for a keyboard pass.",
      ],
    ],
  };
  for (const issue of issues) {
    const n = Number(issue.id.split("-")[1]);
    issue.notes = (notes[n] || []).map(([author, type, body], i) => ({
      id: issue.id + "-n" + i,
      author,
      type,
      body,
      at: issue.updatedAt - (4 - i) * 60000,
    }));
  }
  const byId = (id) => issues.find((i) => i.id === id);
  byId("plt-32").artifacts.push({
    id: "wireframes",
    name: "Onboarding wireframes",
    type: "mockup",
    visual: "onboarding",
    at: now - 3600000,
    author: "claude",
  });
  byId("plt-33").artifacts.push({
    id: "event-contract",
    name: "event-contract.json",
    type: "text",
    body: '{\n  "type": "issue.updated",\n  "cursor": "evt_1084",\n  "version": 1\n}',
    at: now - 2600000,
    author: "codex",
  });
  byId("plt-27").artifacts.push({
    id: "version-policy",
    name: "API versioning spec.md",
    type: "text",
    body: "# API versioning\n\nUse a stable major version in every public endpoint. Additive fields are backwards compatible.\n\n## Deprecation\n\nAnnounce breaking changes and keep the previous version available for one release cycle.",
    at: now - 4600000,
    author: "codex",
  });
  const events = issues
    .flatMap((i) =>
      i.notes.map((n) => ({
        id: n.id,
        at: n.at,
        author: n.author,
        projectId: i.projectId,
        issueId: i.id,
        text:
          (n.type === "note" ? "left a note on " : "posted an update on ") +
          i.key,
      })),
    )
    .sort((a, b) => b.at - a.at);
  return {
    version: 1,
    workspace: "Orbit Studio",
    projects,
    profiles,
    members,
    issues,
    events,
    chats: [],
    jobs: [],
    credentials: [],
    receipts: [],
  };
}
