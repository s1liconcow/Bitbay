// Stage IDs are stable so provider handoffs and existing issues survive reapplication.
export const topologies = [
  {
    id: "swarm",
    name: "Research swarm",
    description:
      "Split a broad question into independent investigations, then combine the evidence.",
    source: "How we built our multi-agent research system",
    url: "https://www.anthropic.com/research/multi-agent-research-system",
    roles: [
      {
        key: "lead",
        name: "Research lead",
        harness: "claude",
        prompt:
          "Decompose the request into independent questions. Create bounded follow-up issues with stepId swarm-evidence or swarm-alternatives, including the evidence each should return. Hand the parent to swarm-synthesis.",
      },
      {
        key: "researcher",
        name: "Evidence researcher",
        harness: "codex",
        prompt:
          "Investigate the assigned question. Cite primary evidence, record uncertainties and attach a concise findings note before handing off.",
      },
      {
        key: "scout",
        name: "Alternatives researcher",
        harness: "agy",
        prompt:
          "Independently investigate competing approaches and counterexamples. Record sources, limitations and findings in a handoff note.",
      },
      {
        key: "editor",
        name: "Research synthesizer",
        harness: "claude",
        prompt:
          "Read the findings from the linked follow-ups. Reconcile disagreements, cite the evidence and identify open questions for human review.",
      },
    ],
    stages: [
      {
        id: "swarm-brief",
        name: "Frame the question",
        role: "lead",
        next: ["swarm-synthesis"],
      },
      {
        id: "swarm-evidence",
        name: "Gather evidence",
        role: "researcher",
        slots: 2,
        next: ["swarm-review"],
      },
      {
        id: "swarm-alternatives",
        name: "Explore alternatives",
        role: "scout",
        next: ["swarm-review"],
      },
      {
        id: "swarm-synthesis",
        name: "Synthesize findings",
        role: "editor",
        manual: true,
        next: ["swarm-review"],
      },
      { id: "swarm-review", name: "Human review", next: [] },
    ],
    handoff:
      "Investigators can run on separate follow-ups in parallel. Queue synthesis on the parent when their findings are ready.",
  },
  {
    id: "adversarial",
    name: "Adversarial review",
    description:
      "Have a second harness challenge the implementation and a third verify the resolution.",
    source: "Improving factuality and reasoning through multiagent debate",
    url: "https://arxiv.org/abs/2305.14325",
    roles: [
      {
        key: "builder",
        name: "Implementer",
        harness: "codex",
        prompt:
          "Implement the requested change and record evidence for its acceptance criteria. Address concrete objections on a return visit.",
      },
      {
        key: "critic",
        name: "Adversarial reviewer",
        harness: "claude",
        prompt:
          "Independently check the implementer's assumptions, edge cases and acceptance criteria. Return actionable objections for revision or hand evidence to the verifier.",
      },
      {
        key: "verifier",
        name: "Independent verifier",
        harness: "agy",
        prompt:
          "Recheck each disputed claim against the work and its acceptance criteria. Record which claims hold, then hand the result to a human or request revision.",
      },
    ],
    stages: [
      {
        id: "debate-build",
        name: "Implement",
        role: "builder",
        next: ["debate-critique"],
      },
      {
        id: "debate-critique",
        name: "Challenge",
        role: "critic",
        next: ["debate-build", "debate-verify"],
      },
      {
        id: "debate-verify",
        name: "Verify resolution",
        role: "verifier",
        next: ["debate-build", "debate-signoff"],
      },
      { id: "debate-signoff", name: "Human sign-off", next: [] },
    ],
    handoff:
      "The reviewer and verifier can return work to the implementer before human sign-off.",
  },
  {
    id: "refinement",
    name: "Evaluator–optimizer",
    description:
      "Refine a draft against explicit criteria with a focused author and evaluator.",
    source: "Building effective agents",
    url: "https://www.anthropic.com/research/building-effective-agents",
    roles: [
      {
        key: "author",
        name: "Draft author",
        harness: "claude",
        prompt:
          "Produce a draft that meets the issue's criteria. On revision, address each evaluator comment and explain the change.",
      },
      {
        key: "evaluator",
        name: "Quality evaluator",
        harness: "codex",
        prompt:
          "Evaluate the draft against its stated criteria. Provide concrete revision requests or pass it to a human. Escalate unresolved disagreements to human review.",
      },
    ],
    stages: [
      {
        id: "refine-draft",
        name: "Draft",
        role: "author",
        next: ["refine-evaluate"],
      },
      {
        id: "refine-evaluate",
        name: "Evaluate",
        role: "evaluator",
        next: ["refine-draft", "refine-approve"],
      },
      { id: "refine-approve", name: "Approve", next: [] },
    ],
    handoff:
      "The evaluator can request another draft or pass the work to a human for approval.",
  },
];

export function suggestedTopologies(message) {
  if (
    /\b(?:create|file|add|draft) (?:an? |new |the )*(?:issue|ticket|task)\b/i.test(
      message,
    )
  )
    return [];
  const setup =
    /\b(set ?up|configur\w*|design|suggest|help|plan|recommend|choose|use|organiz\w*|create)\b/i.test(
      message,
    );
  const workflow =
    /\b(workflows?|stages?|agent roles?|topolog(?:y|ies)|team patterns?)\b/i.test(
      message,
    );
  const named = [
    ["swarm", /\bswarm\b|parallel research/i],
    [
      "adversarial",
      /adversarial review|multi.?agent debate|cross.harness review/i,
    ],
    ["refinement", /evaluator.{1,8}optimi[sz]er|draft and refin/i],
  ].find(([, pattern]) => pattern.test(message));
  if (named && (setup || workflow || message.trim().split(/\s+/).length <= 3))
    return [named[0]];
  if (workflow && (setup || /\btopolog(?:y|ies)\b/i.test(message)))
    return topologies.map((item) => item.id);
  return [];
}

export function retainedStages(project, issues, preset) {
  const occupied = new Set(
    issues
      .filter((issue) => issue.projectId === project.id)
      .map((issue) => issue.stepId),
  );
  return project.steps.filter(
    (step) =>
      occupied.has(step.id) &&
      !preset.stages.some((stage) => stage.id === step.id),
  );
}
