// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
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
  await page.goto(app.url + "&view=editor");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: "New record", exact: true }).click();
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
  await expect(
    page.getByText("Draft saved for recovery", { exact: true }),
  ).toBeVisible();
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
  await page.goBack();
  await expect(opened("Second record")).toHaveCount(0);
  // With a record open the list leads: it follows the arrow keys, as one
  // step for Back. Enter goes into it, Escape out of it and then closes it.
  await row("First record").click();
  await expect(opened("First record")).toBeVisible();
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
  await page.keyboard.type("first g h");
  await expect(page).toHaveURL(/#view=plan&q=first\+g\+h$/);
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
  await page.route("**/api/search?in=documents*", (route) =>
    route.fulfill({
      json: {
        items: [{ path: "notes.md", name: "Q9 in a note", text: "" }],
        more: false,
      },
    }),
  );
  // The page's clock stands still: how long an answer takes counts below.
  await page.clock.install();
  await page.clock.pauseAt(new Date("2100-01-01"));
  await everything.fill("Q9");
  await page.keyboard.press("Enter");
  await expect(line("Q9 in a note notes.md")).toBeVisible();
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
  await everything.fill("in a note");
  await page.keyboard.press("Enter");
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
  await expect(page.getByLabel("Short title")).toHaveValue("Nowhere yet");
  await expect(page).toHaveURL(/#view=plan&.*edit=1/);
  await page.getByLabel("Short title").fill("Nowhere yet, but soon");
  // Opening something else leaves the form as a click does: kept as a draft.
  await expect(
    page.getByText("Draft saved for recovery", { exact: true }),
  ).toBeVisible();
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
    page.getByRole("region", { name: "Design graph", exact: true }),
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
  // A link opens its record in a new tab; the session token stays out of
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
  console.log(
    "Architecture navigation: unfinished form and pending save survive editor/planner switches using a held request handshake; Back, Forward, addresses, filter and keys.",
  );
} finally {
  release?.();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
