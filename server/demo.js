import { renderMockup } from "./mockups.js";

// Fixtures have the same identities as the directory, composer and DM picker.
export function demoPeople() {
  return [
    { id: "demo-operator", name: "Demo operator", role: "operator" },
    ...["Maya Chen", "Alex Rivera", "Jordan Lee", "Noah Park"].map(
      (name, i) => ({ id: "sample-" + i, name, role: "operator" }),
    ),
  ];
}

export const demoReports = {
  "command-palette.html": renderMockup({
    title: "Command palette",
    layout: "stack",
    elements: [
      { kind: "field", label: "Find a command", detail: "issue" },
      { kind: "action", label: "Create issue", detail: "Enter to open" },
      { kind: "row", label: "Go to issue board", detail: "G then I" },
      { kind: "note", label: "↑ ↓ to navigate  ·  Esc to close", detail: "Restore focus to the launcher on close." },
    ],
  }),
  "retry-replay.csv": `delivery,attempt,condition,expected_writes,observed_writes
wh_715,1,timeout_after_commit,1,1
wh_715,2,redelivery,0,1
wh_716,1,success,1,1
wh_717,1,timeout_before_commit,0,0
wh_717,2,retry,1,1
`,
  "keyboard-review.md": `# ENG-139 · Command palette

| Action | Expected result | Prototype |
| --- | --- | --- |
| Open with Cmd/Ctrl + K | Focus lands on search | Pass |
| Arrow down after filtering | Announce the first match | Pass |
| Escape with a nested list open | Return to the previous list | Pass |
| Escape from the root | Restore the original button | Needs a fix |

Keep the focus ring visible when a shortcut closes the palette.
`,
  "release-checklist.md": `# Orbit Studio · Release checklist

- [ ] Confirm the reviewed commit matches the candidate.
- [ ] Check event stream headers and reconnect from the last event ID.
- [ ] Replay a timed-out webhook twice and check for a single write.
- [ ] Ask the release owner for approval in the source thread.
- [ ] Watch error rate and p95 latency for 15 minutes.

Pause the rollout if delivery count exceeds unique webhook IDs.
`,
  "cache-benchmark.csv": `scenario,requests,p50_ms,p95_ms,stale_reads
uncached,5000,28,84,0
warm,5000,6,12,0
revoked_member,200,7,14,2
`,
};

export function demoUsage(model, inputTokens, outputTokens, costUsd, calls = 1) {
  return {
    models: [model], inputTokens, outputTokens, costUsd, calls,
    cachedInputTokens: Math.floor(inputTokens / 384) * 128,
    missingTokens: 0, missingCost: 0,
  };
}
