// A shared board or issue link should resume at its original location after sign-in.
function resumeWorkspaceLink() {
  const destination = new URLSearchParams(location.hash.slice(1));
  if (["project", "view", "issue", "step"].some((key) => destination.has(key)))
    location.replace("/login" + location.hash);
}

resumeWorkspaceLink();
window.addEventListener("hashchange", resumeWorkspaceLink);
