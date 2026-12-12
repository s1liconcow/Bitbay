import { starterSkills } from "../public/skills.js";

// Self-contained guides for the Markdown runner. Keep external tools optional
// and link to the specific upstream workflows these guides describe.
export const guides = {
  "impeccable/SKILL.md": `---
name: impeccable
description: Design, critique and refine user interfaces.
---

# Impeccable

Apply this guide to interface work. Start with the requested outcome and the
people who will use it. Read PRODUCT.md and DESIGN.md if present, then inspect
the relevant screen, its neighboring screens and the shared components.

If the project has Impeccable installed, use its context command from the
project root and follow the relevant playbook in the installed skill. Use
critique for usability, audit for technical checks and polish for a final pass.
With only Markdown available, work directly from the following checklist.

## Shape the experience

- Name the primary task and the next action a visitor should recognize.
  For a tool, prioritize fast scanning and predictable controls. For a reading
  surface, prioritize type and measure. For a marketing page, show real product
  evidence. For an immersive experience, give the subject room to lead.
- Preserve established type, tokens, language and interaction patterns when
  refining an existing interface. For a redesign, choose a visual direction
  grounded in the brief. Keep facts, working controls and user data intact.
- Establish hierarchy with type size, spacing, alignment and contrast. Remove
  redundant containers, repeated labels and decorative effects that compete
  with the primary action. Group decisions that a user must make together.

## Critique and audit

1. Walk the main flow as a first-time visitor and a returning user. Check what
   each action changes, how progress is communicated and how to recover.
2. Exercise keyboard order, focus visibility and restoration, control names,
   text contrast and reduced motion. Make status legible without color.
3. Try narrow and wide screens, zoom, long labels, empty data, slow responses
   and failed submissions. Verify that errors preserve the user's work.
4. Inspect the actual render when available. For a review, rank findings by
   user impact and cite each screen, reproduction step and smallest useful fix.
   For implementation, recheck the affected states after changes. Identify
   any checks that were limited to reading the code.

[Impeccable](https://impeccable.style/) · [Full skill and tooling](https://github.com/pbakaus/impeccable/tree/d5d8b7526ed8818e8715ae446ed60dc3d949c900/.agents/skills/impeccable)
`,
  "pixelcore/SKILL.md": `---
name: pixelcore
description: Compose readable, lit pixel art scenes and playable 2D games.
---

# Pixelcore

Use for pixel art, sprites, layered 2D games and loops when the brief calls
for them. Respect the project's engine and art direction. If Pixelcore is
installed, use its game route and reference tools from the skill directory.
The following process also works with an existing renderer.

For an installed Pixelcore skill, set S to its absolute directory. Inspect
the game route, then create a starter only for a new game in a fresh folder.
Choose the size to match the brief. For example,

    node "$S/scripts/ref.mjs" --route game
    node "$S/scripts/new-project.mjs" my-game --kind game --size 480x270

From the game folder, inspect a rendered frame and check for runtime errors.

    node "$S/scripts/shot.mjs" index.html --out shots/play.png --step 60 --strict

## Plan a playable frame

1. Pick the logical pixel resolution, visible play area, camera bounds and
   subject scale. Block out the player, goal, hazards and traversable surfaces
   with simple silhouettes. Test one complete interaction before detailing it.
2. Split the frame into sky, distant scenery, gameplay and foreground planes.
   Move distant planes more slowly than the camera. Keep obstacles and actors
   on the same gameplay plane. Leave clear space for prompts and the HUD.
3. Choose a small palette with distinct values for each plane. Give the
   player and important pickups strong local contrast. Check a grayscale
   frame at play size to catch hidden edges and confusing overlaps.

## Light, motion and checks

- Describe materials and surface shapes before lighting. Choose a key light,
  place contact shadows at feet and bases, and use haze to separate distance.
  Apply lighting before snapping the frame to the palette. Keep highlights
  and reflections consistent with the light source.
- Advance simulation in fixed steps. Keep subpixel positions for physics,
  then snap camera-relative positions for drawing. Scale with nearest-neighbor
  sampling. Test movement in both directions and across camera boundaries.
- Give actions readable anticipation, contact and recovery poses. Tie effects
  and sound to gameplay events. For a loop, compare the seam and avoid a
  repeated end frame.
- Play through start, input, collision, win or loss and restart. Inspect
  captured frames for shimmer, broken silhouettes and obscured controls.
  Report the controls, tested states and any missing runtime checks.

[Pixelcore engine, project starters and capture tools](https://github.com/xikhar/pixelcore/tree/d6ed15e496217985402e6ef0f6c37bb6d35d7b42/skills/pixelcore)
`,
  "verify-local/SKILL.md": `---
name: verify-local
description: Exercise stateful services under retries, crashes and concurrent operations.
---

# Verify Local

Use when correctness depends on ordering, persistence or recovery. Start with
one production operation and a property that can be checked independently,
such as one committed effect per idempotency key after a lost reply.

## Define the experiment

1. Trace the production path from request through commit and response. Identify
   who owns state. Control time, entropy, I/O and scheduling where practical.
   State what remains real, what is modeled and the bounds of the experiment.
2. Write a small independent oracle. Give each property a stable ID, eligibility
   rule and failure signature. Record witnesses that prove the interesting
   windows were reached. Include a deadline for recovery obligations.
3. Use a JSONL v1 adapter with reset and step operations. Return enabled actions,
   a deterministic digest, checks, witnesses and compact observations. Keep
   diagnostics on stderr. Pin the adapter, contract, fixtures and production
   sources in the manifest. Keep the oracle unchanged during repair.
4. Distinguish failure before commit from a committed write with a lost reply.
   Retry the same request after restart. Count durable effects and compare
   acknowledged operations to independently observed state.

## Explore and replay

Use the project's pinned verify-local binary or an installed copy. Check its
help and use a fresh ignored output directory for each run. For example,

    verify-local doctor verify.json
    verify-local run verify.json --out .verify/run-001 --runs 100 --steps 80 --seconds 30 --seed 1
    verify-local report .verify/run-001/campaign.json

Reproduce a finding with replay, reduce it with shrink, then run regression
on the fixed implementation and start a fresh campaign. Retain the original
trace. Validate the oracle with a seeded fault. Distinguish a bounded pass
from an inconclusive run with missing witnesses or unfinished obligations.
Report actions, replays, assumptions, evidence paths and remaining gaps.

If the toolbox is unavailable, exercise the same failure cases in the native
test suite and identify which checks actually ran. Check real storage and
provider behavior separately.

[Verify Local toolbox, protocol and adapters](https://github.com/s1liconcow/verify-local/tree/bc9203e25b5e1164aac88346faa6bcfda32dc078)
`,
};

// Bitbay instructions are self-contained. UPSTREAM.md, when distributed,
// remains an unmodified reference and is never appended to the prompt.
const workflows = {
  "systematic-debugging": `Use for a defect, failed check or intermittent behavior. Establish the expected
result from the issue, contract or last working revision. Capture a minimal
failing example with the exact input, error, environment and revision.

1. Follow that input from the failing assertion back through the relevant
   boundaries. Compare the first incorrect value with a working case. For
   races, record the order of events and see whether a controlled delay or
   seed reproduces the failure. Keep secrets out of traces.
2. Write one falsifiable explanation. Predict what observation would rule it
   out. Test by changing a single variable in an isolated environment.
3. When the evidence supports the cause, add a regression check that fails
   on the original behavior. If implementing, correct the cause and replay
   the same input, a neighboring success case and the affected test suite.
4. If a fix fails, record what it ruled out. Revisit assumptions about the
   boundary before stacking changes. Report any remaining uncertainty.`,

  "verification-before-completion": `Use when reporting finished work. Match each claim to evidence from the
current revision. A build checks compilation. A regression test checks a
specific case. A deployment needs a version and an observation at the target.

- Read the acceptance criteria and project test instructions. Pick a direct
  check for each affected behavior, including an error path. For a bug fix,
  confirm the original reproduction distinguishes the broken and fixed cases.
- Run the checks after the last relevant edit. Observe the exit status,
  failure count, skipped tests and warnings. Check generated files and the
  final diff for unintended changes. Repeat any checks invalidated by edits.
- For a visual change, inspect the rendered state at the intended sizes.
  For a service, check actual responses and durable state where possible.
- Summarize what ran, what passed, what failed and what remains unverified.
  If required tools or permissions are missing, state the gap and its effect
  on the claim. Keep existing review and release gates in place.`,

  "to-spec": `Use when asked to turn a discussion or plan into a specification. Read the
relevant thread, issue and repository context available in this workspace.
Separate agreed decisions, evidence and assumptions. Resolve questions from
the available material before asking for missing decisions.

Draft a short document in the reply with these sections.

1. Problem and outcome. Identify the affected user and how success is visible.
2. Scope. Describe the main interaction, a recovery case and explicit exclusions.
3. Acceptance criteria. Give observable examples with a starting state, an
   action and the result. Include compatibility or data preservation when relevant.
4. Constraints and open decisions. Link supporting issue IDs and paths. Flag
   unresolved choices that would change the work. Avoid inventing deadlines,
   approvers or implementation requirements.

A draft stays in the reply. Only publish or edit records when requested.
Bitbay issue.create starts delivery. Use it only for an explicit request to
create an issue and begin work. Keep the required tool response format.`,

  "to-tickets": `Use when asked to break an agreed outcome into tickets. Check the board for
existing work first. If the scope is uncertain, label assumptions in the plan.

- Propose the smallest end-to-end slice that exercises the highest-risk
  boundary. Continue with independently demonstrable increments. Each ticket
  should leave the product in a usable, verifiable state.
- Give each draft a temporary ID, outcome-based title, scope, acceptance
  checks and dependencies. Include the actual repository when known. List
  exact output files only when the requester specified them.
- Distinguish a hard dependency from a convenient ordering. Check for cycles
  and gaps against the spec. Show which tickets can start immediately.
- Keep drafts in the reply. Bitbay issue.create starts delivery. Only create
  issues explicitly authorized for delivery. Keep blocked work in the plan
  until ready. Record dependencies in descriptions using confirmed issue IDs.
  Never claim a native blocking link or a new issue without tool confirmation.
  Do not separately dispatch another run for an automatically started issue.`,

  "webapp-testing": `For a runnable web prototype, turn the requested interaction into a browser
test. Use the project's harness and an isolated fixture. Start a local server
only if needed, wait for readiness and stop any server you started.

1. Use Playwright with a fresh context. Capture page errors, failed requests
   and console errors before navigating. Wait for the actual initial control
   to be usable. Locate elements by accessible role, label or stable test ID.
2. Perform the user action with real input. Assert a visible change and, for
   a save, reload and verify persistence. Exercise one recovery case such as
   invalid input, retry or cancellation. Use state assertions instead of sleeps.
3. Try keyboard input and a narrow viewport. Check that actions remain reachable,
   no content is clipped and focus is sensible after closing a dialog.
4. Save sanitized evidence for failures including viewport, steps, expected
   result and observation. Separate application failures from fixture errors.
   If browser execution is unavailable, report the missing checks explicitly.`,

  accessibility: `For a UI review, identify the critical user task and check it against
applicable WCAG 2.2 A and AA criteria. Sample loading, success and error states.

- Navigate with Tab and Shift+Tab. Activate controls with the appropriate
  keyboard keys. Check visible, unobscured focus, popup dismissal, focus
  restoration and an escape from every interactive region.
- Inspect headings, landmarks and accessible names, roles, values and states.
  Check labels, error associations and status announcements. Test with a
  screen reader when available and distinguish manual and automated checks.
- Measure contrast for text (4.5 to 1 normally, 3 to 1 for large text) and
  meaningful control boundaries (3 to 1 where applicable). Check non-color
  cues, reduced motion and alternatives to dragging. Inspect target sizes
  against the 24 CSS pixel AA criterion and its spacing and other exceptions.
- Test zoom and reflow at 320 CSS pixels wide. Report the affected task,
  reproduction, criterion, severity and smallest fix. Retest the interaction.
  A sample audit cannot establish compliance for an entire product.`,

  "react-best-practices": `For a React or Next.js performance task, identify the rendering mode and
framework version first. Profile one slow user path in a production-like
build. Record the route, data size, network waterfall and expensive commits.

1. Draw the data dependencies. Start independent reads together where safe,
   keep authorization ahead of protected work and avoid refetching identical
   data on a single request. Scope caches to the right user and lifetime.
2. Check the client boundary. Keep secrets and server-only dependencies out
   of browser bundles. Pass only the fields used. Defer heavy optional UI
   until needed and reserve its layout while loading.
3. Locate unnecessary renders with the profiler. Derive values during render,
   keep state near its consumers and clean up subscriptions. Add memoization
   where a measured cost and stable inputs justify it.
4. Compare the same path after changes. Check hydration, loading, failure
   and navigation behavior. Report timing or size deltas with their conditions.`,

  "supabase-postgres-best-practices": `For Postgres work, read migrations, access policies, query shapes and data
volumes. Use a disposable database for writes, representative fixtures and
the same role and parameters as the application.

- Check types, nullability, uniqueness and referential actions against real
  invariants. Exercise concurrent writes and the missing or duplicate row case.
- Inspect EXPLAIN for the important reads. EXPLAIN ANALYZE executes the query.
  Use it only on safe fixtures. Compare estimated and actual rows, sort work,
  buffers and latency. Choose indexes for demonstrated filters, joins and
  ordering. Estimate write and storage costs as well.
- For Supabase, check grants and row-level policies as signed-out users and
  two distinct tenants. Cover both reads and writes. Avoid privileged roles
  when validating application permissions.
- Stage migrations to keep old and new clients compatible. Estimate lock time,
  bound backfills and describe recovery. Validate on a restored fixture before
  any authorized rollout. State which plans and checks were actually run.`,

  "workers-best-practices": `For Cloudflare Workers, inspect the actual compatibility date and flags,
generated types, Wrangler configuration and bindings for the target environment.
Check current platform documentation for changed APIs or resource limits.

1. Keep request-specific state inside the handler. Resolve bindings from the
   environment. Avoid leaking credentials in logs, errors or responses.
2. Bound fan-out, retries and payload sizes. Stream large bodies. Await work
   essential to the response. Use waitUntil only for bounded work that can
   finish after the response. Use a durable mechanism for required retries.
3. Identify the consistency model for each store. Exercise duplicate queue
   deliveries, failed conditional writes and overlapping requests. Check cache
   keys and privacy boundaries with separate users.
4. Run type checks and a workerd or Wrangler test with representative bindings.
   Identify differences from production. For an authorized release, verify
   the target, migration order, version and a smoke check. Preserve rollback.`,

  "property-based-testing": `Use when one rule should hold across many inputs or operation sequences.
State the domain and the rule in plain language before writing a generator.

- Pick an observable invariant. Examples include preserving a value through
  a codec, reaching the same state after a repeated request, or agreement
  between a small reference model and the public API.
- Use the project's property library, such as Hypothesis, fast-check or
  proptest. Generate valid data by construction. Weight boundary cases such
  as empty collections, equal keys and Unicode. Test invalid inputs separately.
- Reset external state per example. Keep randomness under the runner's seed
  and avoid assumptions that discard most samples. Check that the property
  detects a known broken example in an isolated fixture.
- Minimize a failing input or action sequence, replay it and record the seed,
  versions and smallest example. Add it as a stable regression case. Report
  sample counts and what the generator could not reach.`,

  "game-feel": `For a working game mechanic, identify the intended sensation and a repeatable
action such as a jump, landing or pickup. Save a baseline clip and record input,
simulation and first visible response times.

1. Confirm the mechanic is predictable before adding effects. Check the same
   input at different render rates. Keep authoritative movement and collision
   independent of camera and sprite effects.
2. Tune one cue at a time. Try a brief scale change around the contact point,
   a sound at confirmation or particles that follow movement. Give each cue
   a clear onset and recovery. Reserve the strongest feedback for rare events.
3. Keep HUD and input readable. Cap overlapping effects and offer a reduced
   motion path. Avoid rapid flashes. Check repeated events, pauses and resets
   for leftover offsets, audio or timers.
4. Compare the same action with effects on and off. Report the timing change,
   player readability and frame cost. Keep the smallest change that helps.`,

  "game-playtest": `For a browser game, start from a fresh page and a known save state. Record
the build, browser, input mode, display size and seed when available. Use
normal player controls for the main run.

- Try to discover the objective and first action without reading source.
  Check that starting, pausing and returning focus work with the intended
  keyboard, pointer or touch controls. Test releasing a held key while away.
- Complete a short loop. Record a state before and after a scoring event.
  Trigger an ordinary failure, restart twice and check the score, timers,
  entities and sound for duplicated or retained state.
- Check a small screen and a wide screen. Watch HUD overlap, input mapping
  after resize and frame pacing during the busiest scene. Inspect browser
  errors and missing assets.
- For each problem give a minimal input sequence, expected and observed
  behavior, frequency and a screenshot or clip if available. Distinguish a
  reproducible bug from a play preference. Mark unplayed paths clearly.`,

  dogfood: `Use for exploratory product QA in an authorized test environment. Select a
realistic user goal, an isolated account and a time budget. Protect existing
data. Avoid purchases, external notifications and irreversible actions.

1. Start with a fresh browser session. Follow the first-time path and note
   assumptions the product requires. Complete one useful task end to end.
2. Revisit as a returning user. Explore empty states, back navigation,
   cancellation, duplicate clicks, invalid input and recovery after refresh.
   Vary viewport and input method. Use a browser or installed agent-browser.
3. Reproduce each candidate defect independently. Capture exact steps, user
   role, route, expected and observed results, impact and sanitized evidence.
   Group duplicates and distinguish confusion from broken behavior.
4. Return prioritized findings and coverage gaps. Keep reports in the response
   unless publication is requested. Leave test resources in a known state.`,

  "remotion-best-practices": `For a Remotion composition, confirm the requested dimensions, frame rate,
duration, media rights and installed package versions. Sketch the timeline
in frames with a first and last visible frame for every scene.

- Derive motion from the current frame and composition settings. Account for
  sequence-local time. Clamp interpolation where needed. Keep randomness
  seeded and rendering independent of wall-clock time.
- Resolve media and fonts before capture. Reserve space for long text, check
  line breaks and title-safe margins, and keep captions clear of key action.
  Check audio starts, trims, level and transitions against the frame timeline.
- Render stills at the first frame, both sides of transitions, peak motion
  and the final frame. Inspect a short encoded sample for sync and timing.
  For a full render, verify the output dimensions, duration, codec and audio.
  Report which frames and outputs were checked and any unavailable assets.`,

  "grill-me": `Use only when asked to challenge a plan or interview the requester. Start
with their desired outcome. Check the thread, relevant issue and repository
for answers already available.

Choose the unresolved decision that changes the most downstream work. Ask
one focused question at a time. Explain its consequence, give a defensible
recommendation and invite correction. Use a concrete failure scenario or
counterexample to uncover hidden assumptions. Revisit dependent choices if
the answer changes the plan.

Track decisions, constraints and remaining risks. Stop when the plan is
actionable or the requester wants to move on. Summarize the agreed direction
and open items. Keep this discussion in the reply unless asked to act.`,

  handoff: `When asked to prepare a handoff, identify the next worker's objective and
read the current issue, run evidence and Git state where available. Write
a short continuation note in the reply.

- Give the goal, acceptance criteria and decisions that constrain the next step.
- Link the issue, repository, exact commit or uncommitted files, run and
  essential artifacts. Distinguish completed work from unverified changes.
- List commands actually run, their results, any blocker and the next useful
  action. Include the expected observation so another worker can check it.
- Remove secrets, private messages and local credentials. Shared memory is
  workspace-visible. Only save a reusable note when explicitly requested.
  Check existing notes first and scope it to the issue or repository. When
  available use memory.contribute or the authorized bitbay memory contribute
  command. Report a saved ID only after confirmation. A handoff alone does
  not authorize dispatch, merge or publication.`,

  "code-review": `For a requested review, establish the intended issue, base and exact candidate
commit. In Bitbay, use the linked run's base and head. Identify missing context
and report if the reviewed revision changes.

1. Read the diff, nearby code, repository guidance and tests. Map the issue's
   acceptance criteria to actual behavior. Follow changed data across callers,
   persistence and error paths. Check compatibility with existing users.
2. Separately check repository standards. Focus on regressions, task gaps,
   maintainability risks and absent coverage with a concrete consequence.
   Exercise a minimal example or test when possible.
3. Lead with findings ordered by impact. For each cite a file and line,
   triggering input, observed or predicted failure, consequence and a focused
   correction. Label inferences. If clear, state the scope and remaining risks.
4. Return findings through the requested review surface. Preserve the review
   format and required approvals. Reviewing alone never authorizes merging,
   publishing, editing the candidate or creating follow-up issues.`,
};

for (const skill of starterSkills) {
  if (!workflows[skill.id]) continue;
  guides[skill.path] = `---
name: ${skill.id}
description: ${skill.description}
---

# ${skill.name}

${workflows[skill.id]}

Bitbay guide · [Source project by ${skill.author}](${skill.source})
`;
}
