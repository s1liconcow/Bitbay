import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  themes,
  brandingSettings,
  brandIdentity,
  accentColors,
} from "../public/branding.js";
import { check } from "./domain.js";
import { readState, transact } from "./state.js";

export async function saveBranding(storage, changes, receipt) {
  const patch = {};
  if ("theme" in changes) {
    check(
      typeof changes.theme === "string" && Object.hasOwn(themes, changes.theme),
      "Choose an available theme.",
    );
    patch.theme = changes.theme;
  }
  if ("name" in changes) {
    check(
      typeof changes.name === "string" &&
        changes.name.trim().length <= 48 &&
        !/[\u0000-\u001f\u007f]/.test(changes.name),
      "Use up to 48 characters for the wordmark.",
    );
    patch.name = changes.name.trim();
  }
  if ("accent" in changes) {
    check(
      typeof changes.accent === "string" &&
        /^(?:#[0-9a-fA-F]{6})?$/.test(changes.accent),
      "Choose a six-digit hex color.",
    );
    patch.accent = changes.accent.toLowerCase();
  }
  if ("logo" in changes) {
    patch.logo = "";
    if (changes.logo !== "") {
      check(
        typeof changes.logo === "string" &&
          changes.logo.length <= 135000 &&
          /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(changes.logo),
        "Choose a PNG logo up to 96 KB.",
      );
      const bytes = Buffer.from(
        changes.logo.slice("data:image/png;base64,".length),
        "base64",
      );
      check(
        bytes.length >= 33 &&
          bytes.length <= 96 * 1024 &&
          bytes
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
          bytes.toString("ascii", 12, 16) === "IHDR" &&
          [bytes.readUInt32BE(16), bytes.readUInt32BE(20)].every(
            (d) => d > 0 && d <= 192,
          ),
        "Use a PNG logo no larger than 192 × 192 pixels.",
      );
      patch.logo = createHash("sha256").update(bytes).digest("hex");
      await storage.put("branding/logos/" + patch.logo, bytes, {
        ifNoneMatch: "*",
        contentType: "image/png",
      });
    }
  }
  return transact(storage, receipt, (s) => {
    s.branding = { ...brandingSettings(s.branding), ...patch };
    return {};
  });
}

export async function workspaceLogo(storage, id) {
  check(/^[a-f0-9]{64}$/.test(id), "Logo not found.", 404);
  const { state } = await readState(storage);
  check(state.branding?.logo === id, "Logo not found.", 404);
  const object = await storage.get("branding/logos/" + id);
  check(object, "Logo not found.", 404);
  return new Response(object.body, {
    headers: {
      "Content-Type": "image/png",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}

const entities = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escapeHtml = (value) => value.replace(/[&<>"']/g, (c) => entities[c]);

export function brandHtml(html, settings, workspaceId) {
  const brand = brandIdentity(settings, workspaceId);
  const vars = Object.entries(accentColors(brand))
    .map(([k, v]) => k + ":" + v)
    .join(";");
  const replacements = {
    'data-theme="atelier"':
      'data-theme="' +
      brand.theme +
      '"' +
      (brand.accent === themes[brand.theme].accent
        ? ""
        : " data-custom-accent") +
      ' style="' +
      vars +
      '"',
    "/atelier-mark.png": escapeHtml(brand.mark),
    "#f8f6ef": brand.paper,
    Bitbay: escapeHtml(brand.name),
  };
  return html.replace(
    /data-theme="atelier"|\/atelier-mark\.png|#f8f6ef|Bitbay/g,
    (v) => replacements[v],
  );
}
