import { workspaceSnapshot } from "./server.js";
import { harnessLabels, localHarnesses } from "../public/capabilities.js";
import { harnessLogo } from "../public/icons.js";
import { boardModel, defaultView } from "../public/model.js";
import { createWorkspaceViews } from "../public/views.js";

export function renderLandingPage(template) {
  return template
    .replace("<!--bitbay-engineer-->", () => harnessLogo("codex", 23))
    .replace("<!--bitbay-designer-->", () => harnessLogo("agy", 23))
    .replace("<!--bitbay-harnesses-->", () =>
      localHarnesses.map((id) => {
        const name = id === "agy" ? "Antigravity" : harnessLabels[id];
        return `<li>${harnessLogo(id, 26)}${name}</li>`;
      }).join(""),
    );
}

export async function renderPage(template, workspace) {
  let snapshot;
  try {
    snapshot = await workspaceSnapshot(workspace);
  } catch {
    snapshot = { state: null, user: null };
  }
  const view = defaultView(snapshot.state, snapshot.user);
  const { shell } = createWorkspaceViews(boardModel(view));
  const serialized = JSON.stringify(snapshot).replace(
    /[<>&\u2028\u2029]/g,
    (character) =>
      "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"),
  );
  return template
    .replace("<body>", () => snapshot.user?.verified ? `<body data-access="${snapshot.user.role}">` : "<body>")
    .replace("<!--bitbay-board-->", () => shell())
    .replace(
      "<!--bitbay-data-->",
      () =>
        '<script type="application/json" id="bitbay-state">' +
        serialized +
        "</script>",
    );
}
