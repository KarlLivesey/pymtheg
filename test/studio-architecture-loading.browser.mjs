// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { startStudio } from "../dist/studio/server.js";
import { switchedRoute, tryAgain } from "./browser-intercept.ts";
import { newPlanItem } from "../dist/architecture/planning.js";
import { browserEvidence } from "./browser-evidence.ts";
import * as studio from "../dist/studio/service.js";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-architecture-loading-"));
let app, browser, release;
try {
  app = await startStudio({ path: root });
  const first = await studio.savePlanItem(
    app.service,
    "",
    { ...newPlanItem("R1"), title: "Visible architecture" },
    "Initial",
    new AbortController().signal,
  );
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(0);
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let requested;
  const arrived = new Promise((resolve) => {
    requested = resolve;
  });
  // The overview request, with or without its query (`summary=1`).
  await page.route(
    (url) => url.pathname === "/api/architecture",
    async (route) => {
      requested();
      await gate;
      await route.continue();
    },
  );
  await page.goto(app.url + "&view=editor");
  await arrived;
  const architecture = page.getByRole("link", {
    name: "Documents",
    exact: true,
  });
  await architecture.click();
  await architecture.click();
  await expect(architecture).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByText("Reading the documents…", { exact: true }),
  ).toBeVisible();
  const button = page.getByRole("button", { name: "More", exact: true });
  await button.hover();
  await page.mouse.down();
  // A pressed button gives way a little; from here on it stays.
  const before = await button.boundingBox();
  assert.ok(before);
  release();
  await expect(
    page.getByText("Reading the documents…", { exact: true }),
  ).toHaveCount(0);
  const after = await button.boundingBox();
  assert.deepEqual(
    after,
    before,
    "Primary action must not move when the architecture response arrives",
  );
  await page.mouse.up();
  await page.getByRole("menuitem", { name: "Add documents" }).click();
  await expect(
    page.getByRole("heading", { name: "Which files?" }),
  ).toBeVisible();
  await page.screenshot({
    path: browserEvidence("product-audit/architecture-loading-click.png"),
    fullPage: true,
  });
  // While a form is open no empty place offers anything: its button would
  // close that, or do nothing. Closed, the focus is back.
  const offers = page.locator(".empty-state button").filter({ visible: true });
  const view = (name) => page.getByRole("button", { name, exact: true });
  await expect(offers).toHaveCount(0);
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(offers).toHaveCount(0);
  // Nor does anything begin once the form is closed that was asked for before:
  // it is said why not.
  const why = page.getByText(
    "First add the documents you chose, or cancel that.",
  );
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("New record");
  await page
    .getByRole("option", { name: /^New record/ })
    .first()
    .click();
  await expect(why.filter({ visible: true }).first()).toBeVisible();
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await view("Cancel").press("Enter");
  await expect(page.getByLabel("What it is called")).toHaveCount(0);
  await expect(offers).toHaveText(["Add documents"]);
  await expect(offers).toBeFocused();
  // Home of a version without records leads to the first one.
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await view("Versions").click();
  await offers.press("Enter");
  await page.keyboard.type("v1");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Version 1", exact: true }),
  ).toBeFocused();
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await page.locator(".home-none button").press("Enter");
  await expect(page.getByLabel("What it is called")).toBeFocused();
  // The first thing after a start: Home leads to the form that finishes a
  // version, which was not read before.
  await changePlanVersion({
    root,
    action: "plan",
    items: [{ item: "R1", title: "Left out" }],
  });
  await changePlanVersion({ root, action: "drop", item: "R1", reason: "No" });
  await page.goto("about:blank");
  await page.goto(`${app.url}&view=home`);
  await page.getByRole("button", { name: "Finish the version" }).press("Enter");
  await expect(page.getByLabel("Next version name")).toBeFocused();
  // Studio answers, but cannot open the project: it is said why, and nothing
  // can be written in a design before that is read.
  const settings = join(root, ".pymtheg/settings.json"),
    healthy = await readFile(settings, "utf8");
  await writeFile(settings, '{\n  "version": 1,\n');
  await page.goto("about:blank");
  await page.goto(`${app.url}&view=designs`);
  const refused = page.locator("main .empty-state");
  await expect(refused).toContainText("Studio could not open the project");
  await expect(refused).toContainText(
    ".pymtheg/settings.json is not valid JSON at line 3",
  );
  // Once: neither the lower edge nor any place says more of it.
  await expect(page.getByText("not valid JSON")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "Try again" }).filter({ visible: true }),
  ).toHaveCount(1);
  await expect(page.locator(".cm-content")).toHaveCount(0);
  // It also tries again by itself, so the next answer waits for the press.
  let letGo;
  const pressed = new Promise((resolve) => (letGo = resolve));
  await page.route("**/api/project", async (route) => {
    await pressed;
    await route.continue().catch(() => {});
  });
  await writeFile(settings, healthy);
  await refused.getByRole("button", { name: "Try again" }).click();
  // The button goes: the focus stays with the page.
  await expect(page.locator(".main-workspace")).toBeFocused();
  letGo();
  await expect(refused).toHaveCount(0);
  await page.unroute("**/api/project");
  await page.goto("about:blank");
  await page.goto(`${app.url}&view=home`);
  await expect(page.locator(".home-none")).toBeVisible();
  // Studio gives no sign of life for a minute, as after a sleep: what was asked
  // has an end, and is asked again by itself.
  const quiet = await browser.newPage(),
    unanswered = Promise.withResolvers();
  await quiet.clock.install();
  let hasAsked = false;
  await quiet.route("**/api/architecture/plan-list?*", async (route) => {
    if (hasAsked) return route.continue();
    hasAsked = true;
    unanswered.resolve();
  });
  await quiet.goto(`${app.url}&view=plan`);
  await unanswered.promise;
  await expect(quiet.locator(".plan-row")).toHaveCount(0);
  await quiet.clock.fastForward(61_000);
  await quiet.clock.runFor(5_000);
  await expect(quiet.locator(".plan-row")).not.toHaveCount(0);
  await quiet.close();
  // One that only takes long is there: its signs of life count while its first
  // answer is waited for, and nothing is asked twice.
  const slow = await browser.newPage();
  await slow.clock.install();
  await slow.addInitScript(() => {
    const { fetch } = window;
    window.fetch = async (path, options) =>
      path === "/api/events"
        ? new Response(
            new ReadableStream({
              start(events) {
                window.sign = (kind) =>
                  events.enqueue(
                    new TextEncoder().encode(JSON.stringify({ kind }) + "\n"),
                  );
                window.sign("connected");
              },
            }),
          )
        : fetch(path, options);
  });
  let asks = 0;
  const projectAsked = Promise.withResolvers(),
    mayAnswer = Promise.withResolvers();
  await slow.route("**/api/project", async (route) => {
    asks++;
    projectAsked.resolve();
    await mayAnswer.promise;
    await route.continue();
  });
  await slow.goto(`${app.url}&view=plan`);
  await projectAsked.promise;
  for (let i = 0; i < 4; i++) {
    await slow.clock.fastForward(40_000);
    await slow.evaluate(() => window.sign("heartbeat"));
  }
  await expect(slow.getByText(/does not answer/)).toHaveCount(0);
  mayAnswer.resolve();
  await expect(slow.locator(".plan-row")).not.toHaveCount(0);
  assert.equal(asks, 1);
  await slow.close();
  // Studio is ended: a place that was not read yet says so, also one whose part
  // of the page was never shown. Nobody is told to load the page again.
  const port = Number(new URL(app.url).port);
  await app.close();
  app = undefined;
  await expect(page.locator(".connection")).toHaveText("Offline");
  const away = page
    .getByRole("heading", { name: "Studio does not answer" })
    .filter({ visible: true });
  await page.getByRole("link", { name: "Code", exact: true }).click();
  await expect(away).toHaveCount(1);
  await page.getByRole("link", { name: "Designs", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "No designs yet" }),
  ).toBeVisible();
  await expect(page.getByText(/then reload/)).toHaveCount(0);
  // Started again, it has another key: nothing here can reach it, so nothing
  // is offered but what one can do.
  app = await startStudio({ path: root, port });
  await page.getByRole("link", { name: "Code", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Studio was started again" }),
  ).toBeVisible();
  await expect(page.locator(".main-workspace button:visible")).toHaveCount(0);
  // The plan cannot be read: that is said once, in its place, with the way to
  // try again. What was read before stays, and says that it is from before.
  const unread = await switchedRoute(
    page,
    /\/api\/architecture(\/plan-list)?(\?|$)/,
    (route) => route.fulfill({ status: 500, json: { error: "Not now" } }),
  );
  unread.on();
  await page.goto("about:blank");
  await page.goto(`${app.url}&view=plan`);
  const said = page.getByRole("alert").filter({ visible: true }),
    lines = page.locator(".plan-row");
  await expect(said).toHaveText(/^The plan could not be read: Not now/);
  await tryAgain(page, [unread], () =>
    said.getByRole("button", { name: "Try again" }).click(),
  );
  await expect(lines).not.toHaveCount(0);
  await expect(said).toHaveCount(0);
  unread.on();
  await changePlanVersion({
    root,
    action: "plan",
    items: [{ item: "R9", title: "Planned meanwhile" }],
  });
  await expect(said).toContainText(
    "The plan could not be read again, and this is from before.",
  );
  await expect(lines).not.toHaveCount(0);
  await tryAgain(page, [unread], () =>
    said.getByRole("button", { name: "Try again" }).press("Enter"),
  );
  await expect(lines.filter({ hasText: "Planned meanwhile" })).toHaveCount(1);
  await expect(said).toHaveCount(0);
  await expect(page.getByRole("main")).toBeFocused();
  // Who asked for an earlier version asks for that one again, and does not get
  // the plan of today in its place.
  unread.on();
  await page.evaluate((rev) => {
    location.hash = `#view=plan&rev=${rev}`;
  }, first.id);
  await expect(said).toContainText(
    "That version of the plan could not be read",
  );
  await tryAgain(page, [unread], () =>
    said.getByRole("button", { name: "Try again" }).click(),
  );
  await expect(page.locator(".past-band")).toBeVisible();
  await expect(said).toHaveCount(0);
  await page
    .getByRole("button", { name: "Back to the current version" })
    .click();
  // A view that fails itself tells it for the plan too.
  const versions = await switchedRoute(
    page,
    /\/api\/plan-(versions|changes)/,
    (route) => route.fulfill({ status: 500, json: { error: "Not now" } }),
  );
  await expect(lines).not.toHaveCount(0);
  unread.on();
  versions.on();
  await view("Versions").click();
  await expect(said).toHaveCount(1);
  await changePlanVersion({
    root,
    action: "plan",
    items: [{ item: "R9", title: "Planned again" }],
  });
  await expect(said).toHaveCount(1);
  await expect(said).toContainText("Not now");
  await tryAgain(page, [unread, versions], () =>
    said.getByRole("button").click(),
  );
  await expect(said).toHaveCount(0);
  // On a phone a record stands over the list: it says that it is from before.
  await view("List").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await lines.filter({ hasText: "Planned again" }).click();
  const record = page.locator(".architecture-detail");
  await expect(record).toContainText("Planned again");
  const overview = await switchedRoute(page, /\/api\/architecture\?/, (route) =>
    route.fulfill({ status: 500, json: { error: "Not now" } }),
  );
  overview.on();
  await changePlanVersion({
    root,
    action: "plan",
    items: [{ item: "R9", title: "Planned at last" }],
  });
  await expect(said).toContainText("this is from before");
  await expect(said).toHaveCount(1);
  await tryAgain(page, [overview], () =>
    said.getByRole("button", { name: "Try again" }).click(),
  );
  await expect(record).toContainText("Planned at last");
  await expect(said).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 1000 });
  // Where a form is open over the place for it, the top of the page tells it.
  unread.on();
  await page.goto("about:blank");
  await page.goto(`${app.url}&view=documents`);
  await expect(said).toHaveText(/^The documents could not be read: Not now/);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add documents" }).click();
  await expect(said).toHaveCount(1);
  await expect(said).toContainText("Not now");
  console.log(
    "A held architecture response cannot move the primary action or swallow a click started during loading.",
  );
} finally {
  release?.();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
