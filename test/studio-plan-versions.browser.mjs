// SPDX-License-Identifier: MIT
// Studio plan versions panel: progress, built from code links, carry and drop
// with a reason, finish, adding an existing record, drift, and a review
// gate added, edited, scored, frozen again and removed, through the
// real server and a headless browser. Ordering comes
// from visible page state, never from sleeps.
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { until } from "./until.ts";
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { setupProject } from "../dist/project/setup.js";
import { withWriteStore } from "../dist/architecture/code-links-store.js";
import { importArchitectureFolder } from "../dist/studio/import-source.js";
import { startStudio } from "../dist/studio/server.js";
import { storagePath } from "../dist/storage/local.js";
import { daemonSocketPath } from "../dist/mcp/graph-daemon-client.js";
import {
  createCodeLink,
  createCodeLinks,
  createRequirement,
} from "../dist/architecture/code-links.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { reviewAnswer } from "../dist/mcp/plan-reviews.js";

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
  // Studio opens on the Overview: the open version's progress and the
  // design's links to code, each tile opening the view that holds it. A
  // part that cannot be read says so in its card, with nothing older shown.
  await page.route("**/api/overview/checks", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: "refused for this check" }),
    }),
  );
  // Studio serves its page while its start-up design load runs: with the
  // design lock held elsewhere, the page and its Overview show, the design's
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
  const overview = page.getByRole("region", { name: "Overview" });
  const designCard = overview.getByRole("article", {
    name: "Design",
    exact: true,
  });
  try {
    app = await startStudio({ path: root, autoSync: true });
    await designLockWaited(root, (waiting) => waiting.polling > 0);
    await page.goto(app.url);
    await expect(
      overview.getByRole("heading", { level: 1, name: "Overview" }),
    ).toBeVisible();
    await expect(
      designCard.locator(".overview-skeleton").first(),
    ).toBeVisible();
  } finally {
    lock.exec("ROLLBACK");
    lock.close();
  }
  await expect(
    designCard.getByRole("button", { name: /\d+ records/ }),
  ).toBeVisible();
  const versionTile = overview.getByRole("article", { name: "Plan version" });
  await expect(versionTile.locator(".overview-headline")).toHaveText(
    "0 of 2 done",
  );
  await expect(
    overview.getByRole("article", { name: "Design to code" }),
  ).toContainText("Links that hold2");
  // A planning record is a "record" wherever Studio names it.
  await expect(
    overview.getByRole("article", { name: "Design to code" }),
  ).toContainText("code records linked");
  const findings = overview.getByRole("article", {
    name: "Findings and checks",
  });
  await expect(findings).toContainText("Not read:");
  await expect(findings.locator(".overview-skeleton")).toHaveCount(0);
  await page.unroute("**/api/overview/checks");
  await overview.getByRole("button", { name: "Retry overview checks" }).click();
  await expect(findings).toContainText("need attention");
  const audit = await new AxeBuilder({ page })
    .include('[aria-label="Overview"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  assert.deepEqual(
    audit.violations.map((v) => v.id),
    [],
    "The Overview passes the automated accessibility scan",
  );
  // A part read with one piece failed shows only why for that piece: no
  // zero count and no start action in its place.
  const refused = "refused for this check";
  // One matcher per part: unroute finds a route by the same matcher.
  const overviewPart = (path) => (url) => url.pathname === path;
  const countsPart = overviewPart("/api/overview"),
    progressPart = overviewPart("/api/overview/progress");
  const failPiece = (part, change) =>
    page.route(part, async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      change(json);
      await route.fulfill({ response, json });
    });
  await failPiece(countsPart, (part) => {
    part.kinds = [];
    part.code = null;
    part.errors.plan = refused;
  });
  await failPiece(progressPart, (part) => {
    part.version = null;
    part.errors.version = refused;
  });
  await page.reload();
  await expect(designCard).toContainText(`Not read: ${refused}`);
  await expect(versionTile).toContainText(`Not read: ${refused}`);
  await expect(
    designCard.getByRole("button", { name: /records$/ }),
  ).toHaveCount(0);
  await expect(
    versionTile.getByRole("button", { name: /^No (version|plan) yet/ }),
  ).toHaveCount(0);
  await page.unroute(countsPart);
  await page.unroute(progressPart);
  await page.reload();
  await expect(versionTile.locator(".overview-headline")).toHaveText(
    "0 of 2 done",
  );
  // Where components sit leads to the design graph.
  await overview
    .getByRole("article", { name: "Components" })
    .getByRole("button", { name: "Open the design graph" })
    .click();
  await expect(
    page.getByRole("region", { name: "Design graph", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await versionTile.getByRole("button", { name: /^Planned/ }).click();
  await expect(
    page.getByRole("region", { name: "Plan versions" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Architecture", exact: true }).click();
  await page
    .getByRole("button", { name: "Plan versions", exact: true })
    .click();
  const panel = page.getByRole("region", { name: "Plan versions" });
  await expect(panel.getByLabel("Version progress")).toHaveText(
    "0 of 2 built, 2 to build",
  );
  // What to build next, in build order: nothing waits here, so both are
  // ready, in the version's order.
  await expect(
    panel.getByRole("list", { name: "Next to build" }).getByRole("listitem"),
  ).toHaveText(["Start (R1) — ready", "Total (R2) — ready"]);
  await expect(panel).toContainText(
    "2 of 2 ready now; each later record waits for the ones it names.",
  );
  // Current work precedes the scope controls, even on a short screen.
  const ready = panel.getByRole("button", { name: "Start (R1)", exact: true });
  await expect(ready).toBeInViewport({ ratio: 1 });
  const jump = panel.getByRole("button", { name: "Jump to planned records" });
  await jump.press("Tab");
  await expect(ready).toBeFocused();
  await page.setViewportSize({ width: 1920, height: 1080 });
  const nextName = panel.getByLabel("Next version name");
  await nextName.fill("v2");
  await ready.press("Enter");
  await expect(
    page.getByRole("heading", { level: 2, name: "Start", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Plan versions", exact: true })
    .click();
  await expect(panel.getByLabel("Version progress")).toBeVisible();
  await expect(nextName).toHaveValue("v2");
  // A record file broken outside Studio is reported here; writing its
  // bytes back clears the report, though the design did not change.
  const recordFile = join(root, ".pymtheg/design/plan/records/R1.json");
  const recordBytes = await readFile(recordFile);
  await writeFile(recordFile, "{ unfinished");
  await expect(panel.getByRole("alert")).toBeVisible();
  await writeFile(recordFile, recordBytes);
  await expect(panel.getByRole("alert")).toHaveCount(0);
  const items = panel.getByRole("table", { name: "Planned records" });
  await expect(items.getByRole("row", { name: /R1 Start/ })).toContainText(
    "start in app.ts (ok)",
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
  // The link checks below use the record list and detail side by side.
  await page.setViewportSize({ width: 1280, height: 800 });
  // Drift: total calls start, and the plan has no R2–R1 connection.
  await expect(panel.getByRole("region", { name: "Drift" })).toContainText(
    "1 not in the plan",
  );
  await expect(panel.getByRole("list", { name: "Drift" })).toContainText(
    "Not in the plan: Total – Start (calls: total → start)",
  );
  const compare = panel.getByRole("button", { name: /^Compare records/ });
  await compare.click();
  const pair = panel.getByRole("region", { name: "Current planning records" });
  await expect(pair.getByRole("article")).toHaveText([/Total/, /Start/]);
  await compare.click();
  await expect(pair).toHaveCount(0);
  await compare.click();
  await pair.getByRole("button", { name: "Open record R2" }).click();
  await expect(
    page.getByRole("heading", { level: 2, name: "Total", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Plan versions", exact: true })
    .click();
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
  await mark(/R2 Total/, "Carry", "needs the totals API");
  await expect(panel.getByLabel("Version progress")).toHaveText(
    "0 of 2 built, 1 carried, 1 to build",
  );
  const remaining = panel.getByLabel("Show only records to build");
  await jump.press("Enter");
  await expect(remaining).toBeFocused();
  await remaining.check();
  await expect(items.locator("tbody tr")).toHaveText([/R1 Start/]);
  await start.press("Enter");
  await expect(
    page.getByRole("heading", { level: 2, name: "Start", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Plan versions", exact: true })
    .click();
  await expect(start).toBeFocused();
  await expect(remaining).toBeChecked();
  await remaining.uncheck();
  await expect(items.locator("tbody tr")).toHaveCount(2);
  await mark(/R1 Start/, "Drop", "start is fixed at one");
  await expect(panel.getByLabel("Version progress")).toHaveText(
    "0 of 2 built, 1 dropped, 1 carried",
  );
  await expect(items.getByRole("row", { name: /R1 Start/ })).toContainText(
    "Dropped (start is fixed at one)",
  );
  const finish = panel.getByRole("form", { name: "Finish version" });
  await finish.getByRole("button", { name: "Finish and start next" }).click();
  await expect(
    panel.getByRole("heading", { name: "Version v2 (open)" }),
  ).toBeVisible();
  await expect(items.getByRole("row", { name: /R2 Total/ })).toContainText(
    "To build",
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
    "To build",
  );
  // R1, dropped from v1, is an existing record: add it to v2 from here.
  const add = panel.getByRole("form", { name: "Add records to this version" });
  // A searched page from the server: R2, already in v2, is not offered.
  await add.getByLabel("Add a record").fill("R");
  await expect(add.getByText("1 match", { exact: true })).toBeVisible();
  await add.getByRole("button", { name: "R1 Start (requirement)" }).click();
  await add.getByLabel("Group").fill("core");
  await add.getByRole("button", { name: "Add to v2" }).click();
  await expect(
    items.getByRole("row", { name: /R1 Start \[core\]/ }),
  ).toContainText("To build");
  await expect(panel.getByLabel("Version progress")).toHaveText(
    "0 of 2 built, 2 to build",
  );
  // Writes made elsewhere (the CLI or MCP) show without navigating.
  await createRequirement({ ...options, id: "R3", title: "Refund" });
  await changePlanVersion({
    ...options,
    action: "plan",
    items: [{ item: "R3" }],
  });
  await expect(items.getByRole("row", { name: /R3 Refund/ })).toBeVisible();
  await page
    .getByRole("button", { name: "Design records", exact: true })
    .click();
  await page
    .getByRole("button", { name: /^Total/ })
    .first()
    .click();
  const linked = page.getByRole("region", { name: "Linked code" });
  await expect(linked).toContainText("total (function)");
  await linked
    .getByRole("button", { name: "Open in code graph (total in app.ts)" })
    .click();
  const graph = page.getByRole("region", { name: "Code graph", exact: true });
  await expect(graph.locator(".code-graph-node.selected")).toContainText(
    "total",
  );
  await expect(graph.getByRole("region", { name: "Source" })).toContainText(
    "return start(1);",
  );
  await page.getByRole("button", { name: "Architecture", exact: true }).click();
  await expect(linked).toBeVisible();
  await createCodeLink({ ...options, record: "R2", selector: "start" });
  await expect(linked).toContainText("start (function)");
  await createRequirement({ ...options, id: "R4", title: "Report" });
  await expect(page.getByRole("button", { name: /^Report/ })).toBeVisible();
  await expect(linked).toContainText("start (function)");
  // Removing a link asks first; keeping it changes nothing.
  await linked.getByRole("button", { name: "Remove link to start" }).click();
  const confirm = linked.getByRole("group", { name: "Remove link to start?" });
  await confirm.getByRole("button", { name: "Keep link" }).click();
  await expect(linked).toContainText("start (function)");
  await linked.getByRole("button", { name: "Remove link to start" }).click();
  await confirm.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(linked).not.toContainText("start (function)");
  await expect(linked).toContainText("total (function)");
  // Deleting a record asks first, and is refused while code links to it.
  const detail = page.getByRole("main");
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
  await page.getByRole("button", { name: /^Report/ }).click();
  await detail.getByRole("button", { name: "Delete planning record" }).click();
  await detail
    .getByRole("group", { name: "Delete R4?" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page.getByText("Deleted planning record R4")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Report/ })).toHaveCount(0);
  // Candidate code is suggested with its reason, and linked only when chosen.
  await createRequirement({ ...options, id: "R5", title: "Start counting" });
  await page.getByRole("button", { name: /^Start counting/ }).click();
  const suggested = linked.getByRole("region", { name: "Candidate code" });
  const candidate = suggested.getByRole("listitem");
  await expect(candidate).toContainText("start (function) in app.ts:1");
  // Why it is suggested on a line of its own, apart from where it is.
  await candidate
    .getByRole("button", { name: "Preview source for start in app.ts" })
    .click();
  await expect(candidate.getByRole("region", { name: "Source" })).toContainText(
    "return n + 1;",
  );
  await expect(candidate.locator("small")).toHaveText("name has start");
  const selector = await candidate
    .getByRole("button", { name: "Copy selector (app.ts:1)" })
    .getAttribute("title");
  assert.match(selector, /^symbol:[a-f0-9]{64}$/);
  await candidate.getByRole("button", { name: /Open in code graph/ }).click();
  await expect(graph.locator(".code-graph-node.selected")).toHaveAttribute(
    "data-node",
    selector,
  );
  await expect(graph.getByRole("region", { name: "Source" })).toContainText(
    "return n + 1;",
  );
  await page.getByRole("button", { name: "Architecture", exact: true }).click();
  await expect(linked).toContainText("No code is linked to this record yet.");
  await suggested.getByRole("button", { name: "Link start" }).click();
  await expect(linked).toContainText(
    "start (function) in app.ts:1 — unchanged",
  );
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
  await page.getByRole("button", { name: /^Report totals/ }).click();
  await expect(linked).toContainText(
    "Moved? Planned as total in lib.ts; the only total that can carry it is in app.ts.",
  );
  await page
    .getByRole("button", { name: "Plan versions", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Plan versions", exact: true })
    .click();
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
  const v2Read = page.waitForResponse(/\/api\/plan-versions\?version=v2$/);
  await picker.selectOption("v2");
  releaseV1();
  await v2Read;
  await expect(
    panel.getByRole("heading", { name: "Version v2 (open)" }),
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
    panel.getByRole("heading", { name: "Version v1 (finished)" }),
  ).toBeVisible();
  await expect(panel.getByLabel("Version progress")).toHaveText(
    "0 of 2 built, 1 dropped, 1 carried",
  );
  await expect(items.locator("tbody tr")).toHaveText([/R1 Start/]);
  await panel.getByRole("button", { name: "Next records" }).click();
  await expect(items.locator("tbody tr")).toHaveText([
    /R2 Total.*Carried to next \(needs the totals API\)/,
  ]);
  await panel.getByRole("button", { name: "Previous records" }).click();
  await expect(items.locator("tbody tr")).toHaveText([/R1 Start/]);
  await jump.press("Enter");
  await expect(remaining).toBeFocused();
  await expect(items.getByRole("button")).toHaveCount(0);
  await page.unroute(v1Read);
  // Review gates: a reviewer scores a target on the gate's criteria, and a
  // change to the design under review is frozen as a new round.
  const folder = join(root, "design");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "notes,extra.md"), "Review notes.");
  // Refresh the fixture through the same locked import as the CLI without
  // starting a new process for each edit.
  const document = async (text) => {
    await writeFile(join(folder, "requirements.md"), text);
    const result = await withWriteStore(root, { signal }, (store) =>
      importArchitectureFolder(root, store, folder, {}, signal),
    );
    assert.equal(result.exitCode, 0);
    return result.summary.revision;
  };
  await document("# Design\n\nStart counting.\n");
  // Closing and opening the panel reads it again.
  const reopen = async () => {
    for (let i = 0; i < 2; i++)
      await page
        .getByRole("button", { name: "Plan versions", exact: true })
        .click();
  };
  await reopen();
  // A gate is added and edited in Studio; it is a design document, so the
  // design folder holds it, and MCP reads the gate Studio shows.
  const gateFile = join(
    root,
    ".pymtheg/design/documents/architecture/reviews/design.json",
  );
  const inFolder = async () =>
    existsSync(gateFile) ? JSON.parse(await readFile(gateFile, "utf8")) : null;
  await panel.getByRole("button", { name: "New review gate" }).click();
  const adding = panel.getByRole("form", { name: "Add review gate" });
  await adding.getByLabel("Gate name").fill("design");
  const reviewed = adding.getByLabel("Planning records reviewed");
  await reviewed.fill("R1");
  await adding.getByLabel("Find a review target").fill("Total");
  await adding.getByRole("button", { name: /R2 Total/ }).click();
  await expect(reviewed).toHaveValue("R1, R2");
  await adding.getByLabel("Criterion ID").fill("C1");
  await adding.getByLabel("Criterion title").fill("Complete");
  await adding.getByLabel("Most points").fill("5");
  await adding.getByLabel("Points a target needs").fill("4");
  const thresholdTarget = adding.getByLabel("Threshold target");
  const targetPoints = adding.getByLabel("Points for this target");
  await thresholdTarget.selectOption("R2");
  await targetPoints.fill("6");
  await thresholdTarget.selectOption("R1");
  await adding
    .getByLabel("Design documents under review")
    .fill('requirements.md, "notes,extra.md"');
  const addGate = adding.getByRole("button", { name: "Add review gate" });
  await addGate.click();
  await expect(thresholdTarget).toHaveValue("R2");
  await expect(targetPoints).toBeFocused();
  await targetPoints.fill("5");
  await addGate.click();
  const gate = panel.getByRole("region", { name: "Review gate design" });
  await expect(gate.getByRole("heading")).toHaveText(
    "design: 0 of 2 accepted · round 1",
  );
  await gate.getByLabel("Target ID").fill("r2");
  await expect(gate.getByRole("listitem")).toContainText(
    "R2 waiting for reviewers · needs 5",
  );
  await gate.getByLabel("Target status").selectOption("disputed");
  await expect(gate.getByRole("status")).toHaveText("No matching targets");
  assert.deepEqual((await inFolder())?.criteria, [
    { id: "C1", title: "Complete", max: 5 },
  ]);
  await gate.getByRole("button", { name: "Edit gate" }).click();
  const editing = panel.getByRole("form", { name: "Edit review gate design" });
  await expect(editing.getByLabel("Gate name")).toBeDisabled();
  const targets = editing.getByLabel("Planning records reviewed");
  await expect(targets).toHaveValue("R1, R2");
  await targets.fill("R1");
  await editing.getByLabel("Title", { exact: true }).fill("Design review");
  await editing.getByRole("button", { name: "Save review gate" }).click();
  await expect(gate.getByRole("heading")).toHaveText(
    "Design review: 0 of 1 accepted · round 1",
  );
  const folderGate = await inFolder();
  assert.equal(folderGate?.title, "Design review");
  assert.equal(folderGate?.threshold, 4);
  assert.equal(folderGate?.targetThresholds, undefined);
  const overMcp = await reviewAnswer(
    options,
    { op: "status", gate: "design" },
    { offset: 0, limit: 10 },
  );
  assert.equal(overMcp.gates[0].title, "Design review");
  assert.deepEqual(overMcp.gates[0].inputs, [
    "requirements.md",
    "notes,extra.md",
  ]);
  await gate.getByRole("button", { name: "Score" }).click();
  const scoring = gate.getByRole("form", { name: "Score R1" });
  await scoring.getByLabel("Reviewer").fill("bob");
  await scoring.getByLabel("Complete (0–5)").fill("5");
  await scoring.getByLabel("Evidence").fill("Checked both steps");
  await gate.getByRole("button", { name: "Open record R1" }).press("Enter");
  await expect(
    page.getByRole("heading", { level: 2, name: "Start", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Plan versions", exact: true })
    .click();
  await scoring.getByRole("button", { name: "Save scores" }).click();
  await expect(gate.getByRole("listitem")).toContainText("R1 accepted");
  await expect(gate.getByRole("listitem")).toContainText("bob 5");
  await expect(gate.getByRole("heading")).toHaveText(
    "Design review: 1 of 1 accepted · round 1",
  );
  await gate.getByRole("button", { name: "Score" }).click();
  await scoring.getByLabel("Reviewer").fill("carol");
  await scoring.getByLabel("Complete (0–5)").fill("1");
  await scoring.getByRole("button", { name: "Save scores" }).click();
  await expect(gate.getByRole("listitem")).toContainText("reviewers disagree");
  await gate.getByRole("button", { name: "bob 5" }).click();
  await expect(
    gate.getByRole("group", { name: "Review by bob" }),
  ).toContainText("Complete 5/5 · Checked both steps");
  await gate.getByRole("button", { name: "Reconcile" }).click();
  const agreed = gate.getByRole("form", { name: "Reconcile R1" });
  await agreed.getByLabel("Reconciled by").fill("dana");
  await agreed.getByLabel("Agreed total").fill("4");
  await agreed.getByLabel("Reason").fill("Checked the design together");
  await agreed.getByRole("button", { name: "Save reconciliation" }).click();
  await expect(gate.getByRole("listitem")).toContainText(
    "R1 accepted after reconciliation",
  );
  await gate.getByRole("button", { name: "Reconciled 4" }).click();
  await expect(
    gate.getByRole("group", { name: "Reconciliation for R1" }),
  ).toContainText("Reconciled by dana · Checked the design together");
  await rm(join(root, ".pymtheg/design/documents/requirements.md"));
  await reopen();
  await expect(gate.getByRole("status")).toContainText("requirements.md");
  await expect(gate).not.toContainText(/freeze a new round/i);
  const missing = await reviewAnswer(
    options,
    { op: "status", gate: "design" },
    { offset: 0, limit: 10 },
  );
  assert.match(missing.gates[0].next, /Restore .*requirements\.md/);
  assert.doesNotMatch(missing.gates[0].next, /freeze|redefine/i);
  await document("# Design\n\nStart counting, then stop.\n");
  await reopen();
  await gate.getByRole("button", { name: "Freeze a new round" }).click();
  await expect(gate.getByRole("heading")).toHaveText(
    "Design review: 0 of 1 accepted · round 2",
  );
  await expect(gate.getByRole("button", { name: "Score" })).toHaveCount(1);
  // Removed after a confirmation: gone from Studio, the folder and MCP.
  await gate.getByRole("button", { name: "Remove gate" }).click();
  await gate
    .getByRole("group", { name: "Remove review gate design" })
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await expect(gate).toHaveCount(0);
  assert.equal(await inFolder(), null);
  assert.deepEqual(
    (await reviewAnswer(options, { op: "status" }, { offset: 0, limit: 10 }))
      .gates,
    [],
  );
  // A design document's headings are planned as records from its page, as
  // the CLI's plan add --from-document does: the report shows, and the
  // record is in the design folder.
  const imported = await document(
    "# Design\n\nStart counting.\n\n## R20 Export totals\n\nWrites them out.\n",
  );
  await page
    .getByRole("button", { name: "Documents and decisions", exact: true })
    .click();
  await expect(page.getByLabel("Stored revision")).toHaveValue(imported);
  await page
    .locator(".architecture-rows .architecture-row")
    .filter({ hasText: "requirements.md" })
    .click();
  // Planned from what the page shows: once it shows the heading.
  const reader = page.getByRole("region", { name: "Retained document" });
  await expect(reader).toContainText("R20 Export totals");
  await page
    .getByRole("button", { name: "Plan records from this document" })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "Planned from" }),
  ).toContainText("Planned from requirements.md: created 1");
  assert.match(
    await readFile(join(root, ".pymtheg/design/plan/records/R20.json"), "utf8"),
    /Export totals/,
  );
  // The document changes while the view still shows its earlier text (the
  // refreshed read held back): planning from what is shown is refused and
  // nothing is planned; once the new text shows, it plans.
  let release, held;
  const released = new Promise((resolve) => (release = resolve)),
    heldRead = new Promise((resolve) => (held = resolve));
  // Only the read of the new revision is held: the view reads the document
  // again only after its overview has moved to that revision.
  const headNow = async () =>
    (
      await (
        await fetch(new URL("/api/plan-versions", app.url), {
          headers: { authorization: `Bearer ${app.token}` },
        })
      ).json()
    ).revision;
  let changedTo;
  const changed = new Promise((resolve) => (changedTo = resolve));
  const documentRead = /\/api\/architecture\/document\?/;
  await page.route(documentRead, async (route) => {
    const revision = new URL(route.request().url()).searchParams.get(
      "revision",
    );
    if (revision !== (await changed)) return route.continue();
    held();
    await released;
    // Studio may have dropped this read for a newer one meanwhile.
    await route.continue().catch(() => {});
  });
  await document(
    "# Design\n\nStart counting.\n\n## R20 Export totals\n\nWrites them out.\n\n## R21 Import totals\n\nReads them in.\n",
  );
  changedTo(await headNow());
  await heldRead;
  const editCopy = page.getByRole("button", { name: "Edit stored copy" });
  await expect(editCopy).toBeDisabled();
  await expect(reader).not.toContainText("R21 Import totals");
  await page
    .getByRole("button", { name: "Plan records from this document" })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "changed since revision" }),
  ).toBeVisible();
  assert.equal(
    existsSync(join(root, ".pymtheg/design/plan/records/R21.json")),
    false,
  );
  release();
  await page.unroute(documentRead);
  await expect(reader).toContainText("R21 Import totals");
  await expect(editCopy).toBeEnabled();
  await page
    .getByRole("button", { name: "Plan records from this document" })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "Planned from" }),
  ).toContainText("created 1, unchanged 1");
  assert.ok(existsSync(join(root, ".pymtheg/design/plan/records/R21.json")));
  // A reply to an earlier submission is not shown over a later one's: the
  // first plan's reply is held while the page is left, opened again and
  // planned again; released, it changes nothing shown.
  await document(
    "# Design\n\nStart counting.\n\n## R20 Export totals\n\nText.\n\n## R21 Import totals\n\nText.\n\n## R22 Check totals\n\nText.\n\n",
  );
  await expect(reader).toContainText("R22 Check totals");
  let firstHeld, releaseFirst;
  const firstSent = new Promise((resolve) => (firstHeld = resolve)),
    firstReply = new Promise((resolve) => (releaseFirst = resolve));
  let holding = true;
  const planPost = /\/api\/plan-versions$/;
  await page.route(planPost, async (route) => {
    if (route.request().method() !== "POST" || !holding)
      return route.continue();
    holding = false;
    const response = await route.fetch();
    firstHeld();
    await firstReply;
    await route.fulfill({ response }).catch(() => {});
  });
  await page
    .getByRole("button", { name: "Plan records from this document" })
    .click();
  await firstSent;
  await page
    .getByRole("button", { name: "Plan versions", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Documents and decisions", exact: true })
    .click();
  await page
    .locator(".architecture-rows .architecture-row")
    .filter({ hasText: "requirements.md" })
    .click();
  await expect(reader).toContainText("R22 Check totals");
  await page
    .getByRole("button", { name: "Plan records from this document" })
    .click();
  const report = page.getByRole("status").filter({ hasText: "Planned from" });
  await expect(report).toContainText("unchanged 3");
  const lateReply = page.waitForResponse(
    (r) =>
      planPost.test(new URL(r.url()).pathname) &&
      r.request().method() === "POST",
  );
  releaseFirst();
  await lateReply;
  for (let frame = 0; frame < 2; frame++)
    await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(report).toContainText("unchanged 3");
  await expect(report).not.toContainText("created 1");
  await page.unroute(planPost);
  // Each reload restores what was open when it started: one still restoring
  // a record (its record lookup held) does not close a document opened
  // meanwhile, which the next reload restores.
  await page
    .getByRole("button", { name: "Design records", exact: true })
    .click();
  await page
    .getByRole("button", { name: /^Total/ })
    .first()
    .click();
  await expect(linked).toBeVisible();
  let lookupHeld, releaseLookup;
  const lookupSent = new Promise((resolve) => (lookupHeld = resolve)),
    lookupGo = new Promise((resolve) => (releaseLookup = resolve));
  let holdLookup = true;
  const entities = /\/api\/architecture\/entities\?/;
  await page.route(entities, async (route) => {
    if (!holdLookup) return route.continue();
    holdLookup = false;
    lookupHeld();
    await lookupGo;
    await route.continue().catch(() => {});
  });
  await document(
    "# Design\n\nStart counting.\n\n## R20 Export totals\n\nText.\n\n## R21 Import totals\n\nText.\n\n## R22 Check totals\n\nText.\n\n## R23 Sum totals\n\nText.\n\n",
  );
  await lookupSent;
  await expect(page.getByLabel("Stored revision")).toHaveValue(await headNow());
  await expect(
    page.getByRole("button", { name: "Edit planning record" }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Documents and decisions", exact: true })
    .click();
  await page
    .locator(".architecture-rows .architecture-row")
    .filter({ hasText: "requirements.md" })
    .click();
  await expect(reader).toContainText("R23 Sum totals");
  await document(
    "# Design\n\nStart counting.\n\n## R20 Export totals\n\nText.\n\n## R21 Import totals\n\nText.\n\n## R22 Check totals\n\nText.\n\n## R23 Sum totals\n\nText.\n\n## R24 Round totals\n\nText.\n\n",
  );
  await expect(reader).toContainText("R24 Round totals");
  releaseLookup();
  await page.unroute(entities);
  for (let frame = 0; frame < 2; frame++)
    await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(reader).toContainText("R24 Round totals");
  await expect(linked).toHaveCount(0);
  await page.screenshot({
    path: browserEvidence("plan-versions/plan-from-document.png"),
  });
  const shot = browserEvidence("plan-versions/studio-panel.png");
  await mkdir(join(shot, ".."), { recursive: true });
  await page.screenshot({ path: shot, fullPage: true });
  // A planning change reads the Overview again: the new counts never show
  // beside the old progress; it waits as a placeholder for its own answer.
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await expect(versionTile.locator(".overview-headline")).toHaveText(
    / of \d+ done/,
  );
  const shownTotal = Number(
    (
      await designCard.getByRole("button", { name: /records$/ }).innerText()
    ).match(/\d+/)[0],
  );
  let releaseProgress;
  const progressHeld = new Promise((resolve) => (releaseProgress = resolve));
  await page.route(progressPart, async (route) => {
    await progressHeld;
    await route.continue().catch(() => {});
  });
  await createRequirement({ ...options, id: "R90", title: "Refresh" });
  await expect(
    designCard.getByRole("button", {
      name: `${shownTotal + 1} records`,
      exact: true,
    }),
  ).toBeVisible();
  await expect(versionTile.locator(".overview-headline")).toHaveCount(0);
  await expect(versionTile.locator(".overview-skeleton").first()).toBeVisible();
  releaseProgress();
  await page.unroute(progressPart);
  await expect(versionTile.locator(".overview-headline")).toHaveText(
    / of \d+ done/,
  );
  await page.getByRole("button", { name: "Architecture", exact: true }).click();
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
    await page
      .getByRole("button", { name: "Design records", exact: true })
      .click();
    await page
      .getByRole("button", { name: /^Total/ })
      .first()
      .click();
    await expect(linked).toContainText("total (function)");
    await expect(linked).toContainText("kept current as files change");
    await expect(
      linked.getByRole("button", { name: "Re-index code" }),
    ).toHaveCount(0);
    await expect(linked).not.toContainText("code changed");
    const previewTotal = linked.getByRole("button", {
      name: "Preview source for linked total in app.ts",
    });
    const search = linked.getByRole("textbox", { name: "Find code to link" });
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
    await writeFile(
      join(root, "app.ts"),
      "export function startFresh(n: number) { return n + 1; }\nexport function total() { return startFresh(2); }\n",
    );
    await expect(linked).toContainText("code changed");
    await expect(matches).toContainText("startFresh (function)");
    await expect(preview).toHaveCount(0);
    await previewTotal.click();
    await expect(linked.getByRole("region", { name: "Source" })).toContainText(
      "return startFresh(2);",
    );
    await expect(linked).toContainText("code changed");
    await expect(
      matches.getByRole("button", { name: "Link start", exact: true }),
    ).toHaveCount(0);
    // An exact selector can locate the renamed declaration from the new index.
    await linked
      .getByRole("checkbox", { name: "Use a graph selector" })
      .check();
    await search.fill("app.ts:1:18");
    await expect(matches).toContainText("startFresh (function) in app.ts:1:1");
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
