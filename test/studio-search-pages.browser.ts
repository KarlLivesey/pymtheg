// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { planItemDetail } from "../dist/architecture/plan-item-reads.js";
import { architectureHead } from "../dist/architecture/access.js";
import * as edits from "../dist/architecture/edits.js";
import * as imports from "../dist/architecture/imports.js";
import {
  interceptFirst,
  switchedRoute,
  tryAgain,
} from "./browser-intercept.ts";
import {
  findHere,
  openList,
  planFilter,
  planQuestion,
} from "./studio-places.ts";
const root = await mkdtemp(join(tmpdir(), "pym-search-ui-"));
const expect = baseExpect.configure({ timeout: 0 });
let app, browser;
try {
  app = await startStudio({ path: root });
  await imports.importArchitecture(
    app.service.architecture,
    "Search collection",
    [
      {
        path: "catalogue.json",
        text: JSON.stringify({
          types: {},
          functions: Array.from({ length: 15 }, (_, i) => ({
            id: `f${i}`,
            name: `Payment ${i}`,
            owner: `Team ${i}`,
          })),
        }),
      },
      ...Array.from({ length: 125 }, (_, i) => ({
        path: `doc${String(i).padStart(3, "0")}.md`,
        text: `# Design ${i}\nSearchneedle ${i} mentions B13. See SEARCHNEEDLE.\n`,
      })),
      {
        path: "plan.json",
        text: JSON.stringify({
          schema: "pymtheg.plan/v1",
          items: [
            { ...newPlanItem("B13"), title: "Dispatch" },
            { ...newPlanItem("B1"), title: "Receive" },
          ],
        }),
      },
    ],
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
  // Fail each results page once. Retry must preserve the query and any rows.
  const failed = new Set<string>();
  await page.route(
    "**/api/architecture/{plan-list,search-page}?*",
    async (route) => {
      const { pathname, searchParams } = new URL(route.request().url());
      const documents = pathname.endsWith("/search-page");
      const key = pathname + searchParams.get("offset");
      const target = documents
        ? searchParams.get("q") === "Searchneedle"
        : searchParams.get("query") === "Design";
      if (target && !failed.has(key)) {
        failed.add(key);
        await route.fulfill({
          status: 503,
          json: {
            error: documents ? "Search unavailable." : "Records unavailable.",
          },
        });
      } else await route.continue();
    },
  );
  await page.goto(app.url + "&view=editor");
  const search = findHere(page);
  const filters = planFilter(page),
    count = page.locator(".tools .count");
  const showSections = async () => {
    await filters.click();
    await page.getByLabel("Record type").selectOption("heading");
    await page.keyboard.press("Escape");
  };
  await showSections();
  await search.fill("Design");
  const rows = page
    .getByRole("list", { name: "Design records" })
    .getByRole("listitem");
  const alert = page
    .locator(":is(.architecture-list, .plan-list)")
    .getByRole("alert");
  const retry = alert.getByRole("button", {
    name: "Try again",
  });
  await expect(alert).toContainText("Records unavailable.");
  await retry.click();
  // The list is as long as it will be; only lines near what is in view are
  // drawn, and the next page is read when one comes to it.
  await expect(count).toHaveText("125 records");
  await expect(rows.first()).toHaveAttribute("aria-setsize", "125");
  assert.ok((await rows.count()) < 60);
  await search.press("ArrowDown");
  await expect(rows.first().getByRole("button")).toBeFocused();
  await page.keyboard.press("End");
  await expect(alert).toContainText("More of the plan could not be read.");
  await retry.click();
  await expect(rows.last()).toContainText("Design 124");
  await expect(search).toHaveValue("Design");
  await expect(alert).toHaveCount(0);

  // Reading a result on the second page should keep our place in the list.
  const lastRecord = rows.last().getByRole("button");
  const recordPath = "**/api/architecture/record?*";
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await interceptFirst(page, recordPath, async (route) => {
    await held;
    await route.abort();
  });
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    // A phone has the field behind its sign; the panel goes with the focus.
    await filters.press("Enter");
    await search.press("ArrowDown");
    await expect(search).toHaveCount(0);
    await expect(rows.first().getByRole("button")).toBeFocused();
    await page.keyboard.press("End");
    await expect(lastRecord).toBeFocused();
    const started = page.waitForRequest(recordPath);
    await lastRecord.press("Enter");
    await started;
    const opening = page
      .getByRole("status")
      .filter({ hasText: "Opening record “Design 124”" });
    await expect(opening).toBeInViewport();
    const cancel = page.getByRole("button", { name: "Cancel", exact: true });
    await expect(cancel).toBeInViewport();
    await cancel.click();
    await expect(opening).toHaveCount(0);
    await expect(lastRecord).toBeFocused();
  } finally {
    release();
  }
  await interceptFirst(page, recordPath, (route) =>
    route.fulfill({ status: 503, json: { error: "Record unavailable." } }),
  );
  await lastRecord.press("Enter");
  const failedRead = page
    .getByRole("alert")
    .filter({ hasText: "Record unavailable." });
  await expect(failedRead).toBeInViewport();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("button", { name: "Retry opening" }).press("Enter");
  await expect(failedRead).toHaveCount(0);
  const back = page.getByRole("button", {
    // Its name on a phone.
    name: /^(← Back to records|Back to the list)$/,
  });
  // Beside the list the focus stays on the line.
  await expect(lastRecord).toBeFocused();
  await back.press("Enter");
  await expect(lastRecord).toBeFocused();
  await expect(lastRecord).toBeInViewport();
  await expect(count).toHaveText("125 records");
  await expect(search).toHaveValue("Design");

  // On a phone the owner picker travels with the filters, above the rows.
  await page.setViewportSize({ width: 390, height: 844 });
  await filters.press("Enter");
  await page.getByLabel("Record owner").selectOption("documents");
  await filters.press("Enter");
  await expect(filters).toHaveAccessibleName("Filter, 3 chosen");
  await expect(rows.first()).toHaveAttribute("aria-setsize", "125");
  // Each stands below by its name, in one line, and goes by itself.
  const names = page
    .getByRole("group", { name: "What it is filtered by" })
    .getByRole("button");
  await expect(names).toHaveText([
    /^“Design”/,
    /^Document sections/,
    /^documents/,
  ]);
  await names.last().press("Enter");
  await expect(filters).toHaveAccessibleName("Filter, 2 chosen");
  await expect(names.last()).toBeFocused();
  const clear = page.getByRole("button", { name: "Clear filters" });
  await filters.press("Enter");
  await clear.click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  // Narrow the owner choices independently of the record text.
  const findOwner = page.getByRole("searchbox", { name: "Find an owner" });
  await search.fill("Payment");
  await expect(rows).toHaveCount(15);
  await search.press("Enter");
  await expect(rows.first().getByRole("button")).toBeFocused();
  await expect(rows.first()).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("ArrowUp");
  await expect(search).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(filters).toBeFocused();
  await page.keyboard.press("/");
  await expect(search).toBeFocused();
  await page.getByRole("button", { name: "Next owners" }).click();
  await expect(page.getByLabel("Record owner")).toContainText("Team 9");
  await findOwner.fill("TEAM 14");
  await expect(rows).toHaveCount(15);
  await page.getByLabel("Record owner").selectOption("Team 14");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(/Payment 14.*f14.*Team 14/);
  await page.setViewportSize({ width: 1440, height: 1000 });
  // The same menu at any width, with what was typed in it.
  const desktopOwner = page
    .getByRole("group", { name: "Filter", exact: true })
    .getByRole("searchbox", { name: "Find an owner" });
  await expect(desktopOwner).toHaveValue("TEAM 14");
  await desktopOwner.fill("team 7");
  await desktopOwner.press("Enter");
  await expect(rows.first()).toContainText(/Payment 7.*f7.*Team 7/);
  await page.keyboard.press("Escape");
  await search.press("Enter");
  await expect(rows.first().getByRole("button")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator(".architecture-detail h2").first()).toHaveText(
    "Payment 7 f7",
  );
  // An open panel whose button goes out of sight takes nothing along.
  await filters.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(filters).toHaveCount(0);
  await expect(page.locator(".architecture-detail h2").first()).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await filters.press("Escape");
  await back.click();
  await expect(search).toHaveValue("Payment");

  // Clearing a document search must leave the record search and owner intact.
  const documentsTab = page.getByRole("link", {
    name: "Documents",
    exact: true,
  });
  await documentsTab.click();
  await expect(clear).toHaveCount(0);
  await search.fill("Nowhere at all");
  await expect(
    page.getByRole("heading", { name: "Nothing matches “Nowhere at all”" }),
  ).toBeVisible();
  await search.fill("DOC124");
  await expect(page.getByRole("button", { name: /doc124\.md/ })).toBeVisible();
  await clear.click();
  await openList(page);
  await expect(search).toHaveValue("Payment");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Team 7");
  await filters.click();
  await desktopOwner.fill("team");
  await clear.click();
  await filters.click();
  await expect(desktopOwner).toHaveValue("");
  await page.keyboard.press("Escape");

  // Enter before the first page arrives still opens the exact ID, ahead
  // of mentions. Back returns to that result with the query intact.
  const submitEarly = async (
    pattern: string,
    query: string,
    key = "Enter",
    go = () => Promise.resolve(),
  ) => {
    let resume!: () => void;
    const waiting = new Promise<void>((resolve) => {
      resume = resolve;
    });
    await interceptFirst(page, pattern, async (route) => {
      await waiting;
      await route.continue();
    });
    try {
      await go();
      await search.fill(query);
      await search.press(key);
    } finally {
      resume();
    }
  };
  await submitEarly("**/api/architecture/plan-list?*query=B13", "B13");
  await expect(back).toBeVisible();
  await expect(page.locator(".architecture-detail h2").first()).toHaveText(
    "Dispatch",
  );
  await back.press("Enter");
  await expect(search).toHaveValue("B13");
  await expect(rows.first().getByRole("button")).toBeFocused();
  await expect(rows.first()).toContainText(/Dispatch.*B13/);
  // Down focuses an exact match without opening it.
  await submitEarly(
    "**/api/architecture/plan-list?*query=B1",
    "B1",
    "ArrowDown",
  );
  await expect(rows.first().getByRole("button")).toBeFocused();
  await expect(rows.first()).toContainText(/Receive.*B1/);
  await rows.first().getByRole("button").click();
  await expect(page.locator(".architecture-detail h2").first()).toHaveText(
    "Receive",
  );
  await back.click();

  // A shortcut resets its destination, even when opened from another tab.
  await search.fill("Payment");
  // Neither the titles nor what the texts say is there yet.
  const documents = page
    .getByRole("list", { name: "Documents", exact: true })
    .getByRole("button");
  await submitEarly(
    "**/api/architecture/document-titles?*",
    "doc124",
    "Enter",
    () => documentsTab.click(),
  );
  const lastDocument = page.getByRole("button", { name: /doc124\.md/ });
  await expect(lastDocument).toBeFocused();
  await submitEarly(
    "**/api/architecture/search-page?*q=mentions*",
    "mentions B13",
    "ArrowDown",
  );
  await expect(documents.first()).toBeFocused();
  await search.fill("doc124");
  await page.getByText("Counts and imported sections", { exact: true }).click();
  await page
    .getByRole("button", { name: "Browse all imported sections" })
    .click();
  await expect(search).toHaveValue("");
  await expect(count).toHaveText("125 records");
  await documentsTab.click();
  await expect(search).toHaveValue("doc124");
  await expect(count).toHaveText("1 document");
  const retrySearch = alert.getByRole("button", {
    name: "Retry document search",
  });
  const more = page.getByRole("button", {
    name: "Show more documents",
    exact: true,
  });
  await search.fill("Searchneedle");
  await expect(alert).toContainText("Search unavailable.");
  await expect(count).toBeEmpty();
  await expect(documents).toHaveCount(0);
  await retrySearch.click();
  await expect(count).toHaveText("100 of 125 documents");
  await expect(documents).toHaveCount(100);
  await more.click();
  await expect(alert).toContainText("Couldn’t load more document matches.");
  await expect(count).toHaveText("100 of 125 documents");
  await expect(documents).toHaveCount(100);
  await expect(search).toHaveValue("Searchneedle");
  await retrySearch.click();
  await expect(count).toHaveText("125 documents");
  // What stands at the end of a long list is shown there: the page stays.
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Pymtheg’s own files" }).click();
  await expect(page.locator("#own-files > summary")).toBeFocused();
  await expect(page.locator("#own-files")).toBeInViewport({ ratio: 0.95 });
  await expect(page.locator(".where")).toBeInViewport({ ratio: 1 });
  await expect(documents).toHaveCount(125);
  await expect(alert).toHaveCount(0);
  await expect(more).toHaveCount(0);
  await search.press("ArrowDown");
  await expect(documents.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(documents.nth(1)).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(documents.first()).toBeFocused();
  await page.keyboard.press("PageDown");
  await expect(documents.nth(10)).toBeFocused();
  // Another writer saves: all that was found stays, with the focus, until as
  // much of it is read again.
  await page.evaluate(() => {
    const seen = window as unknown as { fewest: number };
    const list = document.querySelector(".architecture-rows")!;
    seen.fewest = list.childElementCount;
    new MutationObserver(() => {
      seen.fewest = Math.min(seen.fewest, list.childElementCount);
    }).observe(list, { childList: true });
  });
  const lastRead = page.waitForResponse(/search-page\?.*offset=100/);
  const { service } = app;
  const change = async (words: string) =>
    edits.editArchitectureDocument(
      service.architecture,
      (await architectureHead(service.architecture))!,
      "doc000.md",
      `# Design 0\n${words}\n`,
      "Change the first one",
      new AbortController().signal,
      false,
      undefined,
      "Test",
    );
  const named = "Searchneedle 0 mentions B13. See SEARCHNEEDLE again.";
  await change(named);
  await (await lastRead).finished();
  await expect(count).toHaveText("125 documents");
  await expect(documents.nth(10)).toBeFocused();
  assert.equal(
    await page.evaluate(() => (window as unknown as { fewest: number }).fewest),
    125,
  );
  // One that no longer matches is gone, and does not come back while the next
  // change is read, nor when that fails.
  await change("Nothing to find.");
  await expect(count).toHaveText("124 documents");
  let fail = () => {};
  const failing = new Promise<void>((resolve) => (fail = resolve));
  const searches = /\/api\/architecture\/search-page/;
  await page.route(searches, async (route) => {
    await failing;
    await route.fulfill({
      status: 503,
      json: { error: "Search unavailable." },
    });
  });
  const readAgain = page.waitForRequest(searches);
  await change(named);
  await readAgain;
  await expect(count).toHaveText("124 documents");
  await expect(documents).toHaveCount(124);
  fail();
  await expect(alert).toContainText("Search unavailable.");
  await expect(documents).toHaveCount(124);
  await page.unroute(searches);
  await retrySearch.click();
  await expect(search).toBeFocused();
  await expect(count).toHaveText("125 documents");
  await documents.nth(10).focus();
  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("Searchneedle");
  await lastDocument.click();
  const detail = page.locator(".architecture-detail");
  await expect(detail).toContainText("Searchneedle 124");
  await detail.getByRole("button", { name: "Show match in source" }).click();
  await expect(detail.locator("mark")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(detail.locator("mark")).toHaveText("SEARCHNEEDLE");
  // A new record is not of the document that was open.
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("New record");
  await expect(page.locator("[role=option][aria-selected=true]")).toHaveText(
    /^New record/,
  );
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("What it is called")).toBeFocused();
  await expect(page).toHaveURL(/#view=plan(?!.*doc=)/);
  await page.goBack();
  await expect(detail).toContainText("Searchneedle 124");
  // The plan's list while the plan changes under it: the focus stays with its
  // record, and goes to the one in its place when that is gone.
  const hashOf = async (item: string) =>
    (await planItemDetail({ root, item })).contentHash;
  const step = (n: number) => ({ item: `N${n}`, title: `Step ${n}` });
  // By what it is called: one that waits for it has its name too.
  const line = (text: string) =>
    page.locator(".plan-row", {
      has: page.locator(".plan-row-name", { hasText: text }),
    });
  await changePlanVersion({
    root,
    source: "Test",
    action: "start",
    id: "v1",
    items: [1, 2, 3, 4, 5, 6, 7, 8].map(step),
  });
  await openList(page);
  await back.click();
  await clear.click();
  const next = planQuestion(page, "Next to build");
  await next.click();
  await expect(next).toHaveAttribute("aria-current", "true");
  // All of it can begin, and that stands above them.
  const begin = page.locator(".plan-row");
  await expect(begin).toHaveCount(8);
  await line("Step 6").focus();
  await changePlanVersion({ root, source: "Test", action: "drop", item: "N2" });
  await expect(begin).toHaveCount(7);
  await expect(line("Step 6")).toBeFocused();
  await changePlanVersion({ root, source: "Test", action: "drop", item: "N6" });
  await expect(begin).toHaveCount(6);
  await expect(line("Step 7")).toBeFocused();
  // Only filters that do something here are offered.
  await filters.click();
  await expect(page.getByLabel("Record group")).toHaveCount(0);
  await expect(page.getByLabel("Record type")).toBeVisible();
  await expect(page.getByLabel("Record status")).toHaveCount(0);
  await page.keyboard.press("Escape");
  // Far down, the rows stay until the new ones are there.
  await planQuestion(page, "All records").click();
  await showSections();
  await expect(count).toHaveText("125 records");
  await rows.first().getByRole("button").focus();
  await page.keyboard.press("End");
  await expect(line("Design 124")).toBeFocused();
  await page.evaluate(() => {
    const seen = window as unknown as { blank: number };
    seen.blank = 0;
    new MutationObserver(() => {
      if (!document.querySelector(".plan-list button.plan-row")) seen.blank++;
    }).observe(document.querySelector(".plan-list")!, {
      childList: true,
      subtree: true,
    });
  });
  const again = page.waitForResponse("**/api/architecture/plan-list?*");
  await changePlanVersion({ root, source: "Test", action: "drop", item: "N3" });
  await (await again).finished();
  await expect(line("Design 124")).toBeFocused();
  assert.equal(
    await page.evaluate(() => (window as unknown as { blank: number }).blank),
    0,
  );
  // A reload opens the list where it was left.
  for (let i = 0; i < 3; i++) await page.keyboard.press("PageUp");
  await expect(line("Design 94")).toBeFocused();
  await expect(line("Design 94")).toBeInViewport();
  await page.reload();
  await expect(line("Design 94")).toBeInViewport();
  // A line pressed after Back opens while the plan is read again.
  await line("Design 94").click();
  await expect(back).toBeVisible();
  let answer = () => {};
  const waiting = new Promise<void>((resolve) => (answer = resolve));
  const overview = /\/api\/architecture\?summary/;
  await page.route(overview, async (route) => {
    await waiting;
    await route.continue();
  });
  const reading = page.waitForRequest(overview);
  await changePlanVersion({
    root,
    source: "test",
    action: "plan",
    items: [{ ...step(9), connections: [{ kind: "depends-on", to: "N1" }] }],
  });
  await reading;
  await page.goBack();
  await expect(back).toHaveCount(0);
  await line("Design 93").click();
  await expect(detail).toContainText("Design 93");
  // It is read again too, as the plan now has it.
  const read = page.waitForResponse("**/api/architecture/record?*");
  answer();
  await (await read).finished();
  await page.unroute(overview);
  await expect(detail).toContainText("Design 93");
  await page.goBack();
  await expect(line("Design 93")).toBeFocused();
  // What waits says for what, and leads there.
  await clear.click();
  await planQuestion(page, "Next to build").click();
  await line("Step 9").click();
  await expect(detail).toContainText("Waits for");
  await expect(detail).toContainText("Step 1 N1");
  // It says so all the while another writer saves and it is read again.
  await detail.evaluate((e) => {
    const seen = window as unknown as { gaps: number };
    seen.gaps = 0;
    new MutationObserver(() => {
      if (!/Waits for.*Step 1 N1/.test(e.textContent)) seen.gaps++;
    }).observe(e, { childList: true, subtree: true, characterData: true });
  });
  const waitsRead = page.waitForResponse(/record-in-version\?/);
  await changePlanVersion({
    root,
    source: "Test",
    action: "plan",
    items: [step(10)],
  });
  await (await waitsRead).finished();
  await expect(line("Step 10")).toBeVisible();
  await expect(detail.getByText("History", { exact: true })).toHaveCount(1);
  assert.equal(
    await page.evaluate(() => (window as unknown as { gaps: number }).gaps),
    0,
  );
  await detail.getByRole("button", { name: "Step 1 N1" }).first().click();
  await expect(
    detail.getByRole("heading", { name: "Step 1", exact: true }),
  ).toBeVisible();
  await expect(detail).not.toContainText("Waits for");
  // A record is changed where it stands: shown at once, taken back by one
  // key, and never over what someone else wrote meanwhile.
  const heading = detail.getByRole("heading", { level: 2 });
  await heading.click();
  await page.keyboard.type(" at last");
  await page.keyboard.press("Enter");
  await expect(heading).toContainText("Step 1 at last");
  await expect(line("Step 1 at last")).toBeVisible();
  await page.locator("main").focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(line("Step 1 at last")).toHaveCount(0);
  await expect(heading).toHaveText(/^Step 1\b/);
  await heading.click();
  await page.keyboard.type(" mine");
  await changePlanVersion({
    root,
    source: "Test",
    action: "plan",
    items: [{ item: "N1", title: "Theirs", expectedHash: await hashOf("N1") }],
  });
  await expect(line("Theirs")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(heading).toContainText("Theirs");
  await expect(
    detail.getByRole("alert").filter({ hasText: "“Step 1 mine” was not kept" }),
  ).toBeVisible();
  // It takes the place of what is seen, not of a change after that.
  await page.route(
    "**/api/architecture/plan",
    async (route) => {
      await changePlanVersion({
        root,
        source: "Test",
        action: "plan",
        items: [
          { item: "N1", title: "A third", expectedHash: await hashOf("N1") },
        ],
      });
      await route.continue();
    },
    { times: 1 },
  );
  const mine = detail.getByRole("button", { name: "Use mine instead" });
  await mine.click();
  await expect(heading).toContainText("A third");
  await mine.click();
  await expect(heading).toContainText("Step 1 mine");
  await expect(line("Step 1 mine")).toBeVisible();
  // A design file that cannot be read is nobody's change: it is named, and
  // what was typed is there to be saved once it can.
  const file = join(root, ".pymtheg/design/plan/records/N8.json");
  const whole = await readFile(file, "utf8");
  await page.route(
    "**/api/architecture/plan",
    async (route) => {
      await writeFile(file, `<<<<<<< HEAD\n${whole}`);
      await route.continue();
    },
    { times: 1 },
  );
  await heading.click();
  await page.keyboard.type(" once more");
  await page.keyboard.press("Enter");
  const refusal = detail
    .getByRole("alert")
    .filter({ hasText: "“Step 1 mine once more” was not kept" });
  await expect(refusal).toContainText("records/N8.json");
  await expect(mine).toHaveCount(0);
  await writeFile(file, whole);
  await refusal.getByRole("button", { name: "Try again" }).click();
  await expect(detail.getByLabel("title", { exact: true })).toHaveValue(
    "Step 1 mine once more",
  );
  // What another writes meanwhile is not written over by trying again, and a
  // press on it brings back one's own words.
  const setTitle = async (title: string) => {
    await changePlanVersion({
      root,
      source: "Test",
      action: "plan",
      items: [{ item: "N1", title, expectedHash: await hashOf("N1") }],
    });
    await expect(line(title)).toBeVisible();
  };
  await setTitle("A fourth");
  await page.keyboard.press("Enter");
  await expect(mine).toBeVisible();
  await expect(heading).toContainText("A fourth");
  await heading.click();
  await expect(detail.getByLabel("title", { exact: true })).toHaveValue(
    "Step 1 mine once more",
  );
  await page.keyboard.press("Escape");
  await setTitle("Step 1 mine");
  // What is being written is not lost without a word.
  await heading.click();
  await page.keyboard.type(" and more");
  const asks = page.waitForEvent("dialog");
  void page.evaluate(() => location.reload()).catch(() => {});
  const leaving = await asks;
  assert.equal(leaving.type(), "beforeunload");
  await leaving.dismiss();
  await expect(detail.getByLabel("title", { exact: true })).toHaveValue(
    "Step 1 mine and more",
  );
  // Nor on the way through other places, or with the page: it stands in its
  // field again, until it is kept or thrown away.
  await page.goBack();
  await expect(detail.getByLabel("title", { exact: true })).toHaveCount(0);
  await page.goForward();
  const field = detail.getByLabel("title", { exact: true });
  await expect(field).toHaveValue("Step 1 mine and more");
  page.once("dialog", (dialog) => void dialog.accept());
  await page.reload();
  await expect(field).toHaveValue("Step 1 mine and more");
  await field.focus();
  // What is saved next waits for what is being saved, and begins from that.
  let saveGoes = () => {};
  const saveHeld = new Promise<void>((resolve) => (saveGoes = resolve));
  await page.route(
    "**/api/architecture/plan",
    async (route) => {
      await saveHeld;
      await route.continue();
    },
    { times: 1 },
  );
  await page.keyboard.press("Enter");
  await detail.getByRole("button", { name: "Add to this record" }).click();
  await detail.getByRole("menuitem", { name: "Who does it" }).click();
  await detail.getByLabel("owner", { exact: true }).fill("Ann");
  await page.keyboard.press("Enter");
  saveGoes();
  await expect(page.getByText(/^Changed the owner of /)).toBeVisible();
  await expect(heading).toContainText("Step 1 mine and more");
  await expect(detail.locator('[data-field="owner"]')).toContainText("Ann");
  await back.click();
  await planQuestion(page, "All records").click();
  await showSections();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => scrollTo(0, 0));
  // The line itself, not whichever is drawn first while the width changes.
  await page
    .locator(".plan-row", { has: page.getByTitle("Design 0", { exact: true }) })
    .focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("PageDown");
  await expect(line("Design 50")).toBeInViewport();
  await page.reload();
  await expect(line("Design 50")).toBeInViewport();
  // Where a record takes the place of the list, every way back puts its line
  // where it was, and the focus on it.
  for (const width of [390, 1024]) {
    await page.setViewportSize({ width, height: 844 });
    const chosen = line("Design 60");
    // A person's own scrolling: until then the page keeps its place.
    // A turn of the wheel can arrive after what follows it: it is waited for.
    await page.mouse.move(200, 400);
    await page.evaluate(() => {
      (window as unknown as { turned: Promise<unknown> }).turned = new Promise(
        (resolve) =>
          addEventListener("scroll", resolve, { capture: true, once: true }),
      );
    });
    await page.mouse.wheel(0, 40);
    await page.evaluate(
      () => (window as unknown as { turned: Promise<unknown> }).turned,
    );
    await page
      .getByRole("list", { name: "Design records" })
      .evaluate((list) => {
        const top = 60 * list.firstElementChild!.getBoundingClientRect().height;
        for (const by of [document.querySelector("main")!, window])
          by.scrollTo({ top });
      });
    await chosen.focus();
    const top = async () => (await chosen.boundingBox())!.y;
    const before = await top();
    for (const way of ["button", "Back", "Back again", "Escape"]) {
      // Forward goes into the record that Back came out of.
      if (way === "Back again") await page.goForward();
      else await chosen.click();
      await expect(back).toBeVisible();
      // On a phone it takes the list's place; on a tablet it lies over it.
      await expect(rows.first()).toBeVisible({ visible: width > 700 });
      if (way === "button") await back.click();
      else if (way.startsWith("Back")) await page.goBack();
      else {
        await back.focus();
        await page.keyboard.press("Escape");
        // Beside its line it goes there first, and is closed from it.
        if (width > 700) {
          await expect(chosen).toBeFocused();
          await page.keyboard.press("Escape");
        }
      }
      await expect(back).toHaveCount(0);
      await expect(chosen).toBeFocused();
      assert.ok(
        Math.abs((await top()) - before) < 1.5,
        `${way} at ${width}: ${before}, now ${await top()}`,
      );
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  // Rows that cannot be read are not made up for with another filter's, and
  // the reason stands where one sees it.
  const lists = "**/api/architecture/plan-list?*";
  const notRead = await switchedRoute(page, lists, (route) => route.abort());
  notRead.on();
  await planQuestion(page, "Done").click();
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(rows).toHaveCount(0);
  await tryAgain(page, [notRead], () =>
    alert.getByRole("button", { name: /^Try again/ }).click(),
  );
  await expect(alert).toHaveCount(0);
  await expect(page.getByText("No record matches these filters")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).first().click();
  // One that the network broke off is asked again by itself.
  await page.route(lists, (route) => route.abort(), { times: 1 });
  const broken = page.waitForEvent("requestfailed");
  await planQuestion(page, "All records").click();
  await broken;
  await expect(rows.first()).toBeVisible();
  await expect(alert).toHaveCount(0);
  // Neither the tools nor their menu are wider than the window.
  for (const width of [320, 390, 600, 680, 900, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await filters.click();
    const panel = await page
      .getByRole("group", { name: "Filter", exact: true })
      .boundingBox();
    assert.ok(
      panel && panel.x >= 0 && panel.x + panel.width <= width,
      `Filters at ${width}: ${JSON.stringify(panel)}`,
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      width,
    );
    await page.keyboard.press("Escape");
  }
  await page.screenshot({
    path: browserEvidence("product-audit/search-last-page.png"),
    fullPage: true,
  });
  console.log(
    "Full-text search exposes all 125 results and opens the final document through bounded pages.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
