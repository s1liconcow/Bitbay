import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  themes,
  brandingSettings,
  brandIdentity,
  availableTheme,
  brandStyle,
  themeOptions,
  requiredColors,
  optionalColors,
  readableDesign,
} from "../public/branding.js";
import { byId, check, choice, field } from "./domain.js";
import { readState, transact } from "./state.js";

const colors = [...requiredColors, ...optionalColors];
function themeDesign(input, previous) {
  check(input && typeof input === "object" && !Array.isArray(input), "Supply a theme design.");
  const design = { ...previous };
  for (const [key, value] of Object.entries(input)) {
    if (colors.includes(key)) {
      check(typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value),
        "Use a six-digit hex color for " + key + ".");
      design[key] = value.toLowerCase();
    } else {
      check(Object.hasOwn(themeOptions, key), "Unsupported theme setting.");
      design[key] = choice(value, themeOptions[key], key);
    }
  }
  for (const [key, values] of Object.entries(themeOptions)) design[key] ??= values[0];
  check(requiredColors.every(k => design[k]), "Choose background, surface, text and accent colors.");
  check(readableDesign(design),
    "Use a text color with at least 4.5:1 contrast on the background, surface and sidebar. Keep all three light or all three dark.");
  return design;
}

// Theme IDs and revisions belong to this workspace. The selection and the
// design it references are committed together, including on a storage retry.
export function changeTheme(storage, changes, receipt) {
  const creating = changes.type === "theme.save" && changes.id === undefined;
  const id = creating ? "custom-" + crypto.randomUUID() : changes.id;
  return transact(storage, receipt, s => {
    const settings = brandingSettings(s.branding);
    const list = settings.customThemes || [];
    const prior = creating ? null : byId(list, id, "Custom theme");
    if (prior) check(prior.revision === changes.revision,
      "This theme changed. Check the latest design before editing.", 409);
    if (changes.type === "theme.delete") {
      check(settings.theme !== id, "Switch to another theme before deleting the active theme.", 409);
      settings.customThemes = list.filter(t => t.id !== id);
      s.branding = brandingSettings(settings);
      return { id, name: prior.name };
    }
    check(!creating || list.length < 24, "This workspace already has 24 custom themes.", 409);
    check(changes.apply === undefined || typeof changes.apply === "boolean", "Choose whether to apply the theme.");
    const name = field(changes.name ?? prior?.name, "a theme name", 48);
    check(!/[\x00-\x1f\x7f<>]/.test(name), "Use plain text for the theme name.");
    check(![...Object.values(themes), ...list].some(t =>
      t.id !== id && t.name.toLowerCase() === name.toLowerCase()),
      "This theme name is already in use. Choose another name or edit the existing theme.", 409);
    const design = themeDesign(changes.design ?? {}, prior?.design);
    const revision = (prior?.revision || 0) + 1;
    const next = { id, name, revision, design };
    settings.customThemes = creating ? [...list, next] : list.map(t => t.id === id ? next : t);
    if (changes.apply) settings.theme = id;
    s.branding = settings;
    return { id, name, revision, active: settings.theme === id };
  });
}

export async function saveBranding(storage, changes, receipt) {
  const patch = {};
  if ("theme" in changes) patch.theme = changes.theme;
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
    const settings = brandingSettings(s.branding);
    if ("theme" in patch)
      check(availableTheme(settings, patch.theme), "Choose an available theme.");
    s.branding = { ...settings, ...patch };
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
  const vars = escapeHtml(brandStyle(brand));
  const replacements = {
    'data-theme="bitbay"':
      'data-theme="' +
      brand.theme +
      '"' +
      (brand.accent === themes[brand.theme]?.accent
        ? ""
        : " data-custom-accent") +
      ' style="' +
      vars +
      '"',
    "/bitbay-mark.png": escapeHtml(brand.mark),
    "#0a1012": brand.paper,
    Bitbay: escapeHtml(brand.name),
  };
  return html.replace(
    /data-theme="bitbay"|\/bitbay-mark\.png|#0a1012|Bitbay/g,
    (v) => replacements[v],
  );
}
