// SPDX-License-Identifier: MIT
import { browserLaunchOptions, browserType, resize } from "./browser-launch.ts";
import {
  chromium,
  firefox,
  webkit,
  expect as baseExpect,
} from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { wcag } from "./accessibility.ts";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { addAndGoOn, sayOf } from "./browser-new-record.ts";
import assert from "node:assert/strict";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { architectureHead } from "../dist/architecture/access.js";
import { browserEvidence } from "./browser-evidence.ts";
import { finding, openFindings } from "./studio-places.ts";
const engines = { chromium, firefox, webkit },
  name = process.env.PYM_BROWSER_ENGINE ?? "chromium";
assert.ok(
  Object.hasOwn(engines, name),
  "Set PYM_BROWSER_ENGINE=chromium, firefox or webkit",
);
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-cross-browser-"));
let app, browser;
try {
  const file = join(root, "design.pym");
  await writeFile(
    file,
    "op lookup(id: Nat) -> Unit; flow main() -> Unit { call lookup(true); }",
  );
  app = await startStudio({ path: file });
  browser = await browserType(name).launch({
    ...browserLaunchOptions(name),
    ...(process.env.PYM_BROWSER_EXECUTABLE
      ? { executablePath: process.env.PYM_BROWSER_EXECUTABLE }
      : {}),
  });
  console.log(
    JSON.stringify({
      engine: name,
      version: browser.version(),
      stage: "launched",
    }),
  );
  const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    }),
    page = await context.newPage();
  page.setDefaultTimeout(0);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(app.url + "&view=editor");
  await page.getByLabel("Check as I edit").uncheck();
  await openFindings(page);
  await expect(finding(page, "T002")).toBeVisible();
  await finding(page, "T002").click();
  await expect(page.locator(".source-finding")).toHaveText("true");
  await page.locator(".cm-content").press("ControlOrMeta+a");
  await page.keyboard.insertText(
    "op lookup(id: Nat) -> Unit; flow main() -> Unit { call lookup(1); }",
  );
  await page.getByRole("button", { name: /Check design/ }).click();
  await expect(finding(page, "T002")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Try it", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await (await addAndGoOn(page, "Keep one customer record")).press("Escape");
  await sayOf(
    page,
    "Say when it is done",
    "when it is done",
    "A repeated import keeps one record.",
  );
  // What was just done can be undone for as long as one points at it. Then
  // somebody else saves, and the record is read again: held here, so that both
  // lines are at the edge.
  const undo = page
      .getByRole("region", { name: "Just done" })
      .getByRole("button", { name: /^Undo/ }),
    cancel = page.getByRole("button", { name: "Cancel", exact: true }),
    recordPath = "**/api/architecture/record?*",
    held = Promise.withResolvers();
  await undo.hover();
  await page.route(recordPath, async (route) => {
    await held.promise;
    await route.continue().catch(() => {});
  });
  await studio.savePlanItem(
    app.service,
    (await architectureHead(app.service.architecture)) ?? "",
    { ...newPlanItem("other"), title: "Written by somebody else" },
    "Another",
    new AbortController().signal,
    undefined,
    "Test",
  );
  await expect(cancel).toBeVisible();
  await expect(
    page.getByText("Opening record “Keep one customer record”…"),
  ).toBeVisible();
  // With the focus on it, it stays wherever one points.
  await undo.focus();
  const audit = await new AxeBuilder({ page }).withTags(wcag).analyze();
  assert.deepEqual(
    audit.violations.map((v) => ({
      id: v.id,
      nodes: v.nodes.map((n) => n.failureSummary),
    })),
    [],
  );
  // Neither line covers the other, nor does what one says of the page.
  for (const width of [1440, 390]) {
    await resize(page, { width, height: 844 });
    await cancel.click({ trial: true });
    await undo.click({ trial: true });
  }
  await page.getByRole("button", { name: "Say something" }).click();
  await expect(page.locator(".say")).toBeVisible();
  await cancel.click();
  await expect(cancel).toHaveCount(0);
  held.resolve();
  await page.unroute(recordPath);
  await page.getByRole("button", { name: /^Close; what you wrote/ }).click();
  await resize(page, { width: 1440, height: 1000 });
  // What was not read again cannot be written in, says so, and leads on from
  // there.
  await expect(
    page.getByRole("button", { name: "Change title" }),
  ).toHaveAttribute("title", /^The plan has changed since this was read/);
  await page.getByRole("button", { name: "Read it again" }).click();
  await page.getByRole("button", { name: "Change title" }).click();
  await expect(page.getByLabel("title", { exact: true })).toHaveValue(
    "Keep one customer record",
  );
  await resize(page, { width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
    "The page of a record must not overflow narrow viewport",
  );
  const layout = await page.evaluate(() => {
    const header = document.querySelector(".where").getBoundingClientRect();
    const tools = document.querySelector(".tools").getBoundingClientRect();
    return {
      headerBottom: header.bottom,
      toolsTop: tools.top,
      controls: [...document.querySelectorAll(".where button, .where h1")].map(
        (element) => element.getBoundingClientRect().bottom,
      ),
    };
  });
  assert.ok(
    layout.controls.every((bottom) => bottom <= layout.headerBottom + 1),
    JSON.stringify(layout),
  );
  assert.ok(layout.toolsTop >= layout.headerBottom - 1, JSON.stringify(layout));
  await page.screenshot({
    path: browserEvidence("product-audit/cross-browser-" + name + ".png"),
    fullPage: true,
  });
  // How it stands now cannot be read: what was recorded is said, as that.
  await page.route("**/api/architecture/record-in-version?*", (route) =>
    route.fulfill({ status: 503, json: { error: "Not now." } }),
  );
  await page.reload();
  const state = page.locator(".inspector-state");
  await expect(state.locator(".record-state")).toBeVisible();
  await expect(state).toContainText(/to build[^]*as recorded/);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      engine: name,
      version: browser.version(),
      journey:
        "real finding, edit/recheck, entry selection, native planning save/edit, narrow layout and axe",
      result: "passed",
    }),
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
