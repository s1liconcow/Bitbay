// Capture the range at the caret, including the trigger. Punctuation in
// ordinary prose, URLs, times, addresses and inline/fenced code stays literal.
export function completionAt(text, start, end = start) {
  if (start !== end) return null;
  const before = text.slice(0, start);
  const match =
    /(?:^|[\s([{])([:@#])([\w+-]*)$/.exec(before) || /^(\/)([a-z]*)$/i.exec(before);
  if (
    !match ||
    before.split("\x60\x60\x60").length % 2 === 0 ||
    before
      .slice(before.lastIndexOf("\n") + 1)
      .replaceAll("\x60\x60\x60", "")
      .split("\x60").length %
      2 ===
      0
  )
    return null;
  const [, trigger, query] = match;
  return { trigger, query, start: start - query.length - 1, end };
}

export function replaceRange(text, { start, end }, value) {
  const tail = text.slice(end);
  const space = !tail || /^[\p{L}\p{N}]/u.test(tail) ? " " : "";
  return {
    text: text.slice(0, start) + value + space + tail,
    caret: start + value.length + space.length,
  };
}

export const commands = [
  ["brief", "Get a workspace briefing"],
  ["issue", "Create an issue from a title"],
  ["chief", "Ask the channel chief"],
  ["delegate", "Assign an issue to specialists"],
  ["dispatch", "Queue an agent run"],
];
