import test from "node:test";
import assert from "node:assert/strict";
import data from "@emoji-mart/data" with { type: "json" };
import { emojiCatalog, emojiIndex } from "../web/emoji.js";
import { completionAt, replaceRange } from "../web/completion.js";
import { workspaceQuery } from "../web/search.js";

test("completion is local to a collapsed caret at a token boundary", () => {
  for (const value of [
    "https:",
    "15:42",
    "mail@example",
    "abc#def",
    "🌞:",
    "name:",
    ":wave:",
    "hi /br",
    "a ` :hi",
    "```\n@",
  ]) {
    assert.equal(completionAt(value, value.length), null, value);
  }
  for (const value of [
    ":",
    "hi :+1",
    "(:-1",
    " :flag-gb",
    "Hi\n:raised_hands",
    "/brief",
    "hey @m",
    "#eng",
    "`a` :e",
  ]) {
    assert.ok(completionAt(value, value.length), value);
  }
  assert.equal(completionAt(":smile", 3, 6), null);
  const body = "👍 :sm, thanks";
  assert.deepEqual(replaceRange(body, completionAt(body, 6), "😄"), {
    text: "👍 😄, thanks",
    caret: 5,
  });
});

test("emoji lookup ranks exact names and preserves aliases and Bitbay approvals", () => {
  const { search, icons, sections } = emojiIndex(emojiCatalog(data));
  for (const [query, key] of [
    ["SmIlE", "smile"],
    ["+1", "+1"],
    ["rock", "rock"],
    ["flag-us", "flag-us"],
    ["thumbsup", "thumbsup"],
    ["tada", "tada"],
    ["-1", "-1"],
  ])
    assert.equal(search(query)[0], key);
  assert.ok(search("celebration").includes("tada"));
  assert.equal(icons["thumbsup"], icons["+1"]);
  assert.equal(icons["thinking_face"], "🤔");
  assert.equal(icons.constructor, undefined);
  assert.ok(!search("", ["lgtm", "missing"]).includes("lgtm"));
  assert.equal(search("white_check_mark")[0], "white_check_mark");
  assert.equal(search("lgtm")[0], "lgtm");
  for (const key of Object.values(sections).flat()) {
    assert.ok(icons[key], key);
    assert.match(key, /^[a-z0-9_+-]{1,65}$/);
  }
});

test("conversation search scopes modifiers to visible messages", () => {
  const query = (text) =>
    workspaceQuery(
      text,
      { channels: [{ id: "c1", name: "dev" }], prefs: { saved: ["m1"] } },
      { id: "p1" },
    );
  const message = {
    author: "Maya Chen",
    authorId: "p1",
    channel: "c1",
    id: "m1",
    body: "Ship it",
    reactions: { rocket: [{}] },
  };
  const row = { name: "Maya · Ship it", message };
  assert.ok(query("IN:#DEV from:me is:saved has:reaction ship")(row));
  assert.ok(query("from:@maya")(row));
  assert.ok(!query("in:#releases")(row));
  assert.ok(!query("in:#dev")({ name: "in:#dev" }));
  assert.ok(!query("has:file")(row));
  assert.ok(query("https://example.com")({ name: "https://example.com" }));
});
