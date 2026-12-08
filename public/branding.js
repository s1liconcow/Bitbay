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

export function brandingSettings(stored = {}) {
  return {
    theme: Object.hasOwn(themes, stored.theme) ? stored.theme : "atelier",
    name: stored.name || "",
    accent: stored.accent || "",
    logo: stored.logo || "",
  };
}

export function brandIdentity(settings, workspaceId) {
  const { theme, name, accent, logo } = brandingSettings(settings);
  const preset = themes[theme];
  const scope =
    workspaceId && !workspaceId.startsWith("demo-")
      ? "?workspace=" + encodeURIComponent(workspaceId)
      : "";
  return {
    theme,
    name: name || "Bitbay",
    paper: preset.paper,
    accent: accent || preset.accent,
    mark: logo ? "/api/branding/logo/" + logo + scope : preset.mark,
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

export function applyDocumentBrand(brand) {
  const root = document.documentElement;
  root.dataset.theme = brand.theme;
  root.dataset.brandName = brand.name;
  root.toggleAttribute(
    "data-custom-accent",
    brand.accent !== themes[brand.theme].accent,
  );
  for (const [key, value] of Object.entries(accentColors(brand)))
    root.style.setProperty(key, value);
  document.querySelector('link[rel="icon"]').setAttribute("href", brand.mark);
  document.querySelector('meta[name="theme-color"]').content = brand.paper;
}
