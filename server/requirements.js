import { check } from "./domain.js";
import { validPath } from "./git.js";

export function declaredFiles(value) {
  check(
    Array.isArray(value) && value.length <= 24 && value.every(validPath),
    "Choose up to 24 repository-relative deliverable paths.",
  );
  return [...new Set(value)];
}
// Compatibility with tickets written before the chief recorded structured file paths.
// Unqualified references to files in the discussion are context, not deliverables.
const fileDirective =
  /\b(create|add|write|produce|deliver|update|modify|delete|remove)\s+(?:(?:a|an|the|new|existing|static|standalone|root|single|self-contained|file|named|called)\s+)*[`"']?(\.?[\w-]+(?:[./][\w.-]+)*\.[a-z][a-z0-9]{0,12})(?=$|[\s`"',:;)!?]|\.(?:\s|$))/gi;
function applyDirectives(paths, text) {
  for (const m of String(text || "").matchAll(fileDirective)) {
    const lead = text.slice(Math.max(0, m.index - 32), m.index);
    if (
      /(?:\b(?:not|never|avoid|without)|don't)\s*$/i.test(lead) ||
      !validPath(m[2])
    )
      continue;
    if (/^(?:remove|delete)$/i.test(m[1])) paths.delete(m[2]);
    else paths.add(m[2]);
  }
}
export function requiredFiles(issue, steers = []) {
  const paths = new Set(issue.requiredFiles || []);
  if (!issue.requiredFiles)
    for (const text of [issue.title, issue.description])
      applyDirectives(paths, text || "");
  for (const note of [...(issue.flow?.revisions || []), ...steers])
    applyDirectives(paths, note.text || "");
  return [...paths];
}
export function missingFiles(required, tree, artifacts = []) {
  const uploaded = new Set(
    artifacts.flatMap((a) => [".bitbay/artifacts/" + a.name, ".relaydeck/artifacts/" + a.name]),
  );
  return required.filter(
    (path) => !Object.hasOwn(tree, path) && !uploaded.has(path),
  );
}
