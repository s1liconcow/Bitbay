import { workspaceSnapshot } from "./server.js";
import { boardModel, defaultView } from "../public/model.js";
import { createWorkspaceViews } from "../public/views.js";

export async function renderPage(request, env, template) {
  let snapshot;
  try {
    snapshot = await workspaceSnapshot(request, env);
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
    .replace("<!--foundry-board-->", () => shell())
    .replace(
      "<!--foundry-data-->",
      () =>
        '<script type="application/json" id="foundry-state">' +
        serialized +
        "</script>",
    );
}
