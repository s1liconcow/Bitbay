export const themes = {
  atelier: {
    name: "Atelier",
    description: "Instrument Serif · Paper & vermilion",
    mark: "/atelier-mark.png",
    accent: "#ac4027",
    paper: "#f8f6ef",
  },
  relaydeck: {
    name: "Graphite",
    description: "Inter · Graphite & mint",
    mark: "/graphite-mark.svg",
    accent: "#a0efcf",
    paper: "#0c0f14",
  },
  bitbay: {
    name: "Bitbay Terminal",
    description: "Barlow Semi Condensed · Amber & teal",
    mark: "/bitbay-mark.png",
    accent: "#ffb665",
    paper: "#0a1012",
  },
};

// Both the Chief and the workspace renderer use this vocabulary. Only fixed
// font stacks and local assets can reach the document.
const fonts = {
  sans: "Inter, system-ui, sans-serif",
  mono: "'IBM Plex Mono', ui-monospace, monospace",
  serif: "Georgia, serif",
  condensed: "'Barlow Semi Condensed', 'Arial Narrow', sans-serif",
  editorial: "'Instrument Serif', Georgia, serif",
  system: "system-ui, sans-serif",
};
export const themeOptions = {
  font: ["sans", "mono", "serif", "system"],
  heading: Object.keys(fonts),
  corners: ["soft", "square", "round"],
  density: ["comfortable", "compact", "roomy"],
  pattern: ["plain", "dots", "grid", "gradient"],
  depth: ["flat", "raised"],
};
export const requiredColors = ["background", "surface", "text", "accent"];
export const optionalColors = [
  "sidebar", "muted", "border", "success", "info", "warning", "danger", "highlight",
];

export function availableTheme(settings, id) {
  return typeof id === "string" &&
    (Object.hasOwn(themes, id) || !!settings?.customThemes?.some(t => t.id === id));
}

export function brandingSettings(stored = {}) {
  const customThemes = stored.customThemes || [];
  const available = availableTheme(stored, stored.theme);
  return {
    theme: available ? stored.theme : "bitbay",
    name: stored.name || "",
    accent: stored.accent || "",
    logo: stored.logo || "",
    ...(customThemes.length ? { customThemes } : {}),
  };
}

export function brandIdentity(settings, workspaceId) {
  const { theme, name, accent, logo, customThemes } = brandingSettings(settings);
  const custom = customThemes?.find(t => t.id === theme);
  const preset = themes[theme] || themes.bitbay;
  const scope =
    workspaceId && !workspaceId.startsWith("demo-")
      ? "?workspace=" + encodeURIComponent(workspaceId)
      : "";
  return {
    theme,
    name: name || "Bitbay",
    paper: custom?.design.background || preset.paper,
    accent: accent || custom?.design.accent || preset.accent,
    mark: logo ? "/api/branding/logo/" + logo + scope : preset.mark,
    // Invitations only receive the active design, never the workspace library.
    ...(custom ? { design: custom.design, revision: custom.revision } : {}),
  };
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const rgb = (hex) =>
  hex
    .slice(1)
    .match(/../g)
    .map((v) => parseInt(v, 16));
const hex = (rgb) =>
  "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

export function accentColors(brand) {
  const color = rgb(brand.accent),
    light = brand.theme === "atelier";
  const lum = luminance(color),
    surface = luminance(rgb(light ? "#eeeae1" : "#242a30"));
  let ink = color;
  for (
    let step = 1;
    contrast(luminance(ink), surface) < 4.5 && step <= 20;
    step++
  ) {
    ink = color.map((c) => c + (((light ? 0 : 255) - c) * step) / 20);
  }
  return {
    "--accent": brand.accent,
    "--accent-ink": hex(ink),
    "--on-accent": contrast(lum, 0) > contrast(lum, 1) ? "#000000" : "#ffffff",
  };
}

const mix = (from, to, amount) => {
  const target = rgb(to);
  return hex(rgb(from).map((c, i) => c + (target[i] - c) * amount));
};
const tone = color => luminance(rgb(color));
export function readableDesign({ background, surface, sidebar, text }) {
  const ink = tone(text);
  return [background, surface, sidebar || background].every(color =>
    contrast(tone(color), ink) >= 4.5 && (tone(color) > ink) === (tone(background) > ink));
}

function designVars(brand) {
  const d = brand.design;
  const light = tone(d.background) > tone(d.text);
  const side = d.sidebar || mix(d.background, d.surface, 0.6);
  const layer = mix(d.surface, d.text, 0.045);
  const backgrounds = [d.background, side, d.surface, layer].map(tone);
  // Use the requested accent for solid fills. Adjust text independently
  // against the least favorable surface, including low-contrast pastel accents.
  const readable = (color) => {
    for (let i = 0; i <= 20; i++) {
      const candidate = mix(color, light ? "#000000" : "#ffffff", i / 20);
      const ink = tone(candidate);
      if (backgrounds.every(bg => contrast(ink, bg) >= 4.5)) return candidate;
    }
    return d.text;
  };
  const muted = readable(d.muted || mix(d.text, d.surface, 0.31));
  const patterns = {
    plain: "none",
    dots: "radial-gradient(var(--pattern-ink) 0.9px, transparent 1px)",
    grid: "linear-gradient(var(--pattern-ink) 1px, transparent 1px), linear-gradient(90deg, var(--pattern-ink) 1px, transparent 1px)",
    gradient: "radial-gradient(ellipse at 90% 0, var(--pattern-ink), transparent 72%)",
  };
  return {
    "--scheme": light ? "light" : "dark",
    "--terrain-filter": light ? "invert(1) hue-rotate(180deg)" : "none",
    "--bg": d.background, "--surface": d.surface, "--side": side,
    "--surface2": layer, "--soft": mix(d.background, d.text, 0.09),
    "--line": d.border || mix(d.surface, d.text, 0.2),
    "--text": d.text, "--muted": muted, "--subtle": muted,
    "--mint": readable(d.success || "#298863"),
    "--blue": readable(d.info || "#487ac6"),
    "--amber": readable(d.warning || "#b97512"),
    "--violet": readable(d.highlight || "#925cc5"),
    "--rose-ink": readable(d.danger || "#c74358"),
    "--accent-ink": readable(brand.accent),
    "--body-font": fonts[d.font],
    "--heading-font": fonts[d.heading],
    "--heading-weight": d.heading === "editorial" ? "400" : "600",
    "--corner": { square: "0px", soft: "7px", round: "16px" }[d.corners],
    "--space": { compact: "6px", comfortable: "10px", roomy: "15px" }[d.density],
    "--pattern": patterns[d.pattern],
    "--pattern-size": d.pattern === "gradient" ? "100% 100%" : "20px 20px",
    "--elevation": d.depth === "raised" ? "0 4px 16px #0002" : "none",
  };
}

export function brandVariables(brand) {
  return {
    ...accentColors(brand),
    ...(brand.design ? designVars(brand) : {}),
  };
}

export function brandStyle(brand) {
  return Object.entries(brandVariables(brand))
    .map(([key, value]) => key + ":" + value)
    .join(";");
}

export function applyDocumentBrand(brand) {
  const root = document.documentElement;
  root.dataset.theme = brand.theme;
  root.dataset.brandName = brand.name;
  root.toggleAttribute("data-custom-accent", brand.accent !== themes[brand.theme]?.accent);
  // Replace the same inline style as the initial server render so switching
  // back to a built-in theme clears every variable of the previous design.
  root.style.cssText = brandStyle(brand);
  document.querySelector('link[rel="icon"]').setAttribute("href", brand.mark);
  document.querySelector('meta[name="theme-color"]').content = brand.paper;
}
