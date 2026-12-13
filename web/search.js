// Treat unsupported modifiers as ordinary text so URLs and emoji stay searchable.
export function workspaceQuery(input, data, user) {
  const terms = [],
    predicates = [];
  for (const word of input.trim().toLowerCase().split(/\s+/)) {
    if (/^in:#?.+/.test(word)) {
      const name = word.slice(3).replace(/^#/, "");
      const channels = data.channels.filter(
        (c) => c.name.toLowerCase() === name || c.id === name,
      );
      predicates.push((m) => channels.some((c) => c.id === m.channel));
    } else if (/^from:@?.+/.test(word)) {
      const name = word.slice(5).replace(/^@/, "");
      predicates.push((m) =>
        name === "me" ? m.authorId === user.id : m.author.toLowerCase().includes(name),
      );
    } else if (word === "has:file") predicates.push((m) => m.files?.length);
    else if (word === "has:link") predicates.push((m) => /https?:\/\//i.test(m.body));
    else if (word === "has:reaction")
      predicates.push((m) => Object.keys(m.reactions || {}).length);
    else if (word === "is:pinned") predicates.push((m) => m.pinned);
    else if (word === "is:saved") predicates.push((m) => data.prefs.saved.includes(m.id));
    else if (word === "is:thread") predicates.push((m) => m.parent);
    else terms.push(word);
  }
  return ({ name, message }) => {
    if (predicates.length && !(message && predicates.every((matches) => matches(message))))
      return false;
    const text = name.toLowerCase();
    return terms.every((term) => text.includes(term));
  };
}
