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
