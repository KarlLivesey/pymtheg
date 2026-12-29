// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import * as studio from "../dist/studio/service.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { draftInForm } from "./browser-new-record.ts";
import assert from "node:assert/strict";
import { interceptFirst } from "./browser-intercept.ts";
import { openList, openMap } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-arch-navigation-")),
  other = await mkdtemp(join(tmpdir(), "pym-arch-navigation-other-"));
let app, browser, release;
try {
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
    viewport: { width: 1500, height: 1050 },
  });
  const page = await context.newPage();
  // From the start: a timer begun before it could not be ended after it, and
  // would run on where the clock stands still.
  await page.clock.install();
  await page.goto(app.url + "&view=editor");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await draftInForm(page, app.service, "", { title: "Begun before" });
  let started;
  const ready = new Promise((r) => (started = r)),
    gate = new Promise((r) => (release = r));
  await page.route("**/api/architecture/draft", async (route) => {
    if (
      route.request().method() === "POST" &&
      route.request().postDataJSON()?.draft?.item?.title ===
        "Pending across views"
    ) {
      started();
      await gate;
    }
    await route.continue();
  });
  const persisted = page
    .waitForResponse(
      (r) =>
        r.url().endsWith("/api/architecture/draft") &&
        r.request().method() === "POST" &&
        r.request().postDataJSON()?.draft?.item?.title ===
          "Pending across views",
    )
    .catch(() => null);
  await page.getByLabel("Short title").fill("Pending across views");
  await ready;
  await page.getByRole("link", { name: "Designs", exact: true }).click();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Plan", exact: true }),
  ).toBeVisible();
  assert.equal(
    await page.getByLabel("Short title").count(),
    1,
    "Changing workspace must preserve the unfinished form while its save is held",
  );
  await expect(page.getByLabel("Short title")).toHaveValue(
    "Pending across views",
  );
  release();
  const response = await persisted;
  assert.ok(response);
  assert.equal(response.ok(), true);
  await expect(page.getByText("Draft kept", { exact: true })).toBeVisible();
  // The browser's Back goes to Designs and to the open form, then closes the
  // form as Cancel does: the draft is kept.
  await page.goBack();
  await expect(
    page.getByRole("heading", { level: 1, name: "Designs" }),
  ).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel("Short title")).toHaveValue(
    "Pending across views",
  );
  await page.goBack();
  await expect(page.getByLabel("Short title")).toHaveCount(0);
  await openList(page);
  await page
    .getByRole("button", { name: "Discard recovered draft", exact: true })
    .click();
  // What is shown has an address, and Back and Forward go through it.
  let revision = "";
  for (const [id, title] of [
    ["R1", "First record"],
    ["R2", "Second record"],
  ])
    revision = (
      await studio.savePlanItem(
        app.service,
        revision,
        { ...newPlanItem(id), title, detail: "Second thoughts on a record" },
        "Plan",
        new AbortController().signal,
      )
    ).id;
  const row = (title) => page.locator(".plan-row").filter({ hasText: title });
  const opened = (name) => page.getByRole("heading", { level: 2, name });
  const steps = () => page.evaluate(() => history.length);
  await row("Second record").click();
  await expect(opened("Second record")).toBeVisible();
  await expect(page).toHaveURL(/#view=plan&record=plan:R2$/);
  await page.keyboard.press("g");
  await page.keyboard.press("h");
  await expect(
    page.getByRole("heading", { level: 1, name: "Home" }),
  ).toBeVisible();
  await page.goBack();
  await expect(opened("Second record")).toBeVisible();
  await page.goBack();
  await expect(opened("Second record")).toHaveCount(0);
  await expect(row("Second record")).toBeFocused();
  await page.goForward();
  await expect(opened("Second record")).toBeVisible();
  // Back at once: a last word of the record does not take the list's place.
  await page.goBack();
  await expect(opened("Second record")).toHaveCount(0);
  await expect(page).toHaveURL(/#view=plan$/);
  // With a record open the list leads: it follows the arrow keys, as one
  // step for Back. Enter goes into it, Escape out of it and then closes it.
  await row("First record").click();
  await expect(opened("First record")).toBeVisible();
  await expect(page).toHaveURL(/record=plan:R1$/);
  const along = await steps();
  await page.keyboard.press("ArrowDown");
  await expect(opened("Second record")).toBeVisible();
  await expect(row("Second record")).toBeFocused();
  await expect(page).toHaveURL(/record=plan:R2$/);
  assert.equal(await steps(), along);
  await page.keyboard.press("Enter");
  await expect(opened("Second record")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row("Second record")).toBeFocused();
  const divider = page.getByRole("separator", {
    name: "Width of the open record",
  });
  const width = Number(await divider.getAttribute("aria-valuenow"));
  await divider.press("ArrowLeft");
  await expect(divider).toHaveAttribute("aria-valuenow", String(width + 24));
  await page.reload();
  await expect(divider).toHaveAttribute("aria-valuenow", String(width + 24));
  await expect(opened("Second record")).toBeVisible();
  await row("Second record").focus();
  await page.keyboard.press("Escape");
  await expect(opened("Second record")).toHaveCount(0);
  await expect(row("Second record")).toBeFocused();
  // A filter is part of the address, but no step of its own.
  const before = await steps();
  await page.keyboard.press("/");
  const filter = page.getByLabel("Search architecture");
  await expect(filter).toBeFocused();
  // The rows stay, paler, until those of the words are there.
  const lists = "**/api/architecture/plan-list?*",
    answer = Promise.withResolvers();
  await page.route(lists, async (route) => {
    await answer.promise;
    await route.continue();
  });
  await page.keyboard.type("first g h");
  await expect(page).toHaveURL(/#view=plan&q=first\+g\+h$/);
  await expect(
    page.locator('[data-old="text"]').getByText("Second record"),
  ).toBeVisible();
  answer.resolve();
  await expect(row("Second record")).toHaveCount(0);
  await page.unroute(lists);
  await filter.fill("first");
  await expect(page).toHaveURL(/#view=plan&q=first$/);
  await expect(row("Second record")).toHaveCount(0);
  assert.equal(await steps(), before);
  await page.reload();
  await expect(filter).toHaveValue("first");
  await expect(row("First record")).toBeVisible();
  // The search over everything, by the keyboard alone.
  const everything = page.getByRole("combobox", { name: "Search everything" }),
    found = page.getByRole("search", { name: "Search everything" }),
    line = (name) => found.getByRole("option", { name }),
    chosen = found.locator("[role=option][aria-selected=true]");
  await filter.focus();
  await page.keyboard.press("Control+k");
  await expect(everything).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(filter).toBeFocused();
  // The best line first; a line chosen stays when another kind answers late,
  // and the answer to an earlier letter changes nothing.
  let answerLate;
  const late = new Promise((r) => (answerLate = r));
  await page.route("**/api/search?in=documents*", async (route) => {
    const { searchParams } = new URL(route.request().url());
    if (!searchParams.get("q")) return route.continue();
    await late;
    const name = searchParams.get("q") === "record" ? "Record" : "Stale record";
    await route
      .fulfill({
        json: { items: [{ path: "notes.md", name, text: "" }], more: false },
      })
      .catch(() => {});
  });
  await page.keyboard.press("Control+k");
  await everything.fill("recor");
  await everything.fill("record");
  await expect(line("First record")).toBeVisible();
  await expect(line("Second record")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  // Its place counts once the panel has opened.
  await found.evaluate((panel) =>
    Promise.all(panel.getAnimations().map((a) => a.finished)),
  );
  const kept = await chosen.textContent(),
    place = await chosen.boundingBox();
  answerLate();
  await expect(line("Record notes.md")).toBeVisible();
  assert.equal(await chosen.textContent(), kept);
  assert.deepEqual(await chosen.boundingBox(), place);
  await expect(line("Stale record")).toHaveCount(0);
  await page.unroute("**/api/search?in=documents*");
  // A title comes before a record that only says so, though that is earlier.
  await everything.fill("second record");
  await expect(line("First record")).toBeVisible();
  await expect(chosen).toContainText("Second record");
  // Enter opens the line shown as chosen, at once; before there is one it
  // waits for a match, and none never begins a new record.
  let letGo;
  const held = new Promise((r) => (letGo = r));
  await page.route("**/api/search?*q=Nothing*", async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  await everything.fill("Nothing here");
  await page.keyboard.press("Enter");
  await expect(found).toContainText("Still searching in records");
  await expect(found).not.toContainText("Nothing matches");
  letGo();
  await expect(chosen).toHaveText(/New record “Nothing here”/);
  await expect(page.getByLabel("Short title")).toHaveCount(0);
  await page.unroute("**/api/search?*q=Nothing*");
  // A kind that does not answer is named, and asked again by the keyboard.
  await page.route("**/api/search?in=records*", (route) =>
    route.fulfill({ status: 503, json: { error: "Busy." } }),
  );
  await everything.fill("Nothing at all");
  await expect(chosen).toHaveText(/Try again: no answer for records/);
  await expect(found).not.toContainText("Nothing matches");
  await page.unroute("**/api/search?in=records*");
  await page.keyboard.press("Enter");
  await expect(found).toContainText("Nothing matches “Nothing at all”");
  // The kind that answers first is not opened for being first.
  let records;
  const recordsHeld = new Promise((r) => (records = r));
  await page.route("**/api/search?in=records*", async (route) => {
    if (!new URL(route.request().url()).searchParams.get("q"))
      return route.continue();
    await recordsHeld;
    await route.fulfill({
      json: {
        items: [
          { id: "plan:R2", name: "Q9", kind: "risk", status: "open", text: "" },
        ],
        more: false,
      },
    });
  });
  // The documents answer when asked to: before Enter, or after it.
  let documentsAnswer = Promise.resolve();
  await page.route("**/api/search?in=documents*", async (route) => {
    await documentsAnswer;
    await route
      .fulfill({
        json: {
          items: [{ path: "notes.md", name: "Q9 in a note", text: "" }],
          more: false,
        },
      })
      .catch(() => {});
  });
  // The page's clock stands still: how long an answer takes counts below.
  await page.clock.pauseAt(new Date("2100-01-01"));
  await everything.fill("Q9");
  // An ID names a record: a section of that name, first and settled, waits.
  await expect(line("Q9 in a note notes.md")).toBeVisible();
  await page.clock.runFor(200);
  await page.keyboard.press("Enter");
  records();
  await expect(opened("Second record")).toBeVisible();
  await page.unroute("**/api/search?in=records*");
  await page.goBack();
  await expect(opened("Second record")).toHaveCount(0);
  // One that takes longer than a second is not waited for.
  let never;
  const silent = new Promise((r) => (never = r));
  await page.route("**/api/search?in=records*", async (route) => {
    await silent;
    await route.abort().catch(() => {});
  });
  await page.keyboard.press("Control+k");
  let documents;
  documentsAnswer = new Promise((r) => (documents = r));
  await everything.fill("in a note");
  await page.keyboard.press("Enter");
  documents();
  await expect(line("Q9 in a note notes.md")).toBeVisible();
  await expect(found).toBeVisible();
  await page.clock.runFor(1500);
  await expect(page).toHaveURL(/#view=documents&doc=notes.md/);
  never();
  await page.clock.resume();
  await page.unroute("**/api/search?in=records*");
  await page.unroute("**/api/search?in=documents*");
  await page.goBack();
  await expect(row("First record")).toBeVisible();
  await page.keyboard.press("Control+k");
  // An ID, whole, is first; Enter opens it as a step that Back takes back.
  await everything.fill("R2");
  await expect(chosen).toContainText("Second record");
  await page.keyboard.press("Enter");
  await expect(opened("Second record")).toBeVisible();
  await page.goBack();
  await expect(opened("Second record")).toHaveCount(0);
  // Tab looks in one kind, and nothing found offers a record of that name.
  await page.keyboard.press("Control+k");
  await expect(chosen).toContainText("Second record");
  await page.keyboard.type("com");
  await page.keyboard.press("Tab");
  await page.keyboard.type("dark");
  await expect(found.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // Asked for from Documents it is still a record of the plan.
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await expect(page).toHaveURL(/#view=documents/);
  await page.keyboard.press("Control+k");
  await everything.fill("Nowhere yet");
  await expect(chosen).toHaveText(/New record “Nowhere yet”/);
  await page.keyboard.press("Enter");
  // It stands in the line for a new one; what more there is to say, its own
  // page takes from there. A draft that came back opens in the form.
  await expect(page.getByLabel("What it is called")).toHaveValue("Nowhere yet");
  await page.getByRole("button", { name: "Add and go on" }).click();
  await page
    .getByRole("textbox", { name: "what it is", exact: true })
    .press("Escape");
  await draftInForm(
    page,
    app.service,
    /record=plan:([^&]+)/.exec(page.url())[1],
  );
  await expect(page.getByLabel("Short title")).toHaveValue("Nowhere yet");
  await expect(page).toHaveURL(/#view=plan&.*edit=1/);
  await page.getByLabel("Short title").fill("Nowhere yet, but soon");
  // Opening something else leaves the form as a click does: kept as a draft.
  await expect(page.getByText("Draft kept", { exact: true })).toBeVisible();
  await page.keyboard.press("Control+k");
  await everything.fill("R1");
  await page.keyboard.press("Enter");
  await expect(opened("First record")).toBeVisible();
  await expect(page.getByLabel("Short title")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Discard recovered draft", exact: true })
    .click();
  // Addresses from before there were places lead to the right one.
  const shown = async (hash, seen) => {
    await page.evaluate((to) => {
      location.hash = to;
    }, hash);
    await expect(seen).toBeVisible();
  };
  await shown(
    "view=design-graph",
    page.getByRole("region", { name: "Map of the plan", exact: true }),
  );
  await shown(
    "view=code-graph",
    page.getByRole("region", { name: "Code graph", exact: true }),
  );
  await shown(
    "view=overview",
    page.getByRole("heading", { level: 1, name: "Home" }),
  );
  await shown("view=architecture&record=plan:R1", opened("First record"));
  // Leaving while a record is being saved waits for the answer: one record,
  // no draft of it, and whoever went on stays where they went.
  const link = (name) => page.getByRole("link", { name, exact: true });
  const heading = (name) => page.getByRole("heading", { level: 1, name });
  const form = page.getByLabel("Short title");
  const draftLeft = page.getByRole("button", {
    name: "Discard recovered draft",
    exact: true,
  });
  const holdSave = async (refusal) => {
    const asked = Promise.withResolvers(),
      answer = Promise.withResolvers();
    await interceptFirst(page, "**/api/architecture/plan", async (route) => {
      asked.resolve();
      await answer.promise;
      await (refusal
        ? route.fulfill({ status: 500, json: { error: refusal } })
        : route.continue());
    });
    return { asked: asked.promise, answer: answer.resolve };
  };
  const newRecord = async (title) => {
    await draftInForm(page, app.service, "", { title: `To be ${title}` });
    await form.fill(title);
  };
  const save = page.getByRole("button", { name: /^Save planning/ });
  await shown("view=home", heading("Home"));
  await link("Plan").click();
  await filter.fill("");
  await newRecord("Saved once");
  // Pressing the place one is in leaves an open form alone.
  await link("Plan").click();
  await expect(form).toHaveValue("Saved once");
  let saving = await holdSave();
  await save.click();
  await saving.asked;
  await page.goBack();
  await link("Plan").click();
  await expect(page).toHaveURL(/#view=plan$/);
  // Until then its text is not offered as a draft: it would be saved twice.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  assert.equal(await form.count(), 1);
  assert.equal(await draftLeft.count(), 0);
  saving.answer();
  await expect(form).toHaveCount(0);
  await expect(row("Saved once")).toHaveCount(1);
  await expect(draftLeft).toHaveCount(0);
  // A refusal is heard where the person is by then; the text is still there.
  await newRecord("Refused once");
  saving = await holdSave("The disk is full.");
  await save.click();
  await saving.asked;
  await link("Home").click();
  saving.answer();
  await expect(
    page.getByRole("alert").filter({ hasText: "The disk is full." }),
  ).toContainText("Refused once");
  await expect(heading("Home")).toBeVisible();
  await page.getByRole("button", { name: "Go to it", exact: true }).click();
  await expect(form).toHaveValue("Refused once");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await draftLeft.click();
  await openMap(page);
  // On a phone the record takes the map's place: the focus goes into it, and
  // Escape back to where it came from.
  const slate = page
    .getByRole("group", { name: "The plan by its groups" })
    .getByRole("link", { name: /^First record,/ });
  await page.setViewportSize({ width: 390, height: 844 });
  await slate.press("Enter");
  await expect(opened("First record")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(slate).toBeFocused();
  await page.setViewportSize({ width: 1500, height: 1050 });
  // Tab reaches one record, also where the first group names none.
  await page.route("**/api/architecture/plan-map", async (route) => {
    const map = await (await route.fetch()).json();
    map.courses.unshift({ ...map.courses[0], id: "none", slates: [] });
    await route.fulfill({ json: map });
  });
  await page.reload();
  await expect(page.locator('[data-slate][tabindex="0"]')).toHaveCount(1);
  // Of a group that names none the way goes on in the list.
  await expect(
    page.getByRole("link", { name: "in the list", exact: true }),
  ).toHaveAttribute("href", "#view=plan");
  await page.unroute("**/api/architecture/plan-map");
  // A late answer calls nobody back to the map.
  await page.getByRole("button", { name: "Add module", exact: true }).click();
  await page.getByLabel("What it is called").fill("Added from the map");
  saving = await holdSave();
  await page.keyboard.press("Enter");
  await saving.asked;
  await page.goBack();
  await expect(page.getByRole("button", { name: "Map" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await link("Plan").click();
  await expect(page).toHaveURL(/#view=plan$/);
  // Nor does it close what was opened meanwhile.
  await row("First record").click();
  await expect(opened("First record")).toBeVisible();
  saving.answer();
  await expect(row("Added from the map")).toHaveCount(1);
  await expect(opened("First record")).toBeVisible();
  await expect(page).toHaveURL(/#view=plan&record=plan:R1$/);
  await expect(
    page.getByRole("region", { name: "Map of the plan", exact: true }),
  ).toHaveCount(0);
  // Nor whoever only opened a row beside the line, and went nowhere.
  await openMap(page);
  await page.getByRole("button", { name: "Add module", exact: true }).click();
  await page.getByLabel("What it is called").fill("Added beside a row");
  saving = await holdSave();
  await page.keyboard.press("Enter");
  await saving.asked;
  await row("Second record").click();
  await expect(opened("Second record")).toBeVisible();
  saving.answer();
  await expect(row("Added beside a row")).toHaveCount(1);
  await expect(opened("Second record")).toBeVisible();
  await expect(page).toHaveURL(/#view=plan&record=plan:R2$/);
  await row("First record").click();
  await expect(opened("First record")).toBeVisible();
  // Back drops a record that waits for an open form to close.
  await changePlanVersion({
    root,
    action: "start",
    id: "v1",
    items: [{ item: "R2" }],
  });
  await draftInForm(page, app.service, "R1");
  await expect(form).toHaveValue("First record");
  await expect(page).toHaveURL(/#view=plan&record=plan:R1&edit=1$/);
  await link("Home").click();
  await page
    .getByRole("region", { name: "Next to build" })
    .getByRole("link", { name: /Second record/ })
    .click();
  await expect(form).toHaveValue("First record");
  await expect(page).toHaveURL(/#view=plan&record=plan:R2$/);
  await page.goBack();
  await expect(page).toHaveURL(/#view=home$/);
  await page.goBack();
  await expect(page).toHaveURL(/#view=plan&record=plan:R1&edit=1$/);
  await expect(form).toHaveValue("First record");
  await page.goBack();
  await expect(page).toHaveURL(/#view=plan&record=plan:R1$/);
  await expect(form).toHaveCount(0);
  await expect(opened("First record")).toBeVisible();
  await expect(opened("Second record")).toHaveCount(0);

  // Anywhere, in any order: the address, the heading, the rail, the title
  // and what is shown speak of the same place.
  const content = {
    Home: page.getByRole("heading", { name: "Next to build", exact: true }),
    Plan: page.getByRole("group", { name: "Views of the plan" }),
    Documents: page.getByRole("heading", { name: "No documents yet" }),
    Designs: page.getByRole("navigation", { name: "Design files" }),
    Code: page.getByRole("region", { name: "Code graph", exact: true }),
  };
  const keys = {
    Home: "h",
    Plan: "p",
    Documents: "d",
    Designs: "e",
    Code: "c",
  };
  const names = Object.keys(content);
  await link("Home").click();
  await expect(content.Home).toBeVisible();
  // What the browser's history holds from here, and where in it one is.
  let trail = ["Home"],
    at = 0,
    dice = 20261225;
  const roll = (n) => (dice = (dice * 48271) % 2147483647) % n;
  for (let step = 0; step < 60; step++) {
    const move = roll(4);
    if (move === 0 && at > 0) {
      at--;
      await page.goBack();
    } else if (move === 1 && at < trail.length - 1) {
      at++;
      await page.goForward();
    } else {
      const to = names[roll(names.length)];
      if (to === trail[at]) continue;
      if (move === 2) {
        await page.keyboard.press("g");
        await page.keyboard.press(keys[to]);
      } else await link(to).click();
      trail = [...trail.slice(0, ++at), to];
    }
    const name = trail[at];
    await expect(heading(name)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`#view=${name.toLowerCase()}`));
    await expect(page).toHaveTitle(new RegExp(`^${name} · `));
    await expect(page.locator(".rail-places [aria-current]")).toHaveText(name);
    for (const other of names)
      await expect(content[other]).toBeVisible({ visible: other === name });
  }
  // An address opens its record in a new tab; the session token stays out of
  // the address and of every step back.
  const linked = await context.newPage();
  await linked.goto(app.url + "&view=plan&record=plan:R2");
  await expect(
    linked.getByRole("heading", { level: 2, name: "Second record" }),
  ).toBeVisible();
  assert.ok(!linked.url().includes("token"));
  await linked.getByRole("link", { name: "Home", exact: true }).click();
  await linked.goBack();
  await expect(linked).toHaveURL(/#view=plan&record=plan:R2$/);
  // The list of keys, for who asks.
  await linked.keyboard.press("?");
  await expect(linked.getByRole("dialog", { name: "Keys" })).toContainText(
    "Go to Plan",
  );
  await linked.keyboard.press("Escape");
  await expect(linked.getByRole("dialog")).toHaveCount(0);
  // A tab without a session says how to get in, and the printed address
  // opened in it does so, leaving no token behind.
  const alone = await context.newPage();
  await alone.goto(new URL(app.url).origin + "/#view=plan");
  await expect(
    alone.getByRole("heading", { name: "This Studio session has ended" }),
  ).toBeVisible();
  await alone.evaluate((address) => location.assign(address), app.url);
  await expect(
    alone.getByRole("heading", { level: 1, name: "Plan" }),
  ).toBeVisible();
  await expect(alone).toHaveURL(/\/#view=plan$/);
  // The theme chosen in the other tab is this one's from its first picture.
  await expect(alone.locator("html")).toHaveAttribute("data-theme", "dark");
  // An address that names no session leaves the tab the one it has. That of
  // another start of Studio is told of, and does not stay in the address.
  // Its own connection, made after that, does not take the message away.
  let connect;
  const connecting = new Promise((r) => (connect = r));
  await alone.route("**/api/project", async (route) => {
    await connecting;
    await route.continue();
  });
  await alone.goto(new URL(app.url).origin + "/?again#token=");
  await expect(
    alone.getByRole("heading", { level: 1, name: "Plan" }),
  ).toBeVisible();
  await alone.evaluate(() => (location.hash = "#token=another"));
  const connected = alone.waitForResponse("**/api/project");
  connect();
  await (await connected).finished();
  await expect(
    alone.getByText(/^Studio is open under a new address\./),
  ).toBeVisible();
  assert.ok(!alone.url().includes("token"), alone.url());
  // What was typed is of its project: another one, started at the same address,
  // sees nothing of it, and the same one has it again.
  const port = Number(new URL(app.url).port);
  // Its plan gave the folder an ID meanwhile: Studio knows it from its start.
  await app.close();
  app = await startStudio({ path: root, port });
  const typing = await context.newPage();
  const words = typing.getByLabel("Your question");
  const ask = async () => {
    await typing.getByRole("button", { name: "Say something" }).first().click();
    await typing.getByRole("button", { name: "A question" }).click();
  };
  await typing.goto(app.url);
  await ask();
  await typing.getByLabel("Who are you?").fill("Ivy");
  await typing.getByRole("button", { name: "That’s me" }).click();
  await words.fill("Which harbour is it?");
  await typing.keyboard.press("Escape");
  const into = async (path, before) => {
    await app.close();
    await before?.();
    app = await startStudio({ path, port });
    await typing.goto(app.url);
    await typing.getByRole("button", { name: "Start here again" }).click();
  };
  const asksFor = async (typed) => {
    await ask();
    await expect(words).toHaveValue(typed);
    await typing.keyboard.press("Escape");
  };
  await typing.goto(
    new URL("/#view=plan&show=questions&question=Q7", app.url).href,
  );
  await typing.getByRole("link", { name: "Home", exact: true }).click();
  await into(other);
  await asksFor("");
  // Nor do its steps lead back into the first one.
  const strange = [];
  typing.on("request", (request) => {
    if (request.url().includes("Q7")) strange.push(request.url());
  });
  await typing.getByRole("link", { name: "Documents", exact: true }).click();
  for (let step = 0; step < 3; step++) {
    await typing.goBack();
    await expect(typing).toHaveURL(/#view=home$/);
  }
  assert.deepEqual(strange, []);
  await into(root);
  await asksFor("Which harbour is it?");
  // Another project put in the same place is another one.
  await into(root, async () => {
    await rm(root, { recursive: true });
    await mkdir(root);
    await initializeWorkspace(root);
  });
  await asksFor("");
  console.log(
    "Architecture navigation: unfinished form and pending save survive editor/planner switches using a held request handshake; Back, Forward, addresses, filter and keys.",
  );
} finally {
  release?.();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
  await rm(other, { recursive: true, force: true });
}
