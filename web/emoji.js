// Only ship the native glyph, search terms and category. Emoji Mart also
// contains image metadata, alternate skin data and coordinates for sprites.
export function emojiCatalog(data) {
  return {
    groups: data.categories.map(({ id, emojis }) => [
      id,
      emojis.map((key) => {
        const { skins, name, keywords } = data.emojis[key];
        return [key, skins[0].native, [name, ...keywords].join(" ").toLowerCase()];
      }),
    ]),
    aliases: { ...data.aliases, thinking: "thinking_face", party_popper: "tada" },
  };
}

const favorites = [
  "thumbsup",
  "heart",
  "tada",
  "eyes",
  "white_check_mark",
  "rocket",
  "fire",
  "smile",
  "wave",
  "raised_hands",
  "clap",
  "joy",
  "pray",
  "sparkles",
  "thinking_face",
  "100",
];

export function emojiIndex({ groups, aliases }) {
  const icons = Object.create(null);
  const sections = { recent: favorites };
  const keywords = new Map();
  for (const [category, rows] of groups) {
    sections[category] = rows.map(([id, glyph, terms]) => {
      icons[id] = glyph;
      keywords.set(id, terms);
      return id;
    });
  }
  for (const [alias, id] of Object.entries(aliases)) icons[alias] = icons[id];
  // An explicit Bitbay approval must never be inferred from a regular check mark.
  icons.lgtm = "✅";
  sections.bitbay = ["lgtm"];
  const names = Object.keys(icons);
  function search(query, recent = []) {
    const q = query.trim().toLowerCase().replace(/^:|:$/g, "");
    if (!q)
      return [
        ...new Set([...recent.filter((k) => icons[k] && k !== "lgtm"), ...favorites]),
      ].slice(0, 16);
    const exact = [],
      prefix = [],
      partial = [],
      related = [];
    for (const key of names) {
      if (key === "lgtm" && !q.startsWith("lg")) continue;
      if (key === q) exact.push(key);
      else if (key.startsWith(q)) prefix.push(key);
      else if (key.includes(q)) partial.push(key);
      else if (keywords.get(key)?.includes(q)) related.push(key);
    }
    const seen = new Set();
    return [...exact, ...prefix, ...partial, ...related].filter((key) => {
      const id = Object.hasOwn(aliases, key) ? aliases[key] : key;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }
  return { icons, sections, search };
}

export const emojiText = (key) => (key === "lgtm" ? ":lgtm:" : catalog.icons[key]);
export const catalog =
  typeof BITBAY_EMOJI_DATA === "undefined" ? null : emojiIndex(BITBAY_EMOJI_DATA);
