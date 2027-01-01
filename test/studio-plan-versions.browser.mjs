// SPDX-License-Identifier: MIT
// Studio plan versions panel: progress, built from code links, carry and drop
// with a reason, finish, adding records, drift, and Home beside it. A new
// record in a version is studio-new-record, the code of a record is in
// studio-record-code, document planning and gates in the architecture import
// journey.
import { browserExecutable, browserType } from "./browser-launch.ts";
import { switchedRoute, tryAgain } from "./browser-intercept.ts";
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { wcag } from "./accessibility.ts";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { setupProject } from "../dist/project/setup.js";
import { startStudio } from "../dist/studio/server.js";
import { storagePath } from "../dist/storage/local.js";
import {
  createCodeLinks,
  createRequirement,
} from "../dist/architecture/code-links.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import {
  answerQuestion,
  askQuestion,
} from "../dist/architecture/questions-change.js";

const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-plan-versions-ui-"));
let app, browser, context;
try {
  const { signal } = new AbortController();
  await setupProject(root, "Plan versions UI", false, signal, {
    trust: "source-only",
  });
  await writeFile(
    join(root, "app.ts"),
    "export function start(n: number) { return n + 1; }\nexport function total() { return start(1); }\n",
  );
  const options = { root };
  await createRequirement({ ...options, id: "R1", title: "Start" });
  await createRequirement({ ...options, id: "R2", title: "Total" });
  await createCodeLinks({
    ...options,
    links: [
      { record: "R1", selector: "start" },
      { record: "R2", selector: "total" },
    ],
  });
  await changePlanVersion({
    ...options,
    action: "start",
    id: "v1",
    items: [{ item: "R1", group: "core" }, { item: "R2" }],
  });
  // R2 is planned after its link, so it is to build until its code changes.
  // Auto-sync keeps the code index current (its daemon leaves with Studio).
  process.env.PYMTHEG_AUTO_SYNC = "1";
  process.env.PYMTHEG_GRAPH_DAEMON_LINGER_MS = "0";
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const laptop = { width: 1024, height: 650 };
  context = await browser.newContext({ viewport: laptop });
  const page = await context.newPage();
  const noConnection = await switchedRoute(
    page,
    "**/api/plan-versions",
    (route) =>
      route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  // Studio opens on Home: what to build next, what is wrong and what changed,
  // each read by itself. One that cannot be read says so in its place, and the
  // others stay.
  const wrongList = (url) =>
    url.pathname === "/api/architecture/plan-list" &&
    url.searchParams.get("view") === "attention";
  const refused = "refused for this check";
  const attentionFails = await switchedRoute(page, wrongList, (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: refused }),
    }),
  );
  attentionFails.on();
  // Studio serves its page while its start-up design load runs: with the
  // design lock held elsewhere, the page and its Home show, the design's
  // parts waiting, and the design arrives once the lock is let go.
  await mkdir(join(root, ".pymtheg/design/documents"), { recursive: true });
  await writeFile(
    join(root, ".pymtheg/design/documents/held.md"),
    "# Held at start\n",
  );
  const { DatabaseSync } = await import("node:sqlite");
  const { designLockWaited } = await import(
    "../dist/architecture/design-lock.js"
  );
  const lock = new DatabaseSync(
    join(dirname(storagePath(root, "planning")), "design.lock"),
  );
  lock.exec("BEGIN IMMEDIATE");
  const home = page.getByRole("region", { name: "Home", exact: true });
  const next = home.getByRole("region", { name: "Next to build" });
  const wrong = home.getByRole("region", { name: "Needs attention" });
  try {
    app = await startStudio({ path: root, autoSync: true });
    await designLockWaited(root, (waiting) => waiting.polling > 0);
    await page.goto(app.url);
    await expect(
      page.getByRole("heading", { level: 1, name: "Home" }),
    ).toBeVisible();
    // Until it is known whether a question comes first, only its place is there.
    await expect(home.getByRole("status").first()).toBeVisible();
    await expect(next).toHaveCount(0);
  } finally {
    lock.exec("ROLLBACK");
    lock.close();
  }
  // The version on top as a roof: each record a slate that opens it.
  await expect(home).toContainText("Version 1 has 2 records to build.");
  const slates = home.getByRole("group", { name: "Version 1, by its groups" });
  await slates.getByRole("link", { name: "Start, to build" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(
    slates.getByRole("link", { name: "Total, to build" }),
  ).toBeFocused();
  await expect(next.getByRole("link")).toHaveText([/Start\s*R1/, /Total\s*R2/]);
  // The part scrolls, and not the window into nothing below it.
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollHeight - window.innerHeight,
    ),
    0,
  );
  await expect(wrong).toContainText(`Not read: ${refused}`);
  await expect(wrong.getByRole("status")).toHaveCount(0);
  await tryAgain(page, [attentionFails], () =>
    wrong.getByRole("button", { name: "Try again" }).click(),
  );
  await expect(next).toContainText("records do not say when they are done");
  await expect(wrong).toBeFocused();
  // Coming back one does not wait: what was read stands. Where it cannot be
  // read again, that is said once, for all of it.
  const homeRead = await switchedRoute(
    page,
    /\/api\/(overview|happened|architecture\/plan-list\?view=(next|attention))/,
    (route) => route.fulfill({ status: 500, json: { error: refused } }),
  );
  homeRead.on();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(home).toHaveCount(0);
  await page.getByRole("link", { name: "Home", exact: true }).click();
  const fromBefore = home.getByRole("alert");
  await expect(fromBefore).toHaveText(
    /^!How the project stands could not be read again, and this is from before\./,
  );
  await expect(home).toContainText("Version 1 has 2 records to build.");
  await expect(home.getByText(refused)).toHaveCount(1);
  await tryAgain(page, [homeRead], () =>
    fromBefore.getByRole("button", { name: /^Try again/ }).click(),
  );
  await expect(fromBefore).toHaveCount(0);
  await expect(next.getByRole("link")).toHaveCount(2);
  // Also where only what changed in the plan cannot be read again.
  const changesRead = await switchedRoute(
    page,
    "**/api/plan-changes?*",
    (route) => route.fulfill({ status: 500, json: { error: refused } }),
  );
  await expect(home.getByText("What changed in the plan")).toBeVisible();
  changesRead.on();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(fromBefore).toHaveCount(1);
  await tryAgain(page, [changesRead], () =>
    fromBefore.getByRole("button", { name: /^Try again/ }).click(),
  );
  await expect(fromBefore).toHaveCount(0);
  const audit = await new AxeBuilder({ page })
    .include('[aria-label="Home"]')
    .withTags(wcag)
    .analyze();
  assert.deepEqual(
    audit.violations.map((v) => v.id),
    [],
    "Home passes the automated accessibility scan",
  );
  // As many causes as records, and one of the records is in none that is
  // shown: the way to all of them stays.
  const line = (id, brief) => ({ id, name: id, brief, more: 0, resting: 1 });
  await page.route(wrongList, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        total: 3,
        causes: {
          lines: [
            line("plan:R1", "nobody has decided yet"),
            line("plan:R1", "“Total” changed"),
            line("plan:R2", "its code changed"),
          ],
          counts: { undecided: 1, changed: 1, differs: 1 },
        },
      },
    });
  });
  await page.reload();
  await expect(wrong.getByRole("link")).toHaveCount(3);
  await expect(wrong.getByRole("button", { name: "See all" })).toBeVisible();
  await page.unroute(wrongList);
  await page.reload();
  await expect(next).toContainText("records do not say when they are done");
  await expect(wrong.getByRole("button", { name: "See all" })).toHaveCount(0);
  // What happened, in numbers, in the time one asks for; a number pressed
  // shows its days.
  await expect(home.getByRole("region", { name: "Last 7 days" })).toContainText(
    "Nothing counted here happened in the last 7 days.",
  );
  await home.getByRole("link", { name: "All, day by day" }).click();
  const past = page.getByRole("region", { name: "What happened, day by day" }),
    numbers = past.getByRole("group", { name: /^Only these/ });
  await expect(numbers).toContainText(
    /0 records got their code 0 in the 7 days before/,
  );
  await past.getByRole("button", { name: "Today", exact: true }).click();
  await expect(numbers).toContainText(/0 records got their code 0 yesterday/);
  await expect(past).toContainText("Nothing counted here happened today.");
  // Before a clone was cut off nothing is known, and that is not none.
  await page.route("**/api/happened?*", (route) => {
    const bounds = new URL(route.request().url()).searchParams
      .get("bounds")
      .split(",");
    const nothing = { counts: bounds.map(() => 0), latest: [] };
    return route.fulfill({
      json: {
        since: bounds[0],
        built: { ...nothing, hasUndated: false },
        answered: nothing,
        changes: {
          ...nothing,
          branch: "main",
          counts: bounds.map((_, i) => (i > 5 ? 1 : 0)),
          knownFrom: bounds[6],
        },
      },
    });
  });
  await past.getByRole("button", { name: "7 days", exact: true }).click();
  await numbers.getByRole("button", { name: /2 changes to main/ }).click();
  const spoken = past.getByRole("figure").locator("li > .sr-only");
  await expect(spoken).toHaveText([
    ...Array(5).fill(/: not known$/),
    /^yesterday: 1$/,
    /^today: 1$/,
  ]);
  await page.unroute("**/api/happened?*");
  await past.getByRole("button", { name: "30 days", exact: true }).click();
  await numbers.getByRole("button", { name: /questions answered/ }).click();
  await expect(past.getByRole("figure")).toContainText(
    "Questions answered, by the day",
  );
  await past.getByRole("link", { name: "Home" }).click();
  await next
    .getByRole("button", { name: /do not say when they are done$/ })
    .click();
  await expect(page).toHaveURL(/show=attention.*without=check/);
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: "Versions", exact: true }).click();
  const panel = page.getByRole("region", { name: "Plan versions" });
  await expect(panel.getByLabel("Version progress")).toHaveText("0 of 2 done");
  // What to build next, in build order: nothing waits here, so both are
  // ready, in the version's order.
  await expect(
    panel.getByRole("list", { name: "Next to build" }).getByRole("listitem"),
  ).toHaveText([/Start\s*R1$/, /Total\s*R2$/]);
  await expect(panel).toContainText("None waits for another.");
  // Current work precedes the scope controls, even on a short screen.
  const ready = panel
    .getByRole("list", { name: "Next to build" })
    .getByRole("button", { name: "Start", exact: true });
  await expect(ready).toBeInViewport({ ratio: 1 });
  /** What is seldom needed is one press away, and stays open. */
  const openPart = (name) =>
    panel.locator("summary").filter({ hasText: name }).press("Enter");
  await page.setViewportSize({ width: 1920, height: 1080 });
  const nextName = panel.getByLabel("Next version name");
  const finishIt = panel.getByRole("button", { name: "Finish this version" });
  await finishIt.click();
  await expect(nextName).toBeFocused();
  await panel.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(finishIt).toBeFocused();
  await finishIt.press("Enter");
  await nextName.fill("v2");
  await ready.press("Enter");
  await expect(
    page.getByRole("heading", { level: 2, name: "Start", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Versions", exact: true }).click();
  await expect(panel.getByLabel("Version progress")).toBeVisible();
  await expect(nextName).toHaveValue("v2");
  // A record file broken outside Studio: the plan stays, as it was last read,
  // and that is said first of all. What is typed is kept and can be saved once
  // the bytes are back, though the design did not change.
  const recordFile = join(root, ".pymtheg/design/plan/records/R1.json");
  const recordBytes = await readFile(recordFile);
  await writeFile(recordFile, "{ unfinished");
  const old = page.locator(".notices > .first");
  await expect(old).toContainText("You see the plan as it was last read.");
  await expect(nextName).toHaveValue("v2");
  const finishing = panel.getByRole("button", {
    name: "Finish v1, start v2",
  });
  await expect(finishing).toHaveAttribute(
    "title",
    /R1\.json is not valid JSON/,
  );
  await writeFile(recordFile, recordBytes);
  await expect(old).toHaveCount(0);
  await expect(finishing).not.toHaveAttribute("aria-disabled");
  const items = panel.getByRole("table", { name: "Planned records" });
  await openPart("Its records");
  await expect(items.getByRole("row", { name: /R1 Start/ })).toContainText(
    "start in app.ts unchanged",
  );
  // Linked before it was planned: to build until that code changes, and
  // the row says why.
  await expect(items.getByRole("row", { name: /R2 Total/ })).toContainText(
    "Its linked code is unchanged since it was planned",
  );
  // The version's tables, their headings included, meet text contrast.
  const tables = await new AxeBuilder({ page })
    .include(".data-table")
    .withRules(["color-contrast"])
    .analyze();
  assert.deepEqual(
    tables.violations.flatMap((v) => v.nodes.map((n) => n.target.join(" "))),
    [],
  );
  // A short build list leaves the first planned record on screen at 1080p.
  const start = items.getByRole("button", { name: "R1 Start", exact: true });
  await expect(items.getByRole("row", { name: /R1 Start/ })).toBeInViewport({
    ratio: 1,
  });
  // On a phone a record's name has most of the width, in a row that still
  // reads as one of the table.
  await page.setViewportSize({ width: 390, height: 800 });
  const name = items.getByRole("cell", { name: /^R2 Total/ });
  await expect
    .poll(async () => (await name.boundingBox()).width > 200)
    .toBe(true);
  // The link checks below use the record list and detail side by side.
  await page.setViewportSize({ width: 1280, height: 800 });
  // Drift: total calls start, and the plan has no R2–R1 connection.
  await openPart("Plan and code compared");
  await expect(panel.getByRole("region", { name: "Drift" })).toContainText(
    "1 not in the plan",
  );
  const driftFilter = panel.getByRole("combobox", { name: "Show drift" });
  await driftFilter.selectOption("missing");
  await expect(panel.getByText(/No results for this filter/)).toBeVisible();
  await driftFilter.selectOption("unplanned");
  await panel.getByRole("button", { name: "Pause drift" }).press("Enter");
  await expect(panel.getByRole("list", { name: "Drift" })).toHaveCount(0);
  await panel.getByRole("button", { name: "Resume drift" }).press("Enter");
  await expect(panel.getByRole("list", { name: "Drift" })).toContainText(
    "Not in the plan: Total – Start (calls: total → start)",
  );
  const compare = panel.getByRole("button", { name: /^Compare records/ });
  await compare.click();
  const pair = panel.getByRole("region", { name: "Current planning records" });
  await expect(pair.getByRole("article")).toHaveText([/Total/, /Start/]);
  await panel
    .getByRole("button", { name: "Preview source for total in app.ts" })
    .press("Enter");
  await expect(panel.getByRole("region", { name: "Source" })).toContainText(
    "return start(1);",
  );
  await compare.click();
  await expect(pair).toHaveCount(0);
  await compare.click();
  await pair.getByRole("button", { name: "Open record R2" }).click();
  await expect(
    page.getByRole("heading", { level: 2, name: "Total", exact: true }),
  ).toBeVisible();
  // Of a large plan the table is there before it is known how all of it stands:
  // that is still to come, and where it could not be read it is asked for again.
  const stands = Promise.withResolvers(),
    table = /\/api\/plan-versions(\?|$)/;
  let times = 0;
  await page.route(table, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    if (/[?&]stands=1/.test(route.request().url())) {
      await stands.promise;
      return times++
        ? route.fallback()
        : route.fulfill({ status: 503, json: { error: "Busy." } });
    }
    const response = await route.fetch(),
      json = await response.json();
    json.version.isStateToCome = true;
    await route.fulfill({ response, json });
  });
  await page.getByRole("button", { name: "Versions", exact: true }).click();
  const state = panel.getByText(/^How they stand /);
  await expect(state).toHaveText("How they stand is still being read.");
  await expect(items.getByRole("row", { name: /R1 Start/ })).toBeVisible();
  stands.resolve();
  // On a phone too, where the table has no head.
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(state).toContainText("could not be read");
  await state.getByRole("button", { name: "Try again" }).press("Enter");
  await expect(items).toBeFocused();
  await expect(state).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.unroute(table);
  await expect(driftFilter).toHaveValue("unplanned");
  // Carry and drop ask for a reason, stored as the CLI and MCP store it.
  const actions = items.getByRole("button", { name: "Actions for R1" });
  await actions.press("Enter");
  const carry = items.getByRole("menuitem", { name: "Carry" });
  await expect(carry).toBeFocused();
  await carry.press("Escape");
  await expect(actions).toBeFocused();
  const mark = async (row, action, reason) => {
    const record = items.getByRole("row", { name: row });
    await record.getByRole("button", { name: /^Actions for/ }).click();
    if (action === "Drop") await carry.press("ArrowDown");
    const choice = record.getByRole("menuitem", { name: action });
    await expect(choice).toBeFocused();
    await choice.press("Enter");
    const form = items.getByRole("form", { name: new RegExp(`^${action} `) });
    await form.getByLabel("Reason").fill(reason);
    await form.getByRole("button", { name: action }).click();
  };
  // What was just done can be taken back, the last first, and the keyboard
  // goes on with the next record.
  const progress = panel.getByLabel("Version progress");
  const recordLink = (id) => items.locator(`button[data-record="${id}"]`);
  await mark(/R1 Start/, "Drop", "start is fixed at one");
  await expect(recordLink("R2")).toBeFocused();
  await mark(/R2 Total/, "Drop", "not wanted");
  await expect(progress).toHaveText("No record is left in it; 2 left out");
  await expect(recordLink("R1")).toBeFocused();
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(progress).toHaveText("0 of 1 done; 1 left out");
  await expect(page.getByText("Dropped R1", { exact: true })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(progress).toHaveText("0 of 2 done");
  await expect(page.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
  // The line goes along to another screen. Its button works there, the
  // keyboard does not: nothing changes that is not on the screen.
  await mark(/R2 Total/, "Carry", "needs the totals API");
  await expect(progress).toHaveText("0 of 1 done; 1 moved to the next version");
  await page.getByRole("link", { name: "Home", exact: true }).click();
  const carried = page.getByText("Carried to next: R2", { exact: true });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(carried).toBeVisible();
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(carried).toHaveCount(0);
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(progress).toHaveText("0 of 2 done");
  // A reason comes back with the state it belongs to.
  await mark(/R2 Total/, "Carry", "needs the totals API");
  const total = items.getByRole("row", { name: /R2 Total/ });
  // The count can be read again before the save is answered; the way back is
  // there from the answer on.
  const plannedAgain = page.getByText("Planned again: R2", { exact: true });
  await total.getByRole("button", { name: "Plan again" }).click();
  await expect(progress).toHaveText("0 of 2 done");
  await expect(plannedAgain).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(total).toContainText(
    "moved to the next version (needs the totals API)",
  );
  // Without a connection it is not lost: it can be tried again.
  await total.getByRole("button", { name: "Plan again" }).click();
  await expect(progress).toHaveText("0 of 2 done");
  await expect(plannedAgain).toBeVisible();
  noConnection.on();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(
    page.getByText(
      "Planned again: R2. It is not known whether that was taken back: Studio did not answer.",
    ),
  ).toBeVisible();
  noConnection.off();
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(total).toContainText(
    "moved to the next version (needs the totals API)",
  );
  // Ten seconds later, by the browser's own clock, it is over.
  const later = await context.newPage();
  await later.clock.install();
  await later.goto(app.url);
  await later.getByRole("link", { name: "Plan", exact: true }).click();
  await later.getByRole("button", { name: "Versions", exact: true }).click();
  await later.locator("summary").filter({ hasText: "Its records" }).click();
  const start1 = later.getByRole("row", { name: /R1 Start/ });
  await start1.getByRole("button", { name: /^Actions for/ }).click();
  await start1.getByRole("menuitem", { name: /^Disable/ }).click();
  const leftOut = later.getByText("Left out R1", { exact: true });
  await expect(leftOut).toBeVisible();
  await later.clock.fastForward(8_000);
  await expect(leftOut).toBeVisible();
  await later.clock.fastForward(2_500);
  await expect(leftOut).toHaveCount(0);
  await later.keyboard.press("ControlOrMeta+z");
  await start1.getByRole("button", { name: "Select" }).click();
  await expect(later.getByText("Selected R1", { exact: true })).toBeVisible();
  await later.close();
  await expect(progress).toHaveText("0 of 1 done; 1 moved to the next version");
  const remaining = panel.getByLabel("Show only records to build");
  await remaining.check();
  await expect(items.locator("tbody tr")).toHaveText([/R1 Start/]);
  await start.press("Enter");
  await expect(
    page.getByRole("heading", { level: 2, name: "Start", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Versions", exact: true }).click();
  await expect(start).toBeFocused();
  await expect(remaining).toBeChecked();
  await remaining.uncheck();
  await expect(items.locator("tbody tr")).toHaveCount(2);
  // While it is not known how it stands, it is not called ready to finish.
  const roofRead = /plan-list\?.*withRoof=1/;
  await page.route(roofRead, (route) =>
    route.fulfill({ status: 400, json: { error: "Not now" } }),
  );
  await mark(/R1 Start/, "Drop", "start is fixed at one");
  await expect(panel.getByLabel("Version progress")).toHaveText(
    "No record is left in it; 1 left out, 1 moved to the next version",
  );
  await expect(items.getByRole("row", { name: /R1 Start/ })).toContainText(
    "left out (start is fixed at one)",
  );
  const notRead = panel.getByRole("button", {
    name: "How the version stands could not be read",
  });
  await expect(notRead).toBeVisible();
  await page.unroute(roofRead);
  await notRead.click();
  await expect(notRead).toHaveCount(0);
  const finish = panel.getByRole("form", { name: "Finish version" });
  // Enter in a field of a form does what the form is for.
  await nextName.press("Enter");
  await expect(
    panel.getByRole("heading", { name: "Version 2", exact: true }),
  ).toBeVisible();
  await expect(items.getByRole("row", { name: /R2 Total/ })).toContainText(
    "to build",
  );
  // A change sent for v1 from a page that still showed it open is refused,
  // and v2 (open now) keeps R2 to build.
  const stale = await fetch(new URL("/api/plan-versions", app.url), {
    method: "POST",
    headers: {
      authorization: `Bearer ${app.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ action: "drop", item: "R2", expectedVersion: "v1" }),
  });
  assert.equal(stale.status, 409, await stale.text());
  // So is one for the open version whose entry changed since it was shown.
  const staleEntry = await fetch(new URL("/api/plan-versions", app.url), {
    method: "POST",
    headers: {
      authorization: `Bearer ${app.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      action: "drop",
      item: "R2",
      expectedVersion: "v2",
      expectedEntry: "0".repeat(16),
    }),
  });
  assert.equal(staleEntry.status, 409, await staleEntry.text());
  // And an add of a record shown as not in v2 that is in it now.
  const staleAdd = await fetch(new URL("/api/plan-versions", app.url), {
    method: "POST",
    headers: {
      authorization: `Bearer ${app.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      action: "plan",
      items: [{ item: "R2", expectedEntry: null }],
      expectedVersion: "v2",
    }),
  });
  assert.equal(staleAdd.status, 409, await staleAdd.text());
  await expect(items.getByRole("row", { name: /R2 Total/ })).toContainText(
    "to build",
  );
  // R1, dropped from v1, is an existing record: add it to v2 from here.
  const add = panel.getByRole("form", { name: "Add records to this version" });
  await panel.getByRole("button", { name: "Add records" }).click();
  // A searched page from the server: R2, already in v2, is not offered.
  const toAdd = add.getByRole("combobox", { name: "Add a record" });
  await expect(toAdd).toBeFocused();
  // Dropped, it is none of those one would add; its name finds it.
  await expect(add).toContainText("What is not in v2 is done or was dropped.");
  await toAdd.fill("Total");
  await expect(add).toContainText("No record outside v2 is called “Total”.");
  await toAdd.fill("R");
  await expect(add.getByRole("option")).toHaveText([/R1.*Start.*requirement/]);
  // Chosen, it is not added yet: another can be, and its group is said first.
  await toAdd.press("Enter");
  await expect(add).toContainText("R1 Start");
  await add.getByRole("button", { name: "Choose another" }).click();
  await expect(toAdd).toBeFocused();
  await toAdd.fill("start");
  await expect(add.getByRole("option", { selected: true })).toHaveText(/Start/);
  await toAdd.press("Enter");
  await expect(add.getByLabel("Group")).toBeFocused();
  await add.getByLabel("Group").fill("core");
  await add.getByLabel("Group").press("Enter");
  await expect(items.getByRole("row", { name: /R1 Start core/ })).toContainText(
    "to build",
  );
  // The next one is looked for at once.
  await expect(toAdd).toBeFocused();
  await expect(add).toContainText("All of the plan is in v2.");
  await createRequirement({ ...options, id: "R9", title: "Receipt" });
  await expect(
    add.getByRole("group", { name: "Not in v2 yet" }).getByRole("option"),
  ).toHaveText([/R9.*Receipt/]);
  await toAdd.press("ArrowDown");
  await toAdd.press("Enter");
  await expect(add.getByRole("button", { name: "Add to v2" })).toBeInViewport({
    ratio: 1,
  });
  await add.getByRole("button", { name: "Choose another" }).click();
  await toAdd.press("Escape");
  await expect(
    panel.getByRole("button", { name: "Add records" }),
  ).toBeFocused();
  await expect(panel.getByLabel("Version progress")).toHaveText("0 of 2 done");
  // Writes made elsewhere (the CLI or MCP) show without navigating.
  await createRequirement({ ...options, id: "R3", title: "Refund" });
  await changePlanVersion({
    ...options,
    action: "plan",
    items: [{ item: "R3", connections: [{ kind: "depends-on", to: "R1" }] }],
  });
  await expect(items.getByRole("row", { name: /R3 Refund/ })).toBeVisible();
  const queue = panel.getByRole("list", { name: "Next to build" });
  await panel.getByRole("radio", { name: "All (3)" }).press("ArrowRight");
  await expect(queue.getByRole("listitem")).toHaveCount(2);
  await panel
    .getByRole("radio", { name: "Wait for nothing (2)" })
    .press("ArrowRight");
  await expect(queue.getByRole("listitem")).toHaveText([/Refund.*after Start/]);
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "Versions", exact: true }).click();
  await page.getByRole("button", { name: "Versions", exact: true }).click();
  // The picker follows the latest choice at once, and a read for an earlier
  // choice never lands over a later one: v1's read is held while v2 is
  // chosen again.
  const picker = panel.getByLabel("Version", { exact: true });
  const v1Read = /\/api\/plan-versions\?version=v1$/;
  let releaseV1;
  const heldV1 = new Promise((resolve) => (releaseV1 = resolve));
  await page.route(v1Read, async (route) => {
    await heldV1;
    await route.continue();
  });
  await picker.selectOption("v1");
  await expect(picker).toHaveValue("v1");
  await expect(panel.getByText("Reading version v1")).toBeVisible();
  await expect(finish).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "Finish this version" }),
  ).toHaveCount(0);
  const v2Read = page.waitForResponse(/\/api\/plan-versions\?version=v2$/);
  await picker.selectOption("v2");
  releaseV1();
  await v2Read;
  await expect(
    panel.getByRole("heading", { name: "Version 2", exact: true }),
  ).toBeVisible();
  await expect(picker).toHaveValue("v2");
  await page.unroute(v1Read);
  // The chosen version stays a choice, with its own details, when it is no
  // longer among the newest versions listed.
  await page.route(v1Read, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({
      response,
      json: {
        ...body,
        versions: body.versions.filter((ver) => ver.id !== "v1"),
        // One row per page so the second row needs a real offset read.
        version: {
          ...body.version,
          items: body.version.items.slice(0, 1),
          nextOffset: 1,
        },
      },
    });
  });
  await picker.selectOption("v1");
  await expect(picker.locator("option:checked")).toHaveText("v1 (finished)");
  await expect(
    panel.getByRole("heading", { name: "Version 1 finished" }),
  ).toBeVisible();
  await expect(panel.getByLabel("Version progress")).toHaveText(
    "No record is left in it; 1 left out, 1 moved to the next version",
  );
  await expect(items.locator("tbody tr")).toHaveText([/R1 Start/]);
  await panel.getByRole("button", { name: "Next records" }).press("Enter");
  await expect(items.locator("tbody tr")).toHaveText([
    /R2 Total.*moved to the next version \(needs the totals API\)/,
  ]);
  await expect(items).toBeFocused();
  await panel.getByRole("button", { name: "Previous records" }).press("Enter");
  await expect(items.locator("tbody tr")).toHaveText([/R1 Start/]);
  await expect(items).toBeFocused();
  await expect(items.getByRole("button")).toHaveCount(0);
  await page.unroute(v1Read);
  // Home follows what happens elsewhere, and says who did it.
  await page.getByRole("link", { name: "Home", exact: true }).click();
  const lately = home.getByRole("region", { name: "Last 7 days" });
  await expect(lately.getByRole("link", { name: /decided$/ })).toHaveCount(0);
  const asked = await askQuestion({
    ...options,
    by: { name: "Claude", is: "agent" },
    ask: { title: "How often is it read?", situation: "" },
  });
  await answerQuestion({
    ...options,
    question: asked.question,
    by: { name: "Sam", is: "person" },
    reply: { words: "Hourly" },
  });
  await expect(
    lately.getByRole("link", { name: /How often is it read\?\s*“Hourly”/ }),
  ).toContainText("Sam decided");
  // All of it, day by day, has an address: what is listed is in it.
  await lately.getByRole("link", { name: "All, day by day" }).click();
  const days = page.getByRole("region", { name: "What happened, day by day" });
  await days.getByRole("button", { name: /1 question answered/ }).click();
  await expect(page).toHaveURL(/show=days&time=\w+&kind=answered$/);
  await page.reload();
  await expect(
    days.getByRole("button", { name: /1 question answered/, pressed: true }),
  ).toBeVisible();
  await expect(days.getByRole("listitem").getByRole("link")).toHaveCount(1);
  // The line one comes to by keyboard after "Show older" is seen.
  await page.keyboard.press("Tab");
  assert.notEqual(
    await days.locator(".day-lines li").evaluate((line) => {
      line.tabIndex = -1;
      line.focus();
      return getComputedStyle(line).outlineStyle;
    }),
    "none",
  );
  // What the address asks for is kept where it is not known: this project has
  // no Git, and nothing else stands in its place.
  const ofAnswers = page.url();
  await page.goto(ofAnswers.replace("kind=answered", "kind=changes"));
  await expect(days).toContainText("this project has no Git");
  await expect(days.locator(".day-lines").getByRole("listitem")).toHaveCount(0);
  await days.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page).toHaveURL(/time=today&kind=changes$/);
  await page.goto(ofAnswers);
  await page.getByRole("link", { name: "← Home" }).click();
  await expect(page).toHaveURL(/#view=home$/);
  await home.getByRole("link", { name: "What changed in the plan" }).click();
  await expect(page).toHaveURL(/show=history&time=week$/);
  // On a phone the row of views is the same as everywhere in the plan, and its
  // names stand apart.
  const views = page
    .getByRole("group", { name: "Views of the plan" })
    .getByRole("button");
  await expect(views).toHaveCount(5);
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(views).toHaveCount(4);
  const edges = await views.evaluateAll((all) =>
    all.map((one) => one.getBoundingClientRect()).map((r) => [r.left, r.right]),
  );
  for (const [n, [left]] of edges.entries())
    assert.ok(left >= (edges[n - 1]?.[1] ?? 0), JSON.stringify(edges));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goBack();
  // The sentence of the history stands on Home too, and its names lead to
  // their change.
  const inPlan = page.locator(".plan-changed");
  await expect(inPlan).toContainText(/^In the plan, .*record/);
  const changedName = inPlan.getByRole("link").first(),
    said = await changedName.innerText();
  await changedName.click();
  await expect(page).toHaveURL(/show=history&time=week&changed=/);
  await expect(page.getByRole("complementary", { name: said })).toBeVisible();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  // Who finishes a version says what becomes of what is left. The next name
  // is there where the names count on, and then the question comes first.
  await page.getByRole("button", { name: "Versions", exact: true }).click();
  await finishIt.press("Enter");
  await expect(finish).toBeFocused();
  await expect(nextName).toHaveValue("v3");
  await expect(
    finish.getByRole("radio", { name: /go on|goes on/ }),
  ).toBeChecked();
  // It is refused at its button, with the way on.
  const saving = "**/api/plan-versions";
  await page.route(saving, (route) =>
    route.fulfill({
      status: 409,
      json: { error: "Files changed.", conflictKind: "code-behind" },
    }),
  );
  const finishV2 = finish.getByRole("button", { name: "Finish v2, start v3" });
  await finishV2.click();
  await expect(finish.getByRole("alert")).toHaveText("Files changed.");
  await expect(finish.locator(".reindex-code")).toBeVisible();
  await page.unroute(saving);
  await finishV2.click();
  const told = page.locator(".undo-line");
  await expect(told).toContainText(/v2 is finished\. \d+ records? went on\./);
  await expect(
    panel.getByRole("heading", { name: "Version 3", exact: true }),
  ).toBeFocused();
  // Somebody else finishes it first: what was said of it is not said of the
  // next, and one is told.
  await finishIt.click();
  const drops = finish.getByRole("radio", { name: /dropped/ });
  await drops.check();
  await finish.getByLabel("Why").fill("Only of v3");
  await changePlanVersion({
    ...options,
    action: "finish",
    next: { id: "v4" },
    rest: "carry",
  });
  await expect(panel.locator(".version-overtaken")).toContainText(
    "v3 was finished meanwhile, so what you chose for it was not used. You had written “Only of v3”.",
  );
  await expect(finish).toHaveCount(0);
  await finishIt.click();
  await expect(drops).not.toBeChecked();
  await drops.check();
  await finish.getByLabel("Why").fill("Not wanted");
  await finish.getByRole("button", { name: "Finish v4, start v5" }).click();
  await expect(told).toContainText(
    /v4 is finished\. \d+ records? w\w+ dropped\./,
  );
  await picker.selectOption("v4");
  await expect(items.locator("tbody tr").first()).toContainText("Not wanted");
  console.log("plan versions panel: ok");
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
