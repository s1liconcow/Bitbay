// Exercise real local writes against a throwaway demo workspace, never a linked service.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

let server, browser, directory, url;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), "bitbay-ui-"));
  if (process.env.BITBAY_TEST_SERVER) {
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const address = "127.0.0.1:" + probe.address().port;
    probe.close();
    await once(probe, "close");
    server = spawn(process.env.BITBAY_TEST_SERVER, [
      "-listen", address, "-local", join(directory, "bucket"), "-data", join(directory, "ssd"), "-ack", "ssd",
    ], { env: {}, stdio: "inherit" });
    url = "http://" + address + "/app#";
    for (let i = 0; i < 200; i++) {
      if (await fetch(new URL("/readyz", url)).then(r => r.ok, () => false)) break;
      if (i === 199 || server.exitCode !== null) throw Error("Standalone server did not become ready");
      await delay(100);
    }
  } else {
    server = spawn(process.execPath, ["scripts/dev.mjs"], {
      env: { ...process.env, BITBAY_DATA: directory, HOST: "127.0.0.1", PORT: "0" },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const [line] = await once(server.stdout, "data");
    url = line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0] + "/app#";
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
  });
});
after(async () => {
  await browser?.close();
  if (server && server.exitCode == null) {
    server.kill();
    await once(server, "exit");
  }
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function workspace(t, route, width = 1280) {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(url + route);
  await page.locator(".shell").waitFor();
  return page;
}

test("landing walkthrough waits for a click, supports captions, and stops on Escape", async (t) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  t.after(() => page.close());
  page.setDefaultTimeout(8000);
  const media = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/walkthrough.mp4")) media.push(r);
  });
  await page.goto(new URL("/", url).href);
  const watch = page.getByRole("link", { name: /Watch walkthrough/ });
  const dialog = page.getByRole("dialog", { name: "Add a feature in Bitbay" });
  const video = page.locator("#walkthrough video");
  assert.equal(media.length, 0);
  const captions = page.waitForResponse((r) => r.url().endsWith("/walkthrough.vtt"));
  await watch.click();
  await dialog.waitFor();
  await video.evaluate((v) => { v.textTracks[0].mode = "showing"; });
  assert.match((await captions).headers()["content-type"], /^text\/vtt/);
  if (await video.evaluate((v) => v.canPlayType('video/mp4; codecs="avc1.640028"'))) {
    await video.evaluate((v) => v.play());
    assert.ok(media.length > 0);
    assert.ok(await video.evaluate((v) => v.duration > 0 && !v.paused));
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.locator(".watch-link:focus").waitFor();
  assert.ok(await video.evaluate((v) => v.paused));
  await page.getByRole("link", { name: "Try the demo" }).click();
  await page.locator(".shell").waitFor();
  assert.equal(new URL(page.url()).pathname, "/app");
});

test("Slack-style completion, commands, edits and reactions", async (t) => {
  const page = await workspace(t, "channel/engineering");
  const input = page.getByLabel("Message #engineering", { exact: true });
  const options = page.getByRole("option");
  await input.pressSequentially(":");
  await options.first().waitFor();
  await input.press("ArrowDown");
  const second = await options.nth(1).locator(".emoji-glyph").textContent();
  await input.press("Enter");
  assert.equal(await input.inputValue(), second + " ");
  await input.fill("Team  today");
  await input.evaluate((el) => el.setSelectionRange(5, 5));
  await input.pressSequentially(":rocke");
  await input.press("Tab");
  assert.equal(await input.inputValue(), "Team 🚀 today");
  for (const value of [
    "https:",
    "12:30",
    "hello:",
    "@missing ",
    "literal ` :smile:",
    "a@b.com",
  ]) {
    await input.fill(value);
    assert.equal(await page.getByRole("listbox").count(), 0);
  }
  await input.fill(":sm");
  await input.press("Escape");
  assert.equal(await input.inputValue(), ":sm");
  assert.equal(await page.getByRole("listbox").count(), 0);
  await input.fill(":lgtm");
  await input.press("Enter");
  assert.equal(await input.inputValue(), ":lgtm: ");
  await input.fill("@chief");
  await input.press("Enter");
  assert.equal(await input.inputValue(), "@chief ");
  await input.fill("/iss");
  await input.press("Tab");
  assert.equal(await input.inputValue(), "/issue ");
  await input.fill("#rel");
  await input.press("Tab");
  assert.equal(await input.inputValue(), "#releases ");
  await input.pressSequentially(":smile:");
  assert.equal(await input.inputValue(), "#releases 😄");
  await input.press("Shift+Enter");
  await input.pressSequentially("ENG-142 ");
  await page.getByLabel("Insert emoji").click();
  const search = page.getByLabel("Search emoji");
  await search.fill("rocket");
  await search.press("ArrowUp");
  assert.equal(await page.locator(".emoji-pick .active").getAttribute("title"), ":rocket:");
  await search.fill("heart");
  await search.press("ArrowRight");
  await search.press("ArrowUp");
  await search.press("ArrowDown");
  assert.equal(await page.locator(".emoji-pick .active").getAttribute("title"), ":heart_eyes:");
  await search.fill("tada");
  await page.getByLabel("Search emoji").press("Enter");
  assert.equal(await input.inputValue(), "#releases 😄\nENG-142 🎉 ");
  await input.press("Enter");
  const post = page.locator(".sl-post").filter({ hasText: "ENG-142 🎉" });
  await post.waitFor();
  assert.equal(await post.getByText("ENG-142").getAttribute("href"), "#issues/ENG-142");
  assert.equal(await post.getByText("#releases").getAttribute("href"), "#channel/releases");
  await input.press("ArrowUp");
  const edit = page.getByRole("textbox", { name: "Edit message" });
  await edit.fill("Updated :wave");
  await edit.press("Tab");
  await edit.press("Enter");
  const edited = page.locator(".sl-post").filter({ hasText: "Updated 👋" });
  await edited.hover();
  await edited.getByLabel("Add reaction").click();
  await page.getByLabel("Search emoji").fill("coffee");
  await page.getByRole("button", { name: ":coffee:", exact: true }).click();
  await edited.getByRole("button", { name: ":coffee: 1" }).click();
  await edited.getByRole("button", { name: ":coffee: 1" }).waitFor({ state: "hidden" });
});

test("mobile thread Escape dismisses only suggestions and drafts survive", async (t) => {
  const page = await workspace(t, "channel/engineering/m-1", 375);
  const reply = page.getByLabel("Reply to thread");
  await reply.fill("Reply :smi");
  const popup = page.locator(".composer-suggestions");
  const box = await popup.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 375 && box.y >= 0);
  await reply.press("Escape");
  await popup.waitFor({ state: "hidden" });
  assert.equal(await reply.inputValue(), "Reply :smi");
  await page.reload();
  assert.equal(await reply.inputValue(), "Reply :smi");
  await reply.pressSequentially("le");
  await page.getByRole("option").filter({ hasText: ":smile:" }).click();
  assert.equal(await reply.inputValue(), "Reply 😄 ");
  await reply.press("Enter");
  await page.locator(".sl-thread .sl-message-text").filter({ hasText: "Reply 😄" }).waitFor();
});

test("create, edit, and change issue properties from the keyboard", async (t) => {
  const page = await workspace(t, "issues");
  const press = (key) => page.keyboard.press(key);
  const dialog = page.getByRole("dialog");
  await press("c");
  const title = dialog.getByLabel("Title", { exact: true });
  await dialog.getByLabel("Status · Design").waitFor();
  const start = dialog.getByLabel("Start agent delivery in Design");
  assert.ok(await start.isChecked());
  await start.uncheck();
  await title.fill("Check field shortcuts");
  const desc = dialog.getByLabel("Description", { exact: true });
  await desc.fill("Shortcuts stay local while typing");
  await dialog.getByLabel(/^Priority ·/).click();
  await page.getByRole("combobox").press("1");
  await dialog.getByLabel("Priority · Urgent").waitFor();
  await dialog.getByLabel(/^Assignee ·/).click();
  await dialog.getByRole("combobox").fill("Maya");
  await press("Enter");
  await dialog.getByLabel("Assignee · Maya Chen").waitFor();
  await desc.press("Control+Enter");
  await dialog.getByLabel("Edit title").click();
  assert.ok(await title.evaluate((el) => el === document.activeElement));
  const titleWrites = [];
  page.on("request", (req) => {
    if (new URL(req.url()).pathname !== "/api/command") return;
    const command = req.postDataJSON();
    if (command?.type === "issue.update" && command.title) titleWrites.push(command.title);
  });
  await title.fill("Discard this");
  await title.press("Escape");
  await dialog.getByText("Check field shortcuts", { exact: true }).waitFor();
  await dialog.getByLabel("Edit title").click();
  await title.fill("Edited title");
  await title.press("Enter");
  await dialog.getByText("Edited title", { exact: true }).waitFor();
  assert.deepEqual(titleWrites, ["Edited title"]);
  await dialog.getByLabel("Edit description").click();
  await desc.fill("Edited description");
  await desc.press("Control+Enter");
  await dialog.getByText("Edited description", { exact: true }).waitFor();
  await press("s");
  await dialog.getByRole("option", { name: "Design", exact: true }).click();
  await dialog.getByLabel("Status · Design").waitFor();
  await press("Escape");
  const card = page.locator("[data-issue]").filter({ hasText: "Edited title" });
  await card.getByLabel("Priority · Urgent").waitFor();
  await card.locator(".issue-open").focus();
  await press("l");
  await page.getByRole("option", { name: "Bug" }).click();
  await card.getByLabel("Label · Bug").waitFor();
  await press("p");
  await page.getByRole("combobox").press("3");
  await card.getByLabel("Priority · Medium").waitFor();
  await card.locator(".issue-open").click();
  await dialog.getByText("Edited description", { exact: true }).waitFor();
  await press("Escape");
  await card.getByLabel("Status · Design").click();
  await page.getByRole("option", { name: "Done" }).click();
  await card.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Display" }).click();
  await page.getByLabel("Completed issues").check();
  await press("Escape");
  await page.getByLabel("Done lane").getByText("Edited title").waitFor();
  await page.reload();
  await card.getByLabel("Status · Done").waitFor();
  await card.getByLabel("Assignee · Maya Chen").waitFor();
});

test("board and list keyboard navigation, grouping, filters, drag, command palette", async (t) => {
  const page = await workspace(t, "issues");
  const press = (key) => page.keyboard.press(key);
  const card = page.locator('[data-issue="ENG-142"]');
  const priority = card.getByLabel("Priority · Urgent");
  await priority.click();
  await page.getByRole("combobox").press("Escape");
  await page.getByRole("option").first().waitFor({ state: "hidden" });
  await card.locator(".issue-open").focus();
  await press("ArrowRight");
  assert.equal(
    await page.evaluate(() => document.activeElement.closest("[data-issue]").dataset.issue),
    "ENG-141",
  );
  const nextId = await page.locator("[data-issue]").evaluateAll((cards) => {
    const ids = cards.map((c) => c.dataset.issue);
    return ids[ids.indexOf("ENG-141") + 1];
  });
  assert.ok(nextId);
  await press("j");
  assert.equal(
    await page.evaluate(() => document.activeElement.closest("[data-issue]").dataset.issue),
    nextId,
  );
  await press("k");
  await press("Enter");
  await page.getByRole("dialog", { name: "Issue details" }).waitFor();
  await press("Escape");
  await page.getByRole("button", { name: "Display" }).click();
  await page.getByLabel("Grouping").selectOption("priority");
  await press("Escape");
  await card.locator(".issue-open").dragTo(page.getByLabel("Low lane").locator("header"));
  await card.getByLabel("Priority · Low").waitFor();
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page.getByLabel("Low lane").locator('[data-issue="ENG-142"]').waitFor();
  await press("f");
  const filter = page.getByPlaceholder("Search issues…");
  await filter.waitFor();
  assert.ok(await filter.evaluate((el) => el === document.activeElement));
  await page.keyboard.type("ENG-142");
  await press("Enter");
  assert.equal(await page.locator(".issue-row").count(), 1);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await page.reload();
  await page.locator(".issue-row").first().waitFor();
  await press("Control+k");
  await page.getByLabel("Search workspace").fill("ENG-14");
  await press("ArrowDown");
  await press("Enter");
  await page
    .getByRole("dialog", { name: "Issue details" })
    .getByText("ENG-141", { exact: true })
    .waitFor();
});

test("read-only mobile board exposes navigation without edit commands", async (t) => {
  const page = await workspace(t, "issues", 375);
  await page.route("**/api/state", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.user.role = "viewer";
    json.user.demo = false;
    await route.fulfill({ response, json });
  });
  await page.reload();
  await page.locator(".issue-open").first().waitFor();
  await page.keyboard.press("c");
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(await page.locator("button[data-property]").count(), 0);
  await page.getByRole("button", { name: "List", exact: true }).click();
  assert.ok(
    await page.evaluate(() => document.querySelector("main").scrollWidth <= innerWidth),
  );
  await page.locator(".issue-open").first().click();
  assert.equal(await page.getByLabel("Edit title").count(), 0);
  assert.equal(await page.locator("button[data-property]").count(), 0);
});

test("channel search, saved messages, DM completion, and formatting", async (t) => {
  const page = await workspace(t, "channel/engineering");
  const article = page.locator(".sl-post").filter({ hasText: "edge logs" });
  await article.hover();
  await article.getByLabel("Save for later").click();
  await article.getByLabel("Remove from saved").waitFor();
  await page.getByRole("button", { name: "Search this conversation" }).click();
  const search = page.getByLabel("Search workspace");
  assert.equal(await search.inputValue(), "in:#engineering ");
  await search.fill("in:#engineering from:maya is:saved edge logs");
  assert.equal(await page.getByRole("option").count(), 1);
  await search.press("Enter");
  await page.locator(".sl-thread").waitFor();
  await page.getByRole("button", { name: "Later", exact: false }).first().click();
  await page
    .getByRole("dialog")
    .getByText(/edge logs/)
    .waitFor();
  await page.keyboard.press("Escape");
  await page.getByLabel("New direct message").click();
  await page.getByRole("dialog").getByText("Maya Chen", { exact: true }).click();
  const dm = page.getByRole("textbox", { name: /Message Maya/ });
  await dm.fill("Hello");
  await dm.selectText();
  await dm.press("Control+b");
  assert.equal(await dm.inputValue(), "*Hello*");
  await dm.fill("Hello :+1");
  await dm.press("Tab");
  assert.equal(await dm.inputValue(), "Hello 👍 ");
  await dm.fill("/issue");
  assert.equal(await page.getByRole("listbox").count(), 0);
  await dm.fill("A draft");
  await page.reload();
  assert.equal(await dm.inputValue(), "A draft");
});

test("mention links highlight the right reply and keep the composer in the thread", async (t) => {
  const page = await workspace(t, "mentions");
  await page.locator(".mention-row").filter({ hasText: "check the replay" }).click();
  const thread = page.locator(".sl-thread");
  await thread.locator(".mentioned-post").filter({ hasText: "check the replay" }).waitFor();
  const input = thread.getByLabel("Reply to thread");
  await input.fill("Looking now :eyes");
  await input.press("Tab");
  assert.equal(await input.inputValue(), "Looking now 👀 ");
  assert.equal(await page.getByLabel("Message #engineering", { exact: true }).inputValue(), "");
  await page.getByRole("button", { name: "Close thread" }).click();
  await page.locator(".sl-tabs").getByRole("button", { name: "Work" }).click();
  await page.locator(".channel-work").getByText("ENG-142").click();
  await page.getByRole("dialog", { name: "Issue details" }).waitFor();
});

test("a busy provider lists each running session from Mission control and Providers", async t => {
  const page = await workspace(t, "overview");
  await page.route("**/api/state*", async route => {
    const response = await route.fetch();
    const json = await response.json();
    const provider = json.state.providers.find(p => p.id === "p-codex");
    Object.assign(provider, { sample: false, concurrency: 256, sessions: [{ run: "run-84" }, { run: "run-83" }] });
    await route.fulfill({ response, json });
  });
  await page.reload();
  await page.locator(".fleet-row").filter({ hasText: "2 running" }).click();
  const details = page.getByRole("dialog", { name: "Provider details" });
  await details.getByText("2 of 256", { exact: true }).waitFor();
  assert.equal(await details.locator(".delegate-link").count(), 2);
  await details.getByRole("button", { name: /ENG-142/ }).click();
  await page.locator(".session-refs").getByText("ENG-142").waitFor();
  await page.goto(url + "providers");
  await page.locator(".repo-card").filter({ hasText: "2 of 256 sessions running" }).click();
  await details.getByRole("button", { name: /ENG-139/ }).click();
  await page.locator(".session-refs").getByText("ENG-139").waitFor();
});

test("run links support copy, reload, history and Chief sessions within the workspace", async (t) => {
  const page = await workspace(t, "runs");
  const id = "12345678-1234-1234-1234-123456789abc";
  const list = url.replace("#", "?workspace=" + id + "#runs");
  await page.route("**/api/state*", async route => {
    const response = await route.fetch({ url: new URL("/api/state", url).href });
    const json = await response.json();
    Object.assign(json.user, { workspaceId: id, demo: false, role: "viewer" });
    await route.fulfill({ response, json });
  });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(list);
  const dialog = page.getByRole("dialog", { name: "Agent session" });
  const failed = dialog.locator(".session-summary").filter({ hasText: "Export stopped" });
  await page.locator('a[href="#runs/run-75"]').click();
  await failed.waitFor();
  assert.equal(page.url(), list + "/run-75");
  await dialog.getByRole("button", { name: "Copy run link" }).click();
  await dialog.getByText("Copied", { exact: true }).waitFor();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(copied, page.url());
  await page.goBack();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(page.url(), list);
  await page.goForward();
  await failed.waitFor();
  await page.reload();
  await failed.waitFor();
  await page.keyboard.press("Escape");
  await page.waitForURL(list);
  await page.locator('a[href="#runs/chief-palette"]').click();
  await dialog.getByText("Chief of Staff", { exact: true }).first().waitFor();
  await dialog.getByRole("button", { name: "Copy run link" }).click();
  await dialog.getByText("Copied", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), list + "/chief-palette");
  await dialog.getByLabel("Close dialog").click();
  await page.waitForURL(list);
  await page.goto(list + "/missing%2");
  await dialog.getByText("Item is unavailable").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForURL(list);
});

test("opening a run from Mission Control links it and closing returns to the source", async (t) => {
  const page = await workspace(t, "overview");
  await page.locator(".attention-row").filter({ hasText: "ENG-141" }).click();
  await page.waitForURL(url + "runs/run-82");
  await page.getByLabel("Close dialog").click();
  await page.waitForURL(url + "overview");
  await page.locator(".attention-row").filter({ hasText: "ENG-141" }).waitFor();
});

test("sign-in preserves the linked run and workspace", async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  const target = url.replace("#", "?workspace=12345678-1234-1234-1234-123456789abc#runs/run-75");
  await page.goto(target);
  await page.getByRole("link", { name: "Sign in" }).click({ timeout: 8000 });
  await page.waitForURL(target.replace("/app?", "/login?"), { timeout: 8000 });
});

test("inspect an active assignment, preview a report inline, and reload a candidate branch", async t => {
  const page = await workspace(t, "runs/run-83", 390);
  await page.locator(".agent-prompt p").waitFor();
  assert.ok((await page.locator(".agent-prompt p").innerText()).length > 0);
  await page.goto(url + "runs/run-78");
  await page.getByRole("button", { name: /Artifacts/ }).click();
  await page.getByRole("button", { name: /keyboard-review.md/ }).click();
  await page.locator(".artifact-preview pre").filter({ hasText: "Keep the focus ring visible" }).waitFor();
  assert.ok(await page.getByRole("link", { name: "Download keyboard-review.md" }).isVisible());
  assert.ok(await page.locator(".artifact-preview").evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.goto(url + "issues/ENG-141");
  await page.getByRole("button", { name: "View branch" }).click();
  await page.waitForURL(/#repo\/vector-api\/runs%2Fdemo-events-review/);
  await page.getByRole("button", { name: "src/events.js" }).click();
  await page.reload();
  await page.getByRole("button", { name: "src/events.js" }).waitFor();
  assert.equal(await page.getByLabel("Branch", { exact: true }).inputValue(), "runs/demo-events-review");
  await page.getByRole("button", { name: "Copy branch link" }).waitFor();
  await page.getByLabel("Branch", { exact: true }).selectOption("main");
  await page.waitForURL(/#repo\/vector-api\/main/);
});

test("Cloudflare and GitHub connections ask for approval and keep credentials out of the forms", async t => {
  const page = await workspace(t, "integrations");
  await page.route("**/api/state*", async route => {
    const response = await route.fetch({ url: new URL("/api/state", url).href });
    const json = await response.json();
    Object.assign(json.user, { role: "admin", demo: false });
    await route.fulfill({ response, json });
  });
  await page.route("**/api/oauth/start?*", route => route.fulfill({ json: { flow: "test-flow", url: "about:blank" } }));
  await page.route("**/api/oauth/status?*", route => route.fulfill({
    json: { status: "ready", accounts: [{ name: "Approved account", id: "a".repeat(32) }] },
  }));
  await page.reload();
  await page.getByRole("button", { name: "Connect Cloudflare MCP" }).click();
  const dialog = page.getByRole("dialog");
  assert.equal(await dialog.locator("input[type=password]").count(), 0);
  const sqlite = dialog.getByRole("checkbox", { name: /D1 write/ });
  assert.equal(await sqlite.isChecked(), false);
  await sqlite.check();
  const start = page.waitForRequest(req => new URL(req.url()).pathname === "/api/oauth/start");
  await dialog.getByRole("button", { name: "Authorize Cloudflare" }).click();
  assert.deepEqual((await start).postDataJSON().appAccess, { sqlite: true, objects: false });
  await dialog.getByLabel("Cloudflare account").waitFor();
  assert.equal(await dialog.locator("option").innerText(), "Approved account");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Connect GitHub" }).click();
  assert.equal(await dialog.locator("input[type=password]").count(), 0);
  await dialog.getByRole("button", { name: "Authorize GitHub" }).click();
  await dialog.getByText(/GitHub access approved/).waitFor();
});

test("Cloudflare release settings keep static launches as the default and submit only selected app storage", async t => {
  const page = await workspace(t, "repo/vector-api/main", 390);
  let state;
  await page.route("**/api/state*", async route => {
    const response = await route.fetch({ url: new URL("/api/state", url).href });
    const json = await response.json();
    Object.assign(json.user, { role: "admin", demo: false });
    state = json.state;
    state.integrations.push({ kind: "cloudflare", id: "cf", subdomain: "example",
      oauth: true, appAccess: { sqlite: true, objects: false } });
    await route.fulfill({ response, json });
  });
  await page.route("**/api/command*", route => route.fulfill({ json: { state, result: {} } }));
  await page.reload();
  await page.getByRole("button", { name: "Release target" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel(/Ship approved releases/).selectOption("cloudflare");
  const runtime = dialog.getByLabel("Runtime");
  assert.equal(await runtime.inputValue(), "static");
  assert.equal(await dialog.getByLabel("Public folder").inputValue(), "public");
  await runtime.selectOption("app");
  await dialog.getByLabel("SQLite database (D1)").check();
  assert.equal(await dialog.getByLabel("Private object storage (R2)").isDisabled(), true);
  await dialog.getByRole("button", { name: "Reauthorize Cloudflare for storage" }).waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await dialog.getByLabel("Public folder (optional)").fill("");
  const command = page.waitForRequest(req => req.postDataJSON()?.type === "repo.delivery");
  await dialog.getByRole("button", { name: "Save release target" }).click();
  const payload = (await command).postDataJSON();
  assert.equal(payload.cloudflare, "cf");
  assert.equal(payload.directory, "");
  assert.deepEqual(payload.app, { sqlite: true, objects: false });
});

test("review shows the active build and reviewer files together without previous revisions", async t => {
  const page = await workspace(t, "issues/ENG-141");
  await page.route("**/api/state*", async route => {
    const response = await route.fetch();
    const json = await response.json(), { runs, issues } = json.state;
    const build = runs.find(r => r.id === "run-82");
    const report = runs.find(r => r.id === "run-78").artifacts[0];
    const issue = issues.find(i => i.id === build.issue);
    Object.assign(build, { role: "developer", cycle: 2, artifacts: [report] });
    issue.flow = { phase: "reviewing", cycle: 2, repo: build.repo, builder: build.id,
      candidate: { run: build.id, branch: build.branch, head: build.head } };
    for (const cycle of [1, 2]) runs.push({
      ...build, id: "qa-" + cycle, role: "qa", build: build.id, cycle,
      artifacts: [{ ...report, name: "qa-revision-" + cycle + ".md" }],
    });
    await route.fulfill({ response, json });
  });
  await page.reload();
  const files = page.locator(".delivery-panel .review-files");
  await files.getByRole("button", { name: /keyboard-review.md/ }).waitFor();
  assert.equal(await files.locator(".evidence-card").count(), 2);
  await files.getByRole("button", { name: /qa-revision-2.md/ }).click();
  await files.locator(".artifact-preview pre").filter({ hasText: "Keep the focus ring visible" }).waitFor();
});

test("the issue log shows agent handoffs and sandboxed, downloadable mockups on mobile", async t => {
  const page = await workspace(t, "issues/ENG-139", 390);
  const log = page.getByRole("list", { name: "Issue work log" });
  const agents = await log.locator(".work-agent").allTextContents();
  assert.deepEqual(agents.map(s => s.trim()), ["Chief of Staff", "Prototyper", "Design reviewer"]);
  await log.getByText("Store the launcher element", { exact: false }).waitFor();
  await log.getByRole("button", { name: /command-palette.html/ }).click();
  const frame = log.locator("iframe");
  assert.equal(await frame.getAttribute("sandbox"), "");
  await frame.contentFrame().getByText("Find a command").waitFor();
  assert.ok(await log.getByRole("link", { name: "Download command-palette.html" }).isVisible());
  assert.ok(await log.evaluate(el => el.scrollWidth <= el.clientWidth));
  await log.getByRole("button", { name: "Prototyper", exact: true }).click();
  await page.locator(".session-top h3").filter({ hasText: "Prototyper" }).waitFor();
  assert.equal(page.url(), url + "runs/run-78");
  await page.getByLabel("Close dialog").click();
  await log.waitFor();
  assert.equal(page.url(), url + "issues/ENG-139");
});

test("an Appearance link previews a saved custom theme, applies it and restores built-ins cleanly", async t => {
  const page = await workspace(t, "appearance");
  const save = patch => page.evaluate(async patch => {
    const response = await fetch("/api/command", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Bitbay-Request": "1" },
      body: JSON.stringify({ type: "theme.save", requestId: crypto.randomUUID(), ...patch }),
    });
    const json = await response.json();
    if (!response.ok) throw Error(json.error);
    return json.result;
  }, patch);
  const { id, revision } = await save({
    name: "Tidepool",
    design: {
      background: "#eff8f4", surface: "#fcfffe", sidebar: "#daeee6", text: "#132c26",
      accent: "#087456", heading: "serif", pattern: "grid", corners: "square",
    },
  });
  const active = () => page.evaluate(async () => (await (await fetch("/api/state")).json()).state.branding.theme);
  const check = theme => page.locator('html[data-theme="' + theme + '"]').waitFor({ state: "attached" });
  await page.goto(url + "appearance/" + id);
  await page.reload();
  await check(id);
  assert.equal(await active(), "bitbay");
  await page.getByRole("button", { name: "End preview" }).click();
  await check("bitbay");
  await page.locator(".theme-choice").filter({ hasText: "Tidepool" }).click();
  await check(id);
  assert.equal(await page.locator(".sidebar").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(218, 238, 230)");
  assert.match(await page.locator(".page-heading h1").evaluate(el => getComputedStyle(el).fontFamily), /Georgia/);
  await page.getByRole("button", { name: "Save appearance" }).click();
  await page.waitForURL(url + "appearance");
  assert.equal(await active(), id);
  await page.goto(url + "issues");
  await page.reload();
  await check(id);
  await save({ id, revision, design: { heading: "mono", pattern: "dots", sidebar: "#cedddc" } });
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".sidebar")).backgroundColor === "rgb(206, 221, 220)");
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(url + "appearance");
  await page.locator(".proof-custom").waitFor();
  assert.ok(await page.locator("main").evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.locator(".theme-choice").filter({ hasText: "Atelier" }).click();
  await check("atelier");
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue("--bg")), "");
  await page.getByRole("button", { name: "Save appearance" }).click();
  await page.waitForURL(url + "appearance");
  assert.equal(await active(), "atelier");
  await page.reload();
  await page.locator(".theme-choice").filter({ hasText: "Tidepool" }).waitFor();
});

test("release settings offer repository-specific runners and explain traffic and rollback before saving", async t => {
  const page = await workspace(t, "repo/vector-api", 390);
  await page.route("**/api/state*", async route => {
    const response = await route.fetch();
    const json = await response.json();
    Object.assign(json.user, { role: "owner", demo: false, workspaceId: "" });
    json.state.providers.push({
      id: "runner", harness: "Release runner", name: "West",
      targets: ["vector-api", "infra-kit"].map((repo, n) => ({
        id: String(n).repeat(64), repo, name: repo + "-prod", platform: "Azure",
        transport: "MCP", steps: [10, 100], rollback: true,
      })),
    });
    await route.fulfill({ response, json });
  });
  await page.reload();
  await page.getByRole("button", { name: "Release target" }).click();
  const dialog = page.getByRole("dialog");
  const select = dialog.getByLabel(/Ship approved releases/);
  assert.equal(await select.locator("option").filter({ hasText: "infra-kit" }).count(), 0);
  await select.selectOption("0".repeat(64));
  await dialog.getByText(/10% → 100%.*Roll back/).waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await dialog.getByRole("button", { name: "Link release runner" }).click();
  assert.equal(await dialog.getByLabel("Local harness").inputValue(), "Release runner");
  assert.equal(await dialog.getByRole("link", { name: "setup guide" }).getAttribute("href"), "/release-targets.md");
});
