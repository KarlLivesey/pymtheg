// SPDX-License-Identifier: MIT
// Studio plan versions panel: progress, built from code links, carry and drop
// with a reason, finish, adding an existing record, drift and code sync.
// Document planning and gates run with the architecture import journey.
import { browserExecutable, browserType } from "./browser-launch.ts";
import { until } from "./until.ts";
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { setupProject } from "../dist/project/setup.js";
import { startStudio } from "../dist/studio/server.js";
import { storagePath } from "../dist/storage/local.js";
import { daemonSocketPath } from "../dist/graph/daemon-client.js";
import {
  createCodeLink,
  createCodeLinks,
  removeCodeLink,
  createRequirement,
} from "../dist/architecture/code-links.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { removePlanRecord } from "../dist/architecture/plan-remove.js";
import {
  answerQuestion,
  askQuestion,
} from "../dist/architecture/questions-change.js";
import { interceptFirst } from "./browser-intercept.ts";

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
  // Studio opens on Home: what to build next, what is wrong and what changed,
  // each read by itself. One that cannot be read says so in its place, with
  // nothing older shown, and the others stay.
  const wrongList = (url) =>
    url.pathname === "/api/architecture/plan-list" &&
    url.searchParams.get("view") === "attention";
  const refused = "refused for this check";
  await page.route(wrongList, (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: refused }),
    }),
  );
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
  await slates.getByRole("link", { name: "Start, planned" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(
    slates.getByRole("link", { name: "Total, planned" }),
  ).toBeFocused();
  await expect(next.getByRole("link")).toHaveText([/Start\s*R1/, /Total\s*R2/]);
  await expect(wrong).toContainText(`Not read: ${refused}`);
  await expect(wrong.getByRole("status")).toHaveCount(0);
  await page.unroute(wrongList);
  await wrong.getByRole("button", { name: "Try again" }).click();
  await expect(next).toContainText("records do not say when they are done");
  await expect(wrong).toBeFocused();
  const audit = await new AxeBuilder({ page })
    .include('[aria-label="Home"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  assert.deepEqual(
    audit.violations.map((v) => v.id),
    [],
    "Home passes the automated accessibility scan",
  );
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
  await expect(panel.getByLabel("Version progress")).toHaveText(
    "0 of 2 built, 2 to build",
  );
  // What to build next, in build order: nothing waits here, so both are
  // ready, in the version's order.
  await expect(
    panel.getByRole("list", { name: "Next to build" }).getByRole("listitem"),
  ).toHaveText([/Start\s*R1\s*can begin/, /Total\s*R2\s*can begin/]);
  await expect(panel).toContainText("All can begin now.");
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
    name: "Finish and start next",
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
  await page.getByRole("button", { name: "Versions", exact: true }).click();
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
  await expect(progress).toHaveText("0 of 2 built, 2 dropped");
  await expect(recordLink("R1")).toBeFocused();
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(progress).toHaveText("0 of 2 built, 1 dropped, 1 to build");
  await expect(page.getByText("Dropped R1", { exact: true })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(progress).toHaveText("0 of 2 built, 2 to build");
  await expect(page.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
  // The line goes along to another screen. Its button works there, the
  // keyboard does not: nothing changes that is not on the screen.
  await mark(/R2 Total/, "Carry", "needs the totals API");
  await expect(progress).toHaveText("0 of 2 built, 1 carried, 1 to build");
  await page.getByRole("link", { name: "Home", exact: true }).click();
  const carried = page.getByText("Carried to next: R2", { exact: true });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(carried).toBeVisible();
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(carried).toHaveCount(0);
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(progress).toHaveText("0 of 2 built, 2 to build");
  // A reason comes back with the state it belongs to.
  await mark(/R2 Total/, "Carry", "needs the totals API");
  const total = items.getByRole("row", { name: /R2 Total/ });
  await total.getByRole("button", { name: "Plan again" }).click();
  await expect(progress).toHaveText("0 of 2 built, 2 to build");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(total).toContainText("carried to next (needs the totals API)");
  // Without a connection it is not lost: it can be tried again.
  await total.getByRole("button", { name: "Plan again" }).click();
  await expect(progress).toHaveText("0 of 2 built, 2 to build");
  const changesPath = "**/api/plan-versions";
  await page.route(changesPath, (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );
  await page.keyboard.press("ControlOrMeta+z");
  await expect(
    page.getByText("Planned again: R2. Not taken back: no connection."),
  ).toBeVisible();
  await page.unroute(changesPath);
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(total).toContainText("carried to next (needs the totals API)");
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
  await expect(progress).toHaveText("0 of 2 built, 1 carried, 1 to build");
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
    "0 of 2 built, 1 dropped, 1 carried",
  );
  await expect(items.getByRole("row", { name: /R1 Start/ })).toContainText(
    "dropped (start is fixed at one)",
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
    "planned",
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
    "planned",
  );
  // R1, dropped from v1, is an existing record: add it to v2 from here.
  const add = panel.getByRole("form", { name: "Add records to this version" });
  await panel.getByRole("button", { name: "Add records" }).click();
  // A searched page from the server: R2, already in v2, is not offered.
  await add.getByLabel("Add a record").fill("R");
  await expect(add.getByText("1 match", { exact: true })).toBeVisible();
  await add.getByRole("button", { name: "R1 Start (requirement)" }).click();
  await add.getByLabel("Group").fill("core");
  await add.getByLabel("Group").press("Enter");
  await expect(items.getByRole("row", { name: /R1 Start core/ })).toContainText(
    "planned",
  );
  await expect(panel.getByLabel("Version progress")).toHaveText(
    "0 of 2 built, 2 to build",
  );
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
  await panel.getByRole("radio", { name: "Can begin (2)" }).press("ArrowRight");
  await expect(queue.getByRole("listitem")).toHaveText([/Refund.*after Start/]);
  await page.getByRole("button", { name: "List", exact: true }).click();
  // A new record is one line: what is like it is told, Enter puts it into the
  // open version and leaves the line for the next, and it can be taken back.
  await page.getByRole("button", { name: "New record", exact: true }).click();
  const newLine = page.getByRole("region", { name: "New record" }),
    calledIt = newLine.getByLabel("What it is called");
  await calledIt.fill("Send a refund at once");
  await expect(newLine.getByRole("list", { name: "Looks like" })).toHaveText(
    /Refund.*R3/,
  );
  const added = page
    .locator(".plan-row")
    .filter({ hasText: "Send a refund at once" });
  // Refused by its version nothing of it is saved, and a second Enter does
  // not add it twice.
  await interceptFirst(page, "**/api/architecture/plan", (route) => {
    const sent = route.request().postDataJSON();
    return route.continue({
      postData: { ...sent, into: { ...sent.into, version: "gone" } },
    });
  });
  await calledIt.press("Enter");
  await expect(newLine.getByRole("alert")).toContainText(
    "Not added: Version gone is no longer the open version",
  );
  await expect(calledIt).toHaveValue("Send a refund at once");
  await expect(added).toHaveCount(0);
  await calledIt.press("Enter");
  await expect(added).toHaveCount(1);
  await expect(added).toContainText("planned");
  await expect(calledIt).toHaveValue("");
  await expect(calledIt).toBeFocused();
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(added).toHaveCount(0);
  // What is only begun is there again.
  await calledIt.fill("Half a thought");
  await calledIt.press("Escape");
  await expect(newLine).toHaveCount(0);
  await page.getByRole("button", { name: "New record", exact: true }).click();
  await expect(calledIt).toHaveValue("Half a thought");
  await calledIt.press("Escape");
  // From the search it goes where the open record is, and Enter waits until
  // that is known. What was begun before comes back after it.
  const rowOf = (hasText) => page.locator(".plan-row").filter({ hasText });
  await rowOf("Start").first().click();
  const versionRead = Promise.withResolvers();
  await interceptFirst(page, "**/api/plan-versions/open", async (route) => {
    await versionRead.promise;
    await route.fallback();
  });
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("Keep the letters");
  await page.getByRole("option", { name: /^New record/ }).click();
  await expect(calledIt).toHaveValue("Keep the letters");
  await expect(newLine).toContainText("Begun before: Half a thought");
  await calledIt.press("Enter");
  await expect(newLine.getByRole("button", { name: "Adding…" })).toBeVisible();
  await expect(rowOf("Keep the letters")).toHaveCount(0);
  versionRead.resolve();
  await expect(rowOf("Keep the letters")).toHaveCount(1);
  await expect(page.locator(".architecture-detail")).toContainText(
    /Keep the letters[^]*Group\s*core/,
  );
  await expect(calledIt).toHaveValue("Half a thought");
  // Saved, but its answer was lost: a second Enter asks what became of it.
  await interceptFirst(page, "**/api/architecture/plan", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await calledIt.press("Enter");
  await expect(newLine.getByRole("alert")).toContainText(
    "Not known whether it was added",
  );
  await calledIt.press("Escape");
  await page.getByRole("button", { name: "New record", exact: true }).click();
  await calledIt.press("Enter");
  await expect(calledIt).toHaveValue("");
  await expect(rowOf("Half a thought")).toHaveCount(1);
  // What someone else has changed since is not taken back.
  const idOf = async (text) =>
    /R\d+/.exec(await rowOf(text).first().innerText())[0];
  const others = [await idOf("Half a thought"), await idOf("Keep the letters")];
  await changePlanVersion({
    ...options,
    action: "plan",
    items: [{ item: others[0], title: "Half a thought, thought on" }],
  });
  await expect(rowOf("thought on")).toHaveCount(1);
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(page.getByText(`${others[0]} changed since`)).toBeVisible();
  await expect(rowOf("thought on")).toHaveCount(1);
  // All fields: what was chosen in the line goes along, and can be changed.
  await calledIt.fill("Say it in full");
  await newLine.getByLabel("Group").fill("later");
  // Its draft holds what an earlier release knows, which refuses any other; the
  // place is there again all the same.
  const draftSent = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/architecture/draft") &&
      r.request().postDataJSON()?.draft?.item?.title === "Say it in full",
  );
  await newLine.getByRole("button", { name: "All fields" }).click();
  const inFull = page.getByRole("region", { name: "Planning record" });
  await expect(inFull.getByLabel("Group")).toHaveValue("later");
  assert.deepEqual(
    Object.keys((await draftSent).request().postDataJSON().draft).sort(),
    ["baseRevision", "item", "kind"],
  );
  await page.reload();
  await page
    .getByRole("button", { name: "Restore architecture draft" })
    .click();
  await expect(inFull.getByLabel("Group")).toHaveValue("later");
  await expect(inFull.getByLabel("Version")).toHaveValue("open");
  await inFull.getByLabel("Group").fill("last");
  await inFull.getByRole("button", { name: "Save planning record" }).click();
  await expect(page.locator(".architecture-detail")).toContainText(
    /Say it in full[^]*Group\s*last/,
  );
  others.push(await idOf("Say it in full"));
  for (const item of others) await removePlanRecord({ ...options, item });
  await expect(rowOf("thought on")).toHaveCount(0);
  await rowOf("Total").first().click();
  const linked = page.getByRole("region", { name: "Linked code" });
  /** Its line, by the name that shows its source. */
  const codeOf = (name) =>
    linked.getByRole("button", {
      name: new RegExp(`source for linked ${name} in`),
    });
  /** What else can be done with it is in the menu of its line. */
  const choose = async (name, action) => {
    await linked.getByRole("button", { name: `More for ${name}` }).click();
    await linked.getByRole("menuitem", { name: action }).click();
  };
  await expect(codeOf("total")).toBeVisible();
  // Why it is so is asked of the code beside its link, and in the code graph.
  await choose("total", "Why is it as it is?");
  await expect(linked.getByRole("region", { name: "Why total" })).toContainText(
    "Nothing says why.",
  );
  await choose("total", "Why is it as it is?");
  await expect(linked.getByRole("region", { name: "Why total" })).toHaveCount(
    0,
  );
  await choose("total", "Open in code graph");
  const graph = page.getByRole("region", { name: "Code graph", exact: true });
  await expect(
    graph.getByRole("region", { name: "Why", exact: true }),
  ).toContainText("Nothing says why.");
  await expect(graph.locator(".file-inside [aria-current]")).toContainText(
    "total",
  );
  await expect(graph.getByRole("region", { name: "Source" })).toContainText(
    "return start(1);",
  );
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(linked).toBeVisible();
  const { link: started } = await createCodeLink({
    ...options,
    record: "R2",
    selector: "start",
  });
  await expect(codeOf("start")).toBeVisible();
  await createRequirement({ ...options, id: "R4", title: "Report" });
  await expect(
    page.locator(".plan-row").filter({ hasText: "Report" }),
  ).toBeVisible();
  await expect(codeOf("start")).toBeVisible();
  // One removed elsewhere leaves the focus with the links, not with the page.
  await linked.getByRole("button", { name: "More for start" }).focus();
  await removeCodeLink({ ...options, link: started.id });
  await expect(codeOf("start")).toHaveCount(0);
  await expect(
    linked.getByRole("heading", { name: "Linked code" }),
  ).toBeFocused();
  await createCodeLink({ ...options, record: "R2", selector: "start" });
  await expect(codeOf("start")).toBeVisible();
  // So with a connection of the plan: it stays with the record.
  const needsStart = (change) =>
    changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R4", [change]: [{ kind: "depends-on", to: "R1" }] }],
    });
  // The network fails while the plan is read again: the page asks once more.
  await interceptFirst(page, "**/api/architecture?summary=1*", (route) =>
    route.abort("internetdisconnected"),
  );
  await needsStart("connections");
  await page.locator(".plan-row").filter({ hasText: "Report" }).click();
  const needed = page
    .getByRole("region", { name: "Needs", exact: true })
    .getByRole("button", { name: /Start/ });
  await needed.focus();
  await needsStart("disconnect");
  await expect(needed).toHaveCount(0);
  await expect(
    page.getByRole("heading", { level: 2, name: "Report" }),
  ).toBeFocused();
  await page.locator(".plan-row").filter({ hasText: "Total" }).first().click();
  await expect(codeOf("start")).toBeVisible();
  // Removing a link asks first; keeping it changes nothing.
  await choose("start", "Remove link to start");
  const confirm = linked.getByRole("group", { name: "Remove link to start?" });
  await confirm.getByRole("button", { name: "Keep link" }).click();
  await expect(codeOf("start")).toBeVisible();
  await expect(
    linked.getByRole("button", { name: "More for start" }),
  ).toBeFocused();
  await choose("start", "Remove link to start");
  await confirm.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(codeOf("start")).toHaveCount(0);
  await expect(codeOf("total")).toBeVisible();
  // Deleting a record asks first, and is refused while code links to it.
  const detail = page.getByRole("main");
  await detail.getByText("More about this record", { exact: true }).click();
  await detail.getByRole("button", { name: "Delete planning record" }).click();
  await detail
    .getByRole("group", { name: "Delete R2?" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(detail.getByText(/^R2 has \d+ code links?\./)).toBeVisible();
  // A delete for R4 as a page showed it before a change is refused; the
  // page's own delete below names the record as it is.
  const staleDelete = await fetch(
    new URL("/api/plan-versions/remove-record", app.url),
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${app.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ item: "R4", expectedHash: "an older R4" }),
    },
  );
  assert.equal(staleDelete.status, 409, await staleDelete.text());
  await page.locator(".plan-row").filter({ hasText: "Report" }).click();
  // Nothing shares a word with it: that is said too.
  await linked.getByText("Link its code", { exact: true }).click();
  await expect(linked).toContainText(
    "No code clearly fits this record. Search for it below.",
  );
  await detail.getByText("More about this record", { exact: true }).click();
  await detail.getByRole("button", { name: "Delete planning record" }).click();
  await detail
    .getByRole("group", { name: "Delete R4?" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page.getByText("Deleted planning record R4")).toBeVisible();
  await expect(
    page.locator(".plan-row").filter({ hasText: "Report" }),
  ).toHaveCount(0);
  // Candidate code is suggested with its reason, and linked only when chosen.
  await createRequirement({ ...options, id: "R5", title: "Start counting" });
  await page.locator(".plan-row").filter({ hasText: "Start counting" }).click();
  const suggested = linked.getByRole("region", { name: "Candidate code" });
  const candidate = suggested.getByRole("listitem");
  // Of three declarations none stands out: that is said, and what comes
  // nearest is shown when asked for.
  await linked.getByText("Link its code", { exact: true }).click();
  await expect(suggested).toContainText("No code clearly fits this record.");
  await expect(candidate).toHaveCount(0);
  await suggested
    .getByRole("button", { name: "see what comes nearest" })
    .click();
  await expect(candidate).toContainText("start (function) in app.ts:1");
  // Retry a failed preview in place, without linking or losing focus.
  await page.setViewportSize({ width: 320, height: 640 });
  await interceptFirst(page, /\/api\/code-graph\/source\?/, (route) =>
    route.fulfill({ status: 503, json: { error: "Read failed" } }),
  );
  await candidate
    .getByRole("button", { name: "Preview source for start in app.ts" })
    .press("Enter");
  await expect(candidate.getByRole("alert")).toContainText("Read failed");
  const retry = candidate.getByRole("button", { name: "Retry preview" });
  await page.keyboard.press("Tab"); // Link start
  await page.keyboard.press("Tab");
  await expect(retry).toBeFocused();
  await expect(retry).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Enter");
  await expect(candidate.getByRole("region", { name: "Source" })).toContainText(
    "return n + 1;",
  );
  await expect(
    candidate.getByRole("button", { name: "Hide source for start in app.ts" }),
  ).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 800 });
  // Why it is suggested on a line of its own, apart from where it is.
  await expect(candidate.locator("small")).toHaveText("its name has start");
  const selector = await candidate
    .getByRole("button", { name: "Copy selector (app.ts:1)" })
    .getAttribute("title");
  assert.match(selector, /^symbol:[a-f0-9]{64}$/);
  await expect(
    candidate.getByRole("button", { name: "Copy location (app.ts:1)" }),
  ).toHaveAttribute("title", "app.ts:1");
  await candidate.getByRole("button", { name: /Open in code graph/ }).click();
  await expect(graph.locator(".file-inside [aria-current]")).toHaveAttribute(
    "data-row",
    selector,
  );
  await expect(graph.getByRole("region", { name: "Source" })).toContainText(
    "return n + 1;",
  );
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(linked).toContainText("No code is linked to this record yet.");
  await suggested.getByRole("button", { name: "Link start" }).click();
  await expect(linked).toContainText(/unchanged\s*start\s*app\.ts:1/);
  await expect(suggested).toHaveCount(0);
  // Code planned at one place and written at another is still proposed,
  // with the reason.
  await changePlanVersion({
    ...options,
    action: "plan",
    items: [
      {
        item: "R6",
        title: "Report totals",
        kind: "function",
        location: { path: "lib.ts", symbol: "total" },
      },
    ],
  });
  await page.locator(".plan-row").filter({ hasText: "Report totals" }).click();
  await expect(linked).toContainText(
    "Moved? Planned as total in lib.ts; the only total that can carry it is in app.ts.",
  );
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
    "0 of 2 built, 1 dropped, 1 carried",
  );
  await expect(items.locator("tbody tr")).toHaveText([/R1 Start/]);
  await panel.getByRole("button", { name: "Next records" }).press("Enter");
  await expect(items.locator("tbody tr")).toHaveText([
    /R2 Total.*carried to next \(needs the totals API\)/,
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
  await page.getByRole("link", { name: "‹ Home" }).click();
  await expect(page).toHaveURL(/#view=home$/);
  await lately
    .getByRole("button", { name: "Who saved what in the plan" })
    .click();
  await expect(page).toHaveURL(/show=history/);
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  // Auto-sync: an edit on disk reaches the open record's links with no click,
  // and no re-index button is offered while the index keeps itself current.
  // A machine whose watches are used up cannot show it (it syncs on demand).
  let auto;
  await until(async () => {
    auto = (
      await (
        await fetch(new URL("/api/code-index", app.url), {
          headers: { authorization: `Bearer ${app.token}` },
        })
      ).json()
    ).autoSync;
    return auto.mode !== "off";
  });
  if (/watch limit|limit on open watches/.test(auto.reason ?? ""))
    console.log(`auto-sync skipped: ${auto.reason}`);
  else {
    await page.getByRole("button", { name: "List", exact: true }).click();
    await page
      .locator(".plan-row")
      .filter({ hasText: "Total" })
      .first()
      .click();
    // The previous record can still show total as a candidate while
    // Total opens. Wait for the reader before typing in its search.
    await expect(
      page.getByRole("heading", { level: 2, name: "Total", exact: true }),
    ).toBeVisible();
    await expect(codeOf("total")).toBeVisible();
    // Nothing is said of an index that is kept current.
    await expect(linked).not.toContainText("Code index");
    await expect(
      linked.getByRole("button", { name: "Read it again" }),
    ).toHaveCount(0);
    await expect(linked).not.toContainText("code changed");
    const previewTotal = linked.getByRole("button", {
      name: "Preview source for linked total in app.ts",
    });
    // Its code is there: more of it is folded away until asked for.
    const search = linked.getByRole("textbox", { name: "Find code to link" });
    await expect(search).toBeHidden();
    await linked.getByText("Link more code", { exact: true }).click();
    await search.fill("start");
    const matches = linked.getByRole("list", { name: "Code to link" });
    await expect(matches).toContainText("start (function)");
    await matches
      .getByRole("button", { name: "Preview source for start in app.ts" })
      .click();
    const preview = matches.getByRole("region", { name: "Source" });
    await expect(preview).toContainText("return n + 1;");
    // A planning refresh replaces the hits. The same declaration stays
    // open with a fresh excerpt, but a renamed one below does not.
    const refreshed = page.waitForResponse(/\/api\/code-graph\/source\?/);
    await createRequirement({ ...options, id: "R91", title: "Another record" });
    await refreshed;
    await expect(preview).toContainText("return n + 1;");
    await previewTotal.click();
    await expect(linked.getByRole("region", { name: "Source" })).toContainText([
      "return start(1);",
      "return n + 1;",
    ]);
    // The keyboard stays where it is while the links are read again: on the
    // row's button, and below in the source itself.
    const hideTotal = linked.getByRole("button", {
      name: "Hide source for linked total in app.ts",
    });
    await expect(hideTotal).toBeFocused();
    const held = Promise.withResolvers();
    await interceptFirst(
      page,
      /\/api\/architecture\/code-links\?/,
      async (route) => {
        await held.promise;
        await route.continue();
      },
    );
    await createRequirement({ ...options, id: "R92", title: "One more" });
    await expect(linked).toContainText("Updating linked code…");
    await expect(hideTotal).toBeFocused();
    held.resolve();
    await expect(linked).not.toContainText("Updating linked code…");
    await expect(hideTotal).toBeFocused();
    const copyTotal = (line) =>
      linked.getByRole("button", { name: `Copy location (app.ts:${line})` });
    await copyTotal(2).focus();
    // The links arrive before the source: what is shown is not yet the code
    // they are about, so nothing of the row can be decided by it.
    const source = Promise.withResolvers();
    await page.route(/\/api\/code-graph\/source\?/, async (route) => {
      await source.promise;
      await route.continue();
    });
    const startFresh =
      "\nexport function startFresh(n: number) { return n + 1; }\n";
    await writeFile(
      join(root, "app.ts"),
      `${startFresh}export function total() { return startFresh(2); }\n`,
    );
    await expect(linked).toContainText("code changed");
    await expect(linked).not.toContainText("Updating linked code…");
    const stillFits = linked.getByRole("button", { name: "total still fits" });
    await expect(stillFits).toHaveAttribute("aria-disabled", "true");
    source.resolve();
    await expect(stillFits).toHaveAttribute("aria-disabled", "false");
    await expect(matches).toContainText("startFresh (function)");
    await expect(preview).toHaveCount(0);
    // The linked one stays open over every read, with the code of now.
    await expect(linked.getByRole("region", { name: "Source" })).toContainText(
      "return startFresh(2);",
    );
    await expect(copyTotal(3)).toBeFocused();
    await expect(linked).toContainText("code changed");
    // That it still fits counts also while the links are read once more, and
    // is taken back like any other change.
    const links = Promise.withResolvers();
    await page.route(/\/api\/architecture\/code-links\?/, async (route) => {
      await links.promise;
      await route.continue();
    });
    await writeFile(
      join(root, "app.ts"),
      `${startFresh}export function total() { return startFresh(2); }\n// More.\n`,
    );
    await expect(linked).toContainText("Updating linked code…");
    await stillFits.click();
    links.resolve();
    await expect(linked).not.toContainText("code changed");
    await page.getByRole("button", { name: /^Undo/ }).click();
    await expect(linked).toContainText("code changed");
    await copyTotal(3).focus();
    await expect(
      matches.getByRole("button", { name: "Link start", exact: true }),
    ).toHaveCount(0);
    // The linked code is gone, and its preview with the focus in it: first
    // the source, which leaves the focus on the row's button, then the row.
    await page.unroute(/\/api\/code-graph\/source\?/);
    await page.route(/\/api\/code-graph\/source\?/, (route) =>
      route.fulfill({ json: null }),
    );
    await createRequirement({ ...options, id: "R93", title: "And another" });
    await expect(linked).toContainText("No source is available");
    await expect(hideTotal).toBeFocused();
    await writeFile(join(root, "app.ts"), startFresh);
    await expect(linked).toContainText("not found");
    await expect(
      linked.getByRole("heading", { name: "Linked code" }),
    ).toBeFocused();
    // An exact selector can locate the renamed declaration from the new index.
    await linked
      .getByRole("checkbox", { name: "Use a graph selector" })
      .check();
    await search.fill("app.ts:2:18");
    await expect(matches).toContainText("startFresh (function) in app.ts:2:1");
    // It takes the place of the one that is gone, and gives it back.
    await linked.getByLabel("Link action").selectOption({ index: 1 });
    await matches
      .getByRole("button", { name: /^Replace total with startFresh/ })
      .click();
    await expect(linked).not.toContainText("not found");
    await page.getByRole("button", { name: /^Undo/ }).click();
    await expect(linked).toContainText("not found");
    // Closing Studio leaves nothing writing: the daemon it was the last
    // client of (no linger here) has released its lease and its socket.
    await app.close();
    app = undefined;
    assert.equal(existsSync(storagePath(root, "graphSync")), false);
    assert.equal(existsSync(daemonSocketPath(root)), false);
  }
  console.log("plan versions panel: ok");
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
