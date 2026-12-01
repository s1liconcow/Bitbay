export const roles = ["viewer", "operator", "admin", "owner"];

export const roleLabels = {
  viewer: "Viewer",
  operator: "Operator",
  admin: "Admin",
  owner: "Owner",
};

export function hasRole(user, minimum) {
  const threshold = roles.indexOf(minimum);
  return threshold !== -1 && roles.indexOf(user?.role) >= threshold;
}

export const commandRoles = new Map([
  ["issue.create", "operator"],
  ["issue.edit", "operator"],
  ["issue.move", "operator"],
  ["issue.done", "operator"],
  ["note.add", "operator"],
  ["artifact.add", "operator"],
  ["chief.chat", "operator"],
  ["chief.approve", "operator"],
  ["job.queue", "operator"],
  ["job.cancel", "operator"],
  ["workflow.save", "admin"],
  ["role.save", "admin"],
  ["project.create", "admin"],
  ["workspace.rename", "admin"],
]);
