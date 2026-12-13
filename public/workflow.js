import { templateRoster, workflowAgents } from "./templates.js";
import { reviewers } from "./team.js";

// The default lanes, labels and display semantics follow BitBay's issue board.
export const boardLabels = [
  "Feature",
  "Design",
  "Infrastructure",
  "Bug",
  "Research",
  "Improvement",
];
export const boardColors = ["slate", "violet", "blue", "amber", "mint", "rose"];
const requiredReviewTemplates = reviewers.map(role => workflowAgents.find(a => a.id === role).templateId);
export const defaultLanes = [
  {
    id: "intake",
    name: "Intake",
    color: "slate",
    staff: "Chief of Staff",
    stage: "Backlog",
  },
  {
    id: "design",
    name: "Design",
    color: "violet",
    staff: "Design reviewer",
    templates: ["design", "prototyper"],
    stage: "In progress",
  },
  {
    id: "build",
    name: "Build",
    color: "mint",
    staff: "Software engineer",
    templates: ["engineer"],
    stage: "In progress",
  },
  {
    id: "review",
    name: "Review",
    color: "amber",
    staff: "",
    templates: requiredReviewTemplates,
    stage: "In review",
  },
];
export function laneFor(issue, lanes = defaultLanes) {
  const explicit = lanes.find((l) => l.id === issue.lane);
  if (explicit && (explicit.stage === issue.stage || issue.stage === "Done"))
    return explicit;
  const legacy = {
    Backlog: "intake",
    "In progress": "build",
    "In review": "review",
    Done: "review",
  }[issue.stage];
  return (
    lanes.find((l) => l.id === legacy) ||
    lanes.find((l) => l.stage === issue.stage) ||
    lanes[0]
  );
}

// Board status is deliberately coarser than the work done in a lane. Older
// boards stored only status, templates and a stable lane ID.
export function laneTask(lane, roster = []) {
  if (lane.stage === "Backlog") return "intake";
  if (lane.stage === "In review") return "review";
  if (["design", "build"].includes(lane.task)) return lane.task;
  if (lane.id === "design" || lane.id === "build") return lane.id;
  return lane.templates?.length && lane.templates.every(id => roster.find(t => t.id === id)?.kind === "implementation")
    ? "build" : "design";
}

// Show the same assignments in the editor, the issue and the dispatcher.
// An older board may have an empty Review column. Keep mandatory reviewers
// in the last review step unless assigned to another review step explicitly.
export function boardLanes(state) {
  const lanes = state.lanes || defaultLanes;
  const roster = templateRoster(state);
  const reviews = lanes.filter(l => l.stage === "In review");
  const missing = requiredReviewTemplates.filter(id =>
    !reviews.some(l => l.templates?.includes(id)));
  return lanes.map(l => ({
    ...l,
    task: laneTask(l, roster),
    ...(l === reviews.at(-1) && missing.length
      ? { templates: [...(l.templates || []), ...missing] } : {}),
  }));
}
export function deliveryLanes(state) {
  return boardLanes(state).filter(l => l.stage !== "Backlog");
}
