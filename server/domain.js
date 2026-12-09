export class Problem extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
export function check(condition, message, status = 400) {
  if (!condition) throw new Problem(message, status);
}
export function field(value, name, max = 160) {
  check(
    typeof value === "string" &&
      value.trim().length > 0 &&
      value.trim().length <= max,
    "Enter " + name + " (up to " + max + " characters).",
  );
  return value.trim();
}
export const harnesses = ["Codex CLI", "Claude Code", "Ollama", "Antigravity"];
export const stages = ["Backlog", "In progress", "In review", "Done"];
export const priorities = ["Urgent", "High", "Medium", "Low"];
export function choice(value, options, label) {
  check(options.includes(value), "Choose a valid " + label + ".");
  return value;
}
export function byId(items, id, label) {
  const value = items.find((item) => item.id === id);
  check(value, label + " was not found.", 404);
  return value;
}
