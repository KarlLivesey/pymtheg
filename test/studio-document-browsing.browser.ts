// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import {
  expect as baseExpect,
  type Locator,
  type Route,
} from "@playwright/test";
import { switchedRoute, tryAgain } from "./browser-intercept.ts";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { startStudio } from "../dist/studio/server.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { browserEvidence } from "./browser-evidence.ts";
import * as studio from "../dist/studio/service.js";
import { architectureHead } from "../dist/architecture/access.js";
import * as edits from "../dist/architecture/edits.js";
import { architectureDocument } from "../dist/architecture/store-document.js";
import * as imports from "../dist/architecture/imports.js";
import { openMap } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-document-browsing-"));
let app, browser;
try {
  await writeFile(
    join(root, "long.pym"),
    Array.from({ length: 60 }, (_, i) => `type Piece${i} = Int\n`).join(""),
  );
  app = await startStudio({ path: root });
  const signal = new AbortController().signal;
  const imported = await imports.importArchitecture(
    app.service.architecture,
    "Design",
    [
      {
        path: "design.md",
        text:
          "# Project design\n\nRetain the **decision** in `log.db`, e.g. per [entry](https://example.com).\n\n" +
          "## D1 Keep history\n\n" +
          "| Record | Owner | Status | Acceptance | Evidence | Revision |\n" +
          "|---|---|---|---|---|---|\n" +
          "| D1 | documents | retained-unverified | history-kept | decision-log-entry | first-revision-identifier |\n",
      },
      {
        path: "notes.rst",
        text: "Notes\n=====\n\n0 <= width*height*depth < limit\n",
      },
      {
        path: "catalogue.json",
        text: JSON.stringify({
          functions: [],
          types: { Box: { rule: "0 <= width*height*depth < limit" } },
        }),
      },
    ],
    signal,
  );
  const recordId = "retain-decisions-over-time";
  const saved = await studio.savePlanItem(
    app.service,
    imported.id,
    { ...newPlanItem(recordId), title: "Retain decisions" },
    "Plan",
    signal,
    undefined,
    "Test",
  );
  const original = await architectureDocument(
    app.service.architecture,
    saved.id,
    ".pymtheg-sources.json",
  );
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    }),
    page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  const rows = page.locator(".architecture-rows .architecture-row");
  await expect(rows.filter({ hasText: "design.md" })).toBeVisible();
  await expect(rows.first()).toBeInViewport({ ratio: 1 });
  // By their titles, or by the file's name where there is none. What a title
  // says stands before what only the text says.
  await expect(rows.locator("strong")).toHaveText([
    "catalogue.json",
    "Project design",
    "Notes",
  ]);
  await page.getByLabel("Search architecture").fill("limit");
  await expect(rows.locator("strong")).toHaveText(["catalogue.json", "Notes"]);
  await page.getByLabel("Search architecture").fill("notes");
  await expect(rows.locator("strong").first()).toHaveText("Notes");
  await page.getByRole("button", { name: "Clear filters" }).click();
  const counts = page.getByText("Counts and imported sections");
  await counts.click();
  // Imported sections are links; "Add planning record" is in the plan: here no
  // action stands out.
  await expect(
    page
      .getByRole("list", { name: "First imported sections" })
      .getByRole("button"),
  ).toHaveText(["Project design", "D1 Keep history", "Notes"]);
  await expect(
    page.locator(".architecture-workspace .button.primary:visible"),
  ).toHaveCount(0);
  // Browsing them lists each section by name and, for a Markdown section,
  // its first paragraph as plain text, whatever the markup: emphasis, code,
  // links and an "e.g." whole, and a declared ID keeping its title. Any
  // other summary (a reStructuredText section's) is its text exactly: the
  // rule keeps its stars.
  const rule = "0 <= width*height*depth < limit";
  await page
    .getByRole("button", { name: "Browse all imported sections" })
    .press("Enter");
  await expect(page.getByLabel("Search architecture")).toBeFocused();
  const sections = page
    .getByRole("list", { name: "Design records" })
    .getByRole("listitem");
  await expect(sections.locator(".plan-row-name")).toHaveText([
    "Project designRetain the decision in log.db, e.g. per entry.",
    "D1 Keep history",
    new RegExp("^Notes[^]*" + rule.replace(/[*]/g, "\\*")),
  ]);
  // A section's detail shows its summary whole, read the same way: its
  // markup rendered, never shown as characters.
  await sections.first().click();
  await expect(page.locator(".plan-row").first()).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(
    page.locator(".architecture-detail h2").first(),
  ).toBeInViewport();
  const summary = page.locator(".architecture-detail .record-summary");
  await expect(summary.getByRole("heading")).toHaveText([
    "Project design",
    "D1 Keep history",
  ]);
  await expect(summary.locator("p").first()).toHaveText(
    "Retain the decision in log.db, e.g. per entry.",
  );
  await expect(summary.locator("strong")).toHaveText("decision");
  // A wide table scrolls on its own at phone width: the panel keeps its.
  await page.setViewportSize({ width: 390, height: 1000 });
  await expect(summary.locator(".document-table table")).toHaveCount(1);
  const [wide, shown] = await page
    .locator(".architecture-detail")
    .evaluate((e) => [e.scrollWidth, e.clientWidth] as const);
  assert.ok(wide <= shown, `the detail panel is ${wide} px wide in ${shown}`);
  // The phone reader replaces the results and returns to the opening row.
  const back = page.getByRole("button", { name: "Back to the list" });
  const records = page.locator(".plan-row");
  await back.click();
  await records.nth(1).press("Enter");
  await expect(back).toBeFocused();
  await expect(
    page.locator(".architecture-detail h2").first(),
  ).toBeInViewport();
  await back.press("Enter");
  await expect(records.nth(1)).toBeFocused();
  await expect(records.nth(1)).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1440, height: 1000 });
  // A summary from structured source is its text exactly: a catalogue
  // rule's "*" is multiplication, never emphasis.
  await page.getByRole("button", { name: /^Filters/ }).click();
  await page
    .getByRole("combobox")
    .filter({ hasText: "All kinds" })
    .selectOption({ label: "All kinds" });
  await page.keyboard.press("Escape");
  // A long planning ID stays available in full, even without clipboard access.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined });
  });
  await sections.filter({ hasText: "Retain decisions" }).click();
  await page.getByRole("button", { name: "Copy record ID" }).press("Enter");
  const manual = page.getByLabel("Copy manually");
  await expect(manual).toBeFocused();
  await expect(manual).toHaveValue(recordId);
  const box = sections.filter({ hasText: "Box" });
  await expect(box.locator(".plan-row-gist")).toHaveText(rule);
  await box.click();
  // Its summary itself (not the raw type definition below it).
  await expect(summary).toHaveText(rule);
  await expect(manual).toHaveCount(0);
  await expect(summary.locator("em")).toHaveCount(0);
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  // Only the user's design documents belong in the default list.
  await expect(rows).toHaveCount(3);
  await page.getByText("Pymtheg’s own files", { exact: false }).click();
  const workspace = page.getByRole("region", { name: "Pymtheg’s own files" });
  await workspace
    .getByRole("button", { name: ".pymtheg-sources.json", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Retained document", exact: true }),
  ).toContainText("pymtheg.sources/v1");
  await expect(
    page.getByRole("button", { name: "Edit", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText("Managed by Pymtheg", { exact: false }),
  ).toBeVisible();
  assert.equal(
    (
      await architectureDocument(
        app.service.architecture,
        saved.id,
        ".pymtheg-sources.json",
      )
    ).text,
    original.text,
  );
  // A document read far down is come back to where it was, through Plan as
  // through any other place, and by one step.
  await edits.editArchitectureDocument(
    app.service.architecture,
    (await architectureHead(app.service.architecture))!,
    "long.md",
    "# Long\n" + "\nWhy it is so, at some length.\n".repeat(150),
    "Add a long one",
    signal,
    true,
    undefined,
    "Test",
  );
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole("link", { name: "Documents", exact: true }).click();
    await rows.filter({ hasText: "long.md" }).click();
    const reader = page.locator(".architecture-detail");
    await expect(reader).toContainText("at some length");
    await expect(page).toHaveURL(/#view=documents&doc=long\.md$/);
    const place = () => reader.evaluate((e) => Math.round(e.scrollTop));
    await reader.evaluate((e) => e.scrollTo({ top: 1500 }));
    await expect.poll(place).toBe(1500);
    for (const via of ["Plan", "Home"]) {
      await page.getByRole("link", { name: via, exact: true }).click();
      await expect(
        page.getByRole("heading", { level: 1, name: via, exact: true }),
      ).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(/#view=documents&doc=long\.md$/);
      await expect.poll(place).toBe(1500);
    }
  }
  // While others write, what is read stays as it is.
  const reading = page.locator(".document-reader");
  await reading.evaluate((e) => {
    e.dataset.seen = "yes";
    // Nor is the newest called an earlier one while it is read again.
    const seen = window as unknown as { earlier: number };
    seen.earlier = 0;
    new MutationObserver(() => {
      if (document.querySelector("main")!.textContent.includes("an earlier"))
        seen.earlier++;
    }).observe(document.querySelector("main")!, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
  const long = (await architectureHead(app.service.architecture))!;
  const readAgain = page.waitForResponse("**/api/architecture/document?*");
  await edits.editArchitectureDocument(
    app.service.architecture,
    (await architectureHead(app.service.architecture))!,
    "other.md",
    "# Another\n",
    "Add another one",
    signal,
    true,
    undefined,
    "Test",
  );
  await (await readAgain).finished();
  await expect(reading).toHaveAttribute("data-seen", "yes");
  await expect
    .poll(() =>
      page
        .locator(".architecture-detail")
        .evaluate((e) => Math.round(e.scrollTop)),
    )
    .toBe(1500);
  assert.equal(
    await page.evaluate(
      () => (window as unknown as { earlier: number }).earlier,
    ),
    0,
  );
  // Out of an earlier version one comes to the document one was reading.
  await page.evaluate((rev) => {
    location.hash = `view=documents&doc=long.md&rev=${rev}`;
  }, long);
  await page
    .getByRole("button", { name: "Back to the current version" })
    .click();
  await expect(page).toHaveURL(/#view=documents&doc=long\.md$/);
  await expect(page.locator(".architecture-detail")).toContainText(
    "at some length",
  );
  // Where the list has gone, its filter has too, and one way leads back: to
  // the list, also when one has been on the map before.
  await openMap(page);
  await expect(page.locator(".map-view")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: "Search everything" }).fill("long");
  await page.getByRole("option").filter({ hasText: "long.md" }).first().click();
  await expect(page.locator(".document-reader")).toBeVisible();
  await expect(page.locator(".tools")).toBeHidden();
  await expect(page.getByRole("button", { name: /^Back to/ })).toHaveText([
    "← Documents",
  ]);
  // And to the record, which does not lie over the way there.
  await page.evaluate(
    ([rev, id]) => {
      location.hash = `view=plan&record=plan:${id}&rev=${rev}`;
    },
    [long, recordId],
  );
  await expect(
    page.getByRole("heading", { name: "Retain decisions" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Back to the current version" })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`#view=plan&record=plan:${recordId}$`),
  );
  // So is whatever else scrolls, by one's own press and by Forward and Back:
  // the list of documents, which the open one hides, and the source editor.
  await imports.importArchitecture(
    app.service.architecture,
    "More",
    Array.from({ length: 40 }, (_, i) => ({
      path: `more/${i + 10}.md`,
      text: `# More ${i}\n`,
    })),
    signal,
  );
  const main = page.locator("main");
  const down = (part: Locator) => part.evaluate((e) => Math.round(e.scrollTop));
  await page.setViewportSize({ width: 1024, height: 500 });
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await expect(rows.filter({ hasText: "more/49.md" })).toBeAttached();
  await main.evaluate((e) => e.scrollTo({ top: 900 }));
  await expect.poll(() => down(main)).toBe(900);
  const area = (await main.boundingBox())!;
  // Another writer saves, and what is pressed or closed meanwhile meets the
  // end of the reading that follows: both answers are let go at once.
  await page.evaluate(() => {
    const held: (() => void)[] = [];
    const real = Response.prototype.json;
    Response.prototype.json = async function () {
      const answer: unknown = await real.call(this);
      if (/\/architecture(\?summary|\/document\?)/.test(this.url))
        await new Promise<void>((go) => held.push(go));
      return answer;
    };
    Object.assign(window, {
      held,
      letGo: (last: boolean) => {
        if (last) Response.prototype.json = real;
        for (const go of held.splice(0)) go();
      },
    });
  });
  const held = (n: number) =>
    page.waitForFunction(
      (n) => (window as unknown as { held: unknown[] }).held.length === n,
      n,
    );
  const letGo = (last = false) =>
    page.evaluate(
      (last) =>
        (window as unknown as { letGo: (last: boolean) => void }).letGo(last),
      last,
    );
  const writeAnother = async (path: string) =>
    edits.editArchitectureDocument(
      app!.service.architecture,
      (await architectureHead(app!.service.architecture))!,
      path,
      "# Another\n",
      "Add another one",
      signal,
      true,
      undefined,
      "Test",
    );
  await writeAnother("more/90.md");
  await held(1);
  await main.evaluate((e) => e.scrollTo({ top: 700 }));
  await expect.poll(() => down(main)).toBe(700);
  await page.mouse.click(area.x + 200, area.y + 300);
  await held(2);
  // One scrolls on while the pressed document is read: the last place counts.
  await main.evaluate((e) => e.scrollTo({ top: 900 }));
  await expect.poll(() => down(main)).toBe(900);
  await letGo();
  // It stays, and is read again as it is now.
  await held(1);
  await letGo();
  await expect(page).toHaveURL(/doc=more\/\d+\.md$/);
  await writeAnother("more/91.md");
  await held(1);
  await page.goBack();
  await letGo(true);
  await expect(page).toHaveURL(/#view=documents$/);
  await expect(page.locator(".document-reader")).toHaveCount(0);
  await page.goForward();
  await expect(rows.first()).toBeHidden();
  for (const again of [false, true]) {
    if (again) {
      await page.goForward();
      await expect(rows.first()).toBeHidden();
    }
    await page.goBack();
    await expect(page).toHaveURL(/#view=documents$/);
    await expect.poll(() => down(main)).toBe(900);
  }
  const source = page.getByRole("region", {
    name: "Specification source scroll area",
  });
  await page.getByRole("link", { name: "Designs", exact: true }).click();
  await expect(source).toBeVisible();
  await source.evaluate((e) => e.scrollTo({ top: 120 }));
  await expect.poll(() => down(source)).toBe(120);
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(source).toHaveCount(0);
  await page.goBack();
  await expect.poll(() => down(source)).toBe(120);
  // Who scrolls without a key or a pointer is not fetched back.
  await expect
    .poll(() =>
      source.evaluate(async (e) => {
        const frames = async () => {
          for (let i = 0; i < 4; i++)
            await new Promise((next) => requestAnimationFrame(next));
        };
        e.scrollTo({ top: 40 });
        await frames();
        document.querySelector("main")!.append(document.createElement("i"));
        await frames();
        return Math.round(e.scrollTop);
      }),
    )
    .toBe(40);
  // A document is listed with what it says first and the records that rest on
  // it; that its section changed since is said beside them.
  const { architecture } = app.service,
    head = async () => (await architectureHead(architecture))!;
  const design = page
    .getByRole("listitem")
    .filter({ has: page.locator('[data-row="design.md"]') });
  await studio.savePlanItem(
    app.service,
    await head(),
    {
      ...newPlanItem("keep-history"),
      title: "Keep history",
      links: [
        { kind: "depends-on", target: "heading:design.md#d1-keep-history" },
      ],
    },
    "Rests on D1",
    signal,
    undefined,
    "Test",
  );
  // What a document says first is read as its reader reads it, and is none
  // where that does not tell it.
  const said = {
    "indented.md": [
      "# Tool\n\n    npm install tool\n\nIt cuts wood.",
      "It cuts wood.",
    ],
    "comment.md": [
      "<!--\nWritten by a\nmachine. Keep.\n-->\n\n# Tool\n\nIt cuts stone.",
      "It cuts stone.",
    ],
    "badge.md": [
      "# Tool\n\n[![build](a.svg)](b) ![x](c.svg)\n\nIt cuts paper. More.",
      "It cuts paper.",
    ],
    "references.md": [
      "# Tool\n\n[![build][a]][b]\n\nIt cuts glass.\n\n[a]: a.svg\n[b]: c",
      "It cuts glass.",
    ],
    "far-references.md": [
      "# Tool\n\n[![build][a]][b]\n\nIt cuts ice.\n\n" +
        "Text.\n\n".repeat(400) +
        "[a]: a.svg\n[b]: c",
      "It cuts ice.",
    ],
    "table.md": [
      "# Tool\n\na | b\n--- | ---\n1 | 2\n\nIt cuts cloth.",
      "It cuts cloth.",
    ],
    "code.md": ["```sh\n# Tool\nrun it\n```\n\nIt cuts wire.", "It cuts wire."],
    "none.md": ["Only this, e.g. here. And that.", "Only this, e.g. here."],
    "matter-list.md": [
      "---\ntitle: Tool\ntags:\n  - wood\n---\n\nIt cuts oak.",
      "It cuts oak.",
    ],
    "matter-much.md": [
      "---\r\n# For the site\r\n\r\ntitle: Tool\r\nabout: |\r\n  Not this. Nor\r\n  this.\r\nby:\r\n  name: Robin\r\nsizes: [\r\n  1,\r\n]\r\n- one\r\n...\r\n# Saw\r\n\r\nIt cuts elm.",
      "It cuts elm.",
    ],
    "matter-none.md": [
      "---\n**Important**: keep away.\n\n---\n\nIt cuts yew.",
      "Important: keep away.",
    ],
    "matter-heading.md": [
      "---\n# Installation\nRun it.\n\n---\n\nIt cuts fir.",
      "Run it.",
    ],
    "matter-note.md": [
      "---\nNote: read this first.\nIt is sharp.\n\n---\n\nIt cuts box.",
      "Note: read this first.",
    ],
    "rule.md": ["---\n\nIt cuts ash.\n\n---\n", "It cuts ash."],
    "brackets.md": [
      "# Tool\n\nUse items[0] or rows[0][1] of [it][far].\n\n" +
        "Text.\n\n".repeat(400) +
        "[far]: c",
      "Use items[0] or rows[0][1] of it.",
    ],
    "full-stop.md": ["# 道具\n\n木を切る。石も切る。", "木を切る。"],
    "other.rst": [
      "Tool\n****\n\n.. code-block:: sh\n\n   run it\n\nIt cuts.",
      "",
    ],
  };
  await imports.importArchitecture(
    architecture,
    "What an ordinary project has",
    Object.entries(said).map(([path, [text]]) => ({
      path: "first/" + path,
      text: text!,
    })),
    signal,
    { source: { id: "says", label: "Says", kind: "upload" }, mode: "add" },
  );
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await page.reload();
  await expect(design).toContainText(
    "Retain the decision in log.db, e.g. per entry.",
  );
  await expect(
    design.getByRole("link", { name: /^Keep history, / }),
  ).toBeVisible();
  for (const [path, [, first]] of Object.entries(said)) {
    const row = page.locator(`[data-row="first/${path}"]`);
    await expect(row).toBeVisible();
    await expect(row.locator(".document-says")).toHaveText(
      first ? [first] : [],
    );
  }
  await expect(design).not.toContainText("older text");
  const written = await architectureDocument(
    architecture,
    await head(),
    "design.md",
  );
  await edits.editArchitectureDocument(
    architecture,
    await head(),
    "design.md",
    written.text.replace("Keep history\n", "Keep history\n\nFor ten years.\n"),
    "Longer",
    signal,
    false,
    undefined,
    "Test",
  );
  await page.reload();
  await expect(design).toContainText("older text");
  await design.getByRole("link", { name: /^Keep history, / }).press("Enter");
  await expect(page).toHaveURL(/record=plan:keep-history/);
  // Where one begins stands above the others, and what changed since one was
  // here: each opens to what is different in it.
  await imports.importArchitecture(
    architecture,
    "Where one begins",
    [{ path: "README.md", text: "# The tool\n\nIt cuts. Read on.\n" }],
    signal,
    { source: { id: "says", label: "Says", kind: "upload" }, mode: "add" },
  );
  const sinceVisit = "**/api/plan-changes/documents",
    changedIn = (path: string, after: string) => ({
      ...{ path, isNew: false, startLine: 1, truncated: false },
      ...{ before: "It cuts.", after },
    }),
    answer = (documents: unknown) => ({
      json: { visit: "2026-01-05T09:00:00.000Z", documents },
    }),
    since = page.getByRole("region", { name: /^Changed since you were here/ });
  const notNow = (route: Route) =>
    route.fulfill({ status: 503, json: { error: "Not now." } });
  // What it is told once it asks again.
  await page.route(sinceVisit, (route) =>
    route.fulfill(
      answer({
        count: 6,
        first: ["design.md", "notes.rst", "a.md", "b.md", "c.md"].map((path) =>
          changedIn(path, "It cuts and glues."),
        ),
        removed: { count: 1, first: ["gone.md"] },
      }),
    ),
  );
  const since503 = await switchedRoute(page, sinceVisit, notNow);
  since503.on();
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await page.reload();
  const failed = page.getByText(/since you were here could not be read/),
    begin = page.getByRole("region", { name: "Begin here" });
  await expect(failed).toContainText("Not now.");
  await expect(begin).toContainText("It cuts.");
  await expect(page.locator('ul [data-row="README.md"]')).toHaveCount(0);
  // It is counted with them.
  const [first] = (await page.locator(".count").textContent())!.match(/\d+/)!;
  await expect(rows).toHaveCount(Number(first) - 1);
  await tryAgain(page, [since503], () =>
    failed.getByRole("button", { name: "Try again" }).press("Enter"),
  );
  await expect(page.locator("main")).toBeFocused();
  await expect(since.getByRole("listitem")).toHaveCount(4);
  await since.getByRole("button", { name: "Show 6 of 7" }).press("Enter");
  await expect(since.locator("summary").nth(4)).toBeFocused();
  await expect(since.getByRole("listitem").last()).toHaveText(
    "gone.md taken out",
  );
  await expect(since).toContainText("and 1 more");
  await since.getByText("Project design").click();
  await expect(since).toContainText("+ It cuts and glues.");
  // A later reading that fails takes nothing away.
  await page.unroute(sinceVisit);
  await page.route(sinceVisit, (route) =>
    route.fulfill({ status: 503, json: { error: "Not now." } }),
  );
  await writeAnother("more/92.md");
  await expect(failed).toContainText("could not be read again");
  await expect(since).toContainText("+ It cuts and glues.");
  await page.unroute(sinceVisit);
  const readIt = since.getByRole("button", { name: "Read it" });
  await readIt.press("Enter");
  await expect(page).toHaveURL(/doc=design\.md$/);
  await expect(since).toBeHidden();
  await page.goBack();
  await expect(readIt).toBeFocused();
  // Of many records how many there are leads to each of them, page by page.
  for (let i = 10; i < 32; i++)
    await studio.savePlanItem(
      app.service,
      await head(),
      {
        ...newPlanItem(`cut-${i}`),
        title: `Cut ${i}`,
        links: [{ kind: "depends-on", target: "heading:README.md#the-tool" }],
      },
      "Rests on it",
      signal,
      undefined,
      "Test",
    );
  await page.reload();
  const resting = begin.getByRole("list", { name: "What rests on The tool" }),
    ofDocument = "**/api/architecture/document-records?*";
  await begin
    .getByRole("button", { name: "22 records rest on The tool" })
    .press("Enter");
  await expect(resting.getByRole("listitem")).toHaveCount(20);
  const resting503 = await switchedRoute(page, ofDocument, notNow);
  resting503.on();
  await begin.getByRole("button", { name: "Next" }).press("Enter");
  await expect(begin.getByRole("alert")).toContainText("Not now.");
  await expect(resting.getByRole("listitem")).toHaveCount(20);
  await tryAgain(page, [resting503], () =>
    begin.getByRole("button", { name: "Try again" }).click(),
  );
  await expect(resting.getByRole("listitem")).toHaveCount(2);
  await expect(begin).toContainText("21 to 22 of 22");
  await begin.getByRole("button", { name: "Before" }).press("Enter");
  await expect(resting.getByRole("listitem")).toHaveCount(20);
  await begin.getByRole("button", { name: "Next" }).press("Enter");
  await expect(begin.getByText("21 to 22 of 22")).toBeFocused();
  // Its reader leaves nothing out, whatever stands above the text.
  const prose = page.locator(".document-prose");
  const { url } = app,
    read = (path: string) =>
      page.goto(`${url}&view=documents&doc=first/${path}`);
  await read("matter-none.md");
  await expect(prose).toContainText("keep away.");
  await expect(prose).toContainText("It cuts yew.");
  await read("matter-list.md");
  await expect(prose.locator("pre")).toHaveText("title: Tool\ntags:\n  - wood");
  await expect(prose.getByRole("heading")).toHaveCount(0);
  await read("matter-much.md");
  await prose.getByText("and 11 more lines").click();
  await expect(prose.locator("pre")).toContainText("name: Robin");
  await expect(prose).toContainText("It cuts elm.");
  // Its title is there already: no name of the file in its place.
  await expect(page.locator(".document-name")).toHaveCount(0);
  await page.screenshot({
    path: browserEvidence("product-audit/document-browsing.png"),
    fullPage: true,
  });
  console.log(
    "Document browsing prioritizes human design documents; workspace data stays inspectable without a dead-end edit action.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
