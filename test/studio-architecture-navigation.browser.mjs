// SPDX-License-Identifier: MIT
// The ways through the plan: Back, Forward and addresses, the list by its keys,
// the search over everything, and saves that are answered late. From place to
// place, tab to tab and project to project: studio-place-to-place.
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import * as studio from "../dist/studio/service.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { draftInForm } from "./browser-new-record.ts";
import assert from "node:assert/strict";
import { interceptFirst } from "./browser-intercept.ts";
import { findHere, openList, openMap } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-arch-navigation-"));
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
  await page.getByRole("button", { name: "Discard", exact: true }).click();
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
  // On a phone, where the record had the list's place, it is the same.
  const wide = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await row("Second record").click();
  await expect(opened("Second record")).toBeVisible();
  await page.goBack();
  await expect(row("Second record")).toBeFocused();
  // Back in another place what had it is not there: the page has it then.
  for (const name of ["Home", "Plan"])
    await page.getByRole("link", { name, exact: true }).click();
  await row("Second record").focus();
  await page.goBack();
  await expect(page.locator(".main-workspace")).toBeFocused();
  await page.goForward();
  await page.setViewportSize(wide);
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
  // Without dragging: as wide as it can be, and as it was.
  const widest = await divider.getAttribute("aria-valuemax");
  await divider.click();
  await expect(divider).toHaveAttribute("aria-valuenow", widest);
  await divider.click();
  await expect(divider).toHaveAttribute("aria-valuenow", String(width + 24));
  await expect(opened("Second record")).toBeVisible();
  await row("Second record").focus();
  await page.keyboard.press("Escape");
  await expect(opened("Second record")).toHaveCount(0);
  await expect(row("Second record")).toBeFocused();
  // A filter is part of the address, but no step of its own.
  const before = await steps();
  await page.keyboard.press("/");
  const filter = findHere(page);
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
  // The records of a large plan are found before it is known how they stand:
  // the lines say nothing of it then, and say it where they are once it is.
  let tell;
  const isKnown = new Promise((r) => (tell = r));
  await page.route("**/api/search?in=records*", async (route) => {
    const isNamed = new URL(route.request().url()).searchParams.has("id");
    if (isNamed) await isKnown;
    const response = await route.fetch(),
      json = await response.json();
    if (!isNamed) {
      json.isStateToCome = true;
      for (const one of json.items) one.status = "";
    }
    await route.fulfill({ response, json }).catch(() => {});
  });
  await everything.fill("second recor");
  const stands = line(/Second record/).locator(".search-where");
  await expect(stands).toHaveText("");
  tell();
  await expect(stands).toHaveText("to build");
  assert.match(await chosen.textContent(), /Second record/);
  await page.unroute("**/api/search?in=records*");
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
  await page.getByRole("button", { name: "Discard", exact: true }).click();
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
    name: "Discard",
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
  await changePlanVersion({
    root,
    action: "start",
    id: "v1",
    items: [{ item: "R2" }],
  });
  // The open version does not have it: a component too is offered what one
  // gets, and what was done says no other word than the record.
  const kindOf = page.getByLabel("Kind", { exact: true }),
    status = page.getByRole("button", { name: "Change status" }),
    offered = (name) => page.getByRole("menuitemradio", { name, exact: true });
  await row("Added beside a row").click();
  await expect(opened("Added beside a row")).toBeVisible();
  await kindOf.selectOption("component");
  await expect(page.getByText(/^Changed the kind of /)).toBeVisible();
  await status.click();
  await offered("accepted").click();
  const changed = page.getByText(/^Changed the status of /);
  await expect(changed).toBeVisible();
  await expect(page.locator(".record-state")).toContainText("accepted");
  await status.click();
  await expect(offered("to build")).toHaveCount(0);
  await offered("not planned yet").click();
  await expect(page.locator(".record-state")).toContainText("not planned yet");
  await expect(changed.last()).not.toContainText("to build");
  // Back drops a record that waits for an open form to close.
  await row("First record").click();
  await expect(opened("First record")).toBeVisible();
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
  // What needs it by way of another is told apart, and how that stands is read
  // for whoever looks.
  await changePlanVersion({
    root,
    action: "plan",
    items: [
      { item: "F1", title: "On the first", to: "R1" },
      { item: "F2", title: "On that one", to: "F1" },
    ].map(({ to, ...item }) => ({
      ...item,
      connections: [{ kind: "depends-on", to }],
    })),
  });
  await page.goto("about:blank");
  await page.goto(`${app.url}&view=plan&record=plan:R1`);
  const needed = page.getByRole("region", { name: "Needed by" }),
    further = page.locator(".needed-further");
  await expect(needed.getByRole("listitem")).toHaveCount(1);
  await expect(needed).toContainText("On the first");
  await expect(further.getByRole("listitem")).toHaveCount(0);
  await further.getByText("Needed further on 1").click();
  await expect(further.getByRole("listitem")).toContainText("On that one");
  await expect(further.locator(".state-mark")).toHaveCount(1);
  // What is open follows the plan. One answer on the way that is lost is asked
  // for again: the record does not stay as it was.
  const noted = (item, note) =>
      changePlanVersion({ root, action: "plan", items: [{ item, note }] }),
    record = page.locator(".architecture-detail");
  await interceptFirst(page, /entities\?.*id=plan%3AR1$/, (route) =>
    route.abort(),
  );
  await noted("R1", "Said since.");
  await expect(record).toContainText("Said since.");
  // Nor does one that is pressed once the newer plan is there, before the page
  // has drawn it, open as it was: this press comes right behind the answer.
  await page.evaluate(() => {
    const { json } = Response.prototype,
      behind = new MessageChannel();
    behind.port1.onmessage = () =>
      [...document.querySelectorAll(".plan-row")]
        .find((row) => row.textContent.includes("Second record"))
        .click();
    Response.prototype.json = async function () {
      const value = await json.call(this);
      if (this.url.includes("/api/architecture?summary=1")) {
        Response.prototype.json = json;
        behind.port2.postMessage(0);
      }
      return value;
    };
  });
  await noted("R2", "Said of the second.");
  await expect(opened("Second record")).toBeVisible();
  await expect(record).toContainText("Said of the second.");
  console.log(
    "Architecture navigation: unfinished form and pending save survive editor/planner switches using a held request handshake; Back, Forward, addresses, filter and keys.",
  );
} finally {
  release?.();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
