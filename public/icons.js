const paths = {
  board:
    '<rect x="3.5" y="4" width="17" height="16" rx="2.5"/><path d="M9 4v16m5.5-16v16"/>',
  issues:
    '<rect x="4" y="5" width="13.5" height="15.5" rx="2.4"/><path d="M8 2.8h10.5a2.4 2.4 0 0 1 2.4 2.4v11M8 10h5.8M8 14h4"/>',
  bot: '<rect x="3.6" y="7.5" width="16.8" height="12" rx="3"/><path d="M12 4v3.5M8.3 12.2v1.3m7.4-1.3v1.3M.9 11.5v4m22.2-4v4"/><circle cx="12" cy="3.7" r="1.2"/>',
  activity: '<path d="M2 12h4.6l3.1-7.4 4.2 14.8 3.2-7.4H22"/>',
  chevron: '<path d="m8 10 4 4 4-4"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
  chevronUp: '<path d="m7 14.5 5-5 5 5"/>',
  chevronDown: '<path d="m7 9.5 5 5 5-5"/>',
  switcher: '<path d="m8 9 4-4 4 4m-8 6 4 4 4-4"/>',
  plus: '<path d="M12 5v14m-7-7h14"/>',
  minus: '<path d="M5 12h14"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  search: '<circle cx="10.6" cy="10.6" r="6.8"/><path d="m16 16 4.5 4.5"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M3.8 6h.1M3.8 12h.1M3.8 18h.1"/>',
  filter: '<path d="M3 6h18M6 12h12m-9 6h6"/>',
  sliders:
    '<path d="M4 6h7m4 0h5M4 12h2m4 0h10M4 18h10m4 0h2"/><circle cx="13" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="16" cy="18" r="2"/>',
  workflow:
    '<rect x="3" y="3" width="5.5" height="5.5" rx="1.4"/><rect x="15.5" y="15.5" width="5.5" height="5.5" rx="1.4"/><path d="M5.8 8.6v6.9a2.7 2.7 0 0 0 2.7 2.7h7M8.5 5.8h7a2.7 2.7 0 0 1 2.7 2.7v7"/>',
  users:
    '<circle cx="9" cy="8" r="3.1"/><path d="M2.8 19v-1.5a5.8 5.8 0 0 1 11.6 0V19M16 5a3 3 0 0 1 0 6m0 2.5a5.3 5.3 0 0 1 5.2 5.1"/>',
  user: '<circle cx="12" cy="7.5" r="3.3"/><path d="M5 20v-1.5a7 7 0 0 1 14 0V20"/>',
  userPlus:
    '<circle cx="9" cy="7.5" r="3.2"/><path d="M2.5 20v-1a6.5 6.5 0 0 1 12.7-2M17.8 10v7.5M14 13.8h7.5"/>',
  sparkle:
    '<path d="m10.2 3 1.9 5.8 5.8 1.9-5.8 1.9-1.9 5.8-1.9-5.8-5.8-1.9 5.8-1.9Z"/><path d="m18.5 14 .9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9Z"/>',
  settings:
    '<path d="m9.8 3-.7 2.3-1.7 1-2.2-.6-2.1 3.6L4.7 11v2l-1.6 1.7 2.1 3.6 2.2-.6 1.7 1 .7 2.3h4.4l.7-2.3 1.7-1 2.2.6 2.1-3.6-1.6-1.7v-2l1.6-1.7-2.1-3.6-2.2.6-1.7-1-.7-2.3z"/><circle cx="12" cy="12" r="3.1"/>',
  folder:
    '<path d="M3 7V5a2 2 0 0 1 2-2h5l2.1 3H19a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  layers:
    '<path d="m12 3 9 5.2-9 5.3-9-5.3ZM3.5 12l8.5 5 8.5-5M3.5 16.2l8.5 5 8.5-5"/>',
  grid: '<rect x="3.5" y="3.5" width="6.8" height="6.8" rx="1.5"/><rect x="13.7" y="3.5" width="6.8" height="6.8" rx="1.5"/><rect x="3.5" y="13.7" width="6.8" height="6.8" rx="1.5"/><rect x="13.7" y="13.7" width="6.8" height="6.8" rx="1.5"/>',
  ellipsis:
    '<g fill="currentColor" stroke="none"><circle cx="4.5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19.5" cy="12" r="1.7"/></g>',
  message:
    '<path d="M19.8 14.8a2.6 2.6 0 0 1-2.6 2.6h-6l-4.8 3v-3H6a2.6 2.6 0 0 1-2.6-2.6V6.3A2.6 2.6 0 0 1 6 3.7h11.2a2.6 2.6 0 0 1 2.6 2.6z"/>',
  clip: '<path d="m8.3 13.5 7.2-7.2a2.5 2.5 0 0 1 3.5 3.5l-8.7 8.6a4.2 4.2 0 0 1-6-6l9-9a2.3 2.3 0 0 1 1.4-.7"/>',
  doc: '<path d="M6 2.8h8l4.5 4.8v12a1.8 1.8 0 0 1-1.8 1.8H6a1.8 1.8 0 0 1-1.8-1.8V4.6A1.8 1.8 0 0 1 6 2.8z"/><path d="M13.5 3v5.2h4.8M8 12h6.5M8 15.5h5"/>',
  code: '<path d="m7 7-5 5 5 5m10-10 5 5-5 5M14.5 3l-5 18"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>',
  circleCheck:
    '<circle cx="12" cy="12" r="9"/><path d="m7.6 12.2 3 3.2 5.9-7"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  send: '<path d="m4 4 17 8-17 8 3-7 7-1-7-1z"/>',
  link: '<path d="m9.5 14.5 5-5m-4.2-2.1 2-2a4.5 4.5 0 0 1 6.3 6.3l-2 2m-3 3-2 2a4.5 4.5 0 0 1-6.3-6.3l2-2"/>',
  pencil:
    '<path d="m4 20 1.2-5.5L15.8 3.9a2.1 2.1 0 0 1 3 0l1.3 1.3a2.1 2.1 0 0 1 0 3L9.4 18.8zM14 6l4 4"/>',
  play: '<path d="M7 4.7v14.6L19 12z"/>',
  hash: '<path d="m10 3-3 18m10-18-3 18M4 8h16M3 15h16"/>',
  inbox:
    '<path d="M3 13.5 6.4 5h11.2l3.4 8.5V19H3zM3 13.5h5l1.8 2.8h4.4l1.8-2.8h5"/>',
  image:
    '<rect x="3" y="3" width="18" height="18" rx="2.4"/><circle cx="8.6" cy="8.6" r="1.5"/><path d="m5.5 18 5-5 2.3 2.3 3.8-4.1 3.7 4.1"/>',
  terminal:
    '<rect x="2.7" y="4" width="18.6" height="16" rx="2.4"/><path d="m6.5 8.5 3.5 3.5-3.5 3.5m6.1 0h4.7"/>',
  copy: '<rect x="8" y="8" width="12.2" height="13.5" rx="2"/><path d="M16 8V4.7a2 2 0 0 0-2-2H5.5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2H8"/>',
  download:
    '<path d="M12 3v11m-5-5 5 5 5-5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3m3 0-.9 15H6.9L6 6m4 4v7m4-7v7"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.2 9a3 3 0 0 1 5.8.8c0 2.2-3 2.2-3 4M12 17h.01"/>',
  expand: '<path d="M14 3h7v7m0-7-8 8M10 21H3v-7m0 7 8-8"/>',
  tag: '<path d="M3 3h8l10 10-8 8L3 11z"/><circle cx="7.5" cy="7.5" r="1.2"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  flag: '<path d="M5 21V3m0 1c5-3 9 3 14 0v10c-5 3-9-3-14 0"/>',
};
export const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export function icon(name, size = 18, cls = "") {
  return (
    '<svg class="ico ' +
    cls +
    '" width="' +
    size +
    '" height="' +
    size +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    (paths[name] || "") +
    "</svg>"
  );
}
export const logo =
  '<svg width="32" height="34" viewBox="0 0 36 38" aria-hidden="true"><path fill="#7356df" d="m18.5 1.5 15 8.6v7.2l-15-8.6-8.4 4.8v7.9l-6.6-3.8V10z"/><path fill="#9578fa" d="m18.5 11.4 15 8.7-6.7 3.8-8.3-4.8-6.2 3.6-6.5-3.8z"/><path fill="#6145d3" d="m3.5 21 15 8.6 8.3-4.8 6.7 3.8-15 8.7-15-8.7z"/></svg>';
export function providerLogo(provider, size = 18) {
  let content = "";
  if (provider === "Claude")
    content =
      '<g stroke="#c57248" stroke-linecap="round">' +
      [0, 27, 55, 86, 115, 147, 176, 210, 237, 266, 295, 329]
        .map(
          (r, i) =>
            '<path transform="rotate(' +
            r +
            ' 12 12)" stroke-width="' +
            (i % 3 === 0 ? "2.4" : "1.9") +
            '" d="M12 11.8 11 ' +
            ((i % 3) + 2) +
            '"/>',
        )
        .join("") +
      "</g>";
  else if (provider === "Codex")
    content =
      '<g transform="translate(12 12)" fill="none" stroke="#283739" stroke-width="1.4" stroke-linejoin="round">' +
      Array.from(
        { length: 6 },
        (_, i) =>
          '<path transform="rotate(' +
          i * 60 +
          ')" d="m0-4.4 4.2-2.5c3.8.1 5.9 4.5 4.1 7.5L4.1 3.1V-1.6L0-4z"/>',
      ).join("") +
      "</g>";
  else if (provider === "Antigravity")
    content =
      '<path d="M3 19c3-1 4.8-13.5 8.8-13.5 2.1 0 3.1 1.8 4 4.5l-2.5 2.7c-.6-1.8-1-3.3-1.5-3.3-1.9 0-3.8 10.4-8.8 9.6" fill="#5985dd"/><path d="M12 5.5c4.4-1.1 5 11.4 9 12.8-4.8 2.1-7.4-6.3-8.8-9.6L11 6.4z" fill="#b56fe2"/><path d="m16.4 12.6 1.7 3.2c.8 1.4 1.9 2.1 2.9 2.5-2.7 1.2-4.4-.1-6-2.4z" fill="#ee906e"/>';
  else
    content =
      '<path d="m10.3 1.5 2.4 7.1 7.1 2.5-7.1 2.4-2.4 7.2-2.5-7.2L.7 11l7.1-2.4z" fill="#8660dc"/><path d="m19.1 14 .95 2.9 2.9 1-2.9 1-.95 2.9-1-2.9-2.9-1 2.9-1z" fill="#a883ed"/>';
  return (
    '<svg class="provider-icon" width="' +
    size +
    '" height="' +
    size +
    '" viewBox="0 0 24 24" aria-hidden="true">' +
    content +
    "</svg>"
  );
}
const faces = {
  rose: ["#e8b9a5", "#edbe96", "#302b31", "#91607f"],
  teal: ["#afcfc7", "#d9a47d", "#282e39", "#49746c"],
  gold: ["#ead198", "#ca936b", "#6a443c", "#8a6b96"],
  lavender: ["#c6b9e6", "#dcac86", "#504038", "#70618e"],
};
export function avatar(member, size = 26) {
  const color = member?.avatar || "lavender",
    c = faces[color] || faces.lavender;
  const hair =
    color === "rose"
      ? '<path d="M6.5 21c-2.4-9 1.4-15.5 8.2-15.2 8 0 10 5.7 8.1 15.8l-4.2-1.3.1-7.4c-2.5.1-5.7-1-7.7-3.3-.8 2.9-2.1 4.3-3.3 5.3z"/>'
      : color === "teal"
        ? '<path d="M7.8 14.8c-2.4-7.8 2.5-10.1 6.8-9.7 4.5-1.5 9.4 1.3 8.1 8.6l-3.8-3.1c-2.9 2.3-5.6.9-8.5 1.8l-.9 3z"/>'
        : '<path d="M7.7 15.4c-1.8-1.7-1.9-4.2-.3-5.1-.9-2.7 1.1-4.1 3.1-4.1.6-2 3.9-2 5-1 2.2-1.3 4.8-.4 5 1.3 3.1-.1 4.1 3.9 2.3 5.7l-1.4 3.1-2.3-3.8c-3.7 1.4-6.1.6-8.8.1z"/>';
  return (
    '<span class="avatar" style="--av:' +
    size +
    'px" title="' +
    esc(member?.name || "Workspace member") +
    '"><svg viewBox="0 0 30 30" aria-hidden="true"><rect width="30" height="30" fill="' +
    c[0] +
    '"/><path d="M2 31c.6-6.4 5.6-10.8 13-10.7 7.5-.1 12.2 4.7 13 10.7" fill="' +
    c[3] +
    '"/><path d="M13 18h5v5c-1.2 2-4 2.1-5 0z" fill="' +
    c[1] +
    '"/><path d="M8.5 12c0-7.8 13.2-8.2 13.2.1l-.8 5.1c-.6 4.8-4.7 6.4-7.3 4.9-2.8-1.4-3.7-3.7-4-6.3z" fill="' +
    c[1] +
    '"/><g fill="' +
    c[2] +
    '">' +
    hair +
    '</g><path d="M12 15.2h.65m4.8-.05h.55" stroke="#40343a" stroke-width=".8" stroke-linecap="round"/><path d="M14.6 19.2c.8.4 1.6.3 2.2-.2" fill="none" stroke="#9d6351" stroke-width=".65" stroke-linecap="round"/></svg></span>'
  );
}
export function statusIcon(step, size = 15) {
  const fill =
    step.glyph === "intake"
      ? '<circle cx="10" cy="10" r="7.1" stroke-dasharray="3 2.3"/>'
      : step.glyph === "design"
        ? '<circle cx="10" cy="10" r="7.1"/><path d="M10 4.8v5.3l4.5-2.7A5.2 5.2 0 0 0 10 4.8z" fill="currentColor" stroke="none"/>'
        : step.glyph === "build"
          ? '<circle cx="10" cy="10" r="7.1"/><path d="M10 4.6a5.4 5.4 0 0 1 0 10.8z" stroke="none" fill="currentColor"/>'
          : step.glyph === "review"
            ? '<circle cx="10" cy="10" r="7.1"/><path d="M10 5a5 5 0 1 1-4.4 7.2L10 10z" fill="currentColor" stroke="none"/>'
            : '<circle cx="10" cy="10" r="7"/><circle cx="10" cy="10" r="3.4" fill="currentColor" stroke="none"/>';
  return (
    '<svg class="status-icon tone-' +
    esc(step.color) +
    '" width="' +
    size +
    '" height="' +
    size +
    '" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">' +
    fill +
    "</svg>"
  );
}
export function priorityIcon(priority) {
  const rank = { Low: 1, Medium: 2, High: 3, Urgent: 4 }[priority] || 1;
  return (
    '<span class="priority rank-' +
    rank +
    '" title="' +
    esc(priority) +
    ' priority" aria-label="' +
    esc(priority) +
    ' priority">' +
    (rank === 4
      ? "<b>!</b>"
      : [0, 1, 2]
          .map(
            (v) =>
              '<i class="' +
              (v < rank ? "on" : "") +
              '" style="height:' +
              (4 + v * 3) +
              'px"></i>',
          )
          .join("")) +
    "</span>"
  );
}
export const labelView = (label) =>
  '<span class="tag tag-' +
  esc(label.toLowerCase()) +
  '"><i></i>' +
  esc(label) +
  "</span>";
export function relativeTime(time) {
  const m = Math.max(0, Math.floor((Date.now() - time) / 60000));
  return m < 1
    ? "Just now"
    : m < 60
      ? m + "m ago"
      : m < 1440
        ? Math.floor(m / 60) + "h ago"
        : Math.floor(m / 1440) + "d ago";
}
