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
