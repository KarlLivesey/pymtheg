// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import AxeBuilder from "@axe-core/playwright";
// Run only through pc-tools headless.
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { startStudio } from "../dist/studio/server.js";
import { mkdtemp, cp, readFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as studio from "../dist/studio/service.js";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-investigate-"));
let app, browser, context;
try {
  await cp("examples/workbench", root, { recursive: true });
  app = await startStudio({ path: join(root, "system.pym") });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  await page.goto(app.url + "&view=editor");
  await expect(page.locator(".statusbar")).toContainText("completed");
  const systemRun = await page
    .locator(".statusbar")
    .getAttribute("data-run-id");
  assert.ok(systemRun);
  await page.getByLabel("Check as I edit").uncheck();
  async function completed(response) {
    const received = await response;
    const data = await received.json();
    assert.equal(received.status(), 202);
    await expect
      .poll(() => app.service.runs.find((run) => run.id === data.id)?.status)
      .toBe("completed");
    await expect(page.locator(".statusbar")).toHaveAttribute(
      "data-run-id",
      data.id,
    );
    await expect(page.locator(".statusbar")).toContainText("completed");
    return data.id;
  }
  console.log("stage: evidence");
  const overview = page.getByRole("button", { name: "Overview", exact: true });
  const counts = page.getByRole("article", { name: "Findings and checks" });
  await page.getByLabel("Search findings").fill("unmatched");
  await overview.click();
  await counts.getByRole("button", { name: /pending checks/ }).press("Enter");
  await expect(
    page.getByRole("region", { name: "Evidence analysis" }),
  ).toBeFocused();
  await expect(page.getByLabel("Evidence status")).toHaveValue("unresolved");
  await overview.click();
  await counts.getByRole("button", { name: /design findings/ }).press("Enter");
  await expect(
    page.getByRole("region", { name: "Findings analysis" }),
  ).toBeFocused();
  await expect(page.getByLabel("Search findings")).toHaveValue("");
  await page.getByRole("button", { name: "Evidence", exact: true }).click();
  await page.getByLabel("Search evidence").fill("#quote/cost/");
  await expect(page.locator(".evidence-card")).toHaveCount(1);
  await expect(page.locator(".evidence-card")).toContainText(
    "Established for this check",
  );
  await expect(
    page.getByRole("button", { name: /quote\.pym:3:1 · Open related source/ }),
  ).toBeVisible();
  await page.getByLabel("Search evidence").fill("currentPrice: remote_calls");
  await expect(
    page
      .locator(".evidence-card details li")
      .filter({ hasText: "currentPrice" })
      .first(),
  ).toBeVisible();
  console.log("stage: unresolved");
  await page.getByLabel("Search evidence").fill("pay");
  await page.getByLabel("Evidence status").selectOption("unresolved");
  await expect(page.locator(".evidence-card").first()).toContainText(
    "Still unresolved",
  );
  console.log("stage: structure");
  await page.getByRole("button", { name: "Structure", exact: true }).click();
  await page.getByLabel("Search components").fill("checkout");
  await page.locator(".symbol-main").click();
  await page.getByRole("button", { name: "Explore pay", exact: true }).click();
  await page
    .getByRole("button", { name: "Explore capture", exact: true })
    .click();
  await expect(page.locator(".impact-summary")).toContainText(
    "2 dependent components",
  );
  console.log("stage: files");
  const opened = page.waitForResponse((r) => r.url().endsWith("/api/run"));
  await page.getByLabel("Find design files").fill("quote");
  await expect(page.locator(".file-list .file-row")).toHaveCount(1);
  await page.locator(".file-list .file-row").click();
  await expect(page.locator(".cm-content")).toContainText("flow quote");
  const baseline = await completed(opened);
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  const previous = page.getByLabel("Previous run");
  const shortcut = page.getByRole("button", { name: /Use last matching run/ });
  await expect(previous).toHaveValue("");
  await expect(shortcut).toHaveCount(0);
  console.log("stage: comparison", baseline);
  const original = await readFile(join(root, "quote.pym"), "utf8");
  const changed = original.replace(
    "for item in quantity { call currentPrice(); call stockLevel(); }",
    "call currentPrice(); for item in quantity { call stockLevel(); }",
  );
  let requested = page.waitForResponse((r) => r.url().endsWith("/api/run"));
  await page.locator(".cm-content").press("ControlOrMeta+a");
  await page.keyboard.insertText(changed);
  await page.getByRole("button", { name: /Check design/ }).click();
  const edited = await completed(requested);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page
    .getByRole("button", { name: /Compare with current: quote\.pym/ })
    .click();
  await expect(previous).toHaveValue(baseline);
  await expect(page.locator(".comparison-digests")).toHaveText(
    "Source digests differ.",
  );
  await page.getByRole("button", { name: "Browse changed files" }).click();
  await expect(
    page.getByRole("button", { name: "Previous source: quote.pym" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Hide changed files" }).click();
  const quote = page.locator(".comparison-cost").filter({
    has: page.getByRole("heading", {
      name: "quote · remote_calls",
      exact: true,
    }),
  });
  await expect(quote).toContainText("upper bound changed by -199");
  await expect(
    page.getByText("Scopes, seeds, tool versions or assumptions differ.", {
      exact: false,
    }),
  ).toHaveCount(0);
  await mkdir(browserEvidence("recovery"), { recursive: true });
  await page.screenshot({
    path: browserEvidence("recovery/work-improvement.png"),
    fullPage: true,
  });
  requested = page.waitForResponse((r) => r.url().endsWith("/api/run"));
  await page.locator(".cm-content").press("ControlOrMeta+a");
  await page.keyboard.insertText(changed.replace("<= 200", "<= 400"));
  await page.getByRole("button", { name: /Check design/ }).click();
  await completed(requested);
  await expect(quote).toContainText("Different input bounds");
  await quote.getByText("Previous derivation & assumptions").press("Enter");
  await quote.getByText("Current derivation & assumptions").press("Enter");
  await expect(quote.locator("pre")).toHaveText([
    /quantity.*200/,
    /quantity.*400/,
  ]);
  await expect(previous).toHaveValue(baseline);
  await previous.selectOption("");
  await previous.press("Tab");
  await expect(shortcut).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(previous).toHaveValue(edited);
  await expect(shortcut).toHaveCount(0);
  await expect(previous).toBeFocused();
  await previous.selectOption(systemRun);
  await expect(shortcut).toBeVisible();
  await expect(
    page.locator(".comparison-summary + .comparison-warning"),
  ).toContainText("selected different design files");
  // Cancel at the production coordinator's typed-partial event, independently of speed.
  let cancelled;
  const stopped = new Promise((resolve) => {
    cancelled = resolve;
  });
  const unsubscribe = studio.subscribe(app.service, (event) => {
    if (
      event.kind !== "run" ||
      event.run.request.clientId !== "incomplete-baseline"
    )
      return;
    if (event.run.phase === "partial") studio.cancel(app.service, event.run.id);
    if (event.run.status === "cancelled" && event.run.report)
      cancelled(event.run.id);
  });
  await studio.start(app.service, {
    clientId: "incomplete-baseline",
    revision: 0,
    file: "quote.pym",
    buffers: { "quote.pym": changed },
    kind: "check",
    entry: "quote",
    seed: "42",
    maxSteps: 12,
    maxSamples: 1000,
  });
  const partialId = await stopped;
  unsubscribe();
  const partial = app.service.runs.find((r) => r.id === partialId);
  assert.equal(partial.report.session.state, "Cancelled");
  assert.equal(
    partial.report.results.some((r) => r.analysisKind === "cost"),
    false,
  );
  await previous.selectOption(partialId);
  await expect(
    page.getByRole("region", { name: "Work estimates in one run" }),
  ).toContainText("Current run only");
  await expect(page.locator(".comparison-warning")).toContainText(
    "incomplete checks",
  );
  await expect(
    page.getByText("No matching work estimates are available in both runs.", {
      exact: true,
    }),
  ).toBeVisible();
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  if (audit.violations.length) throw Error(JSON.stringify(audit.violations));
  await mkdir(browserEvidence("recovery"), { recursive: true });
  await page.screenshot({
    path: browserEvidence("recovery/investigation.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", {
      name: "Current declaration: quote.pym#quote/cost/remote_calls",
    })
    .click();
  await expect(
    page.getByLabel("Run source snapshot").locator(".source-finding").first(),
  ).toBeVisible();
  await expect(page.locator(".cm-content")).toContainText("<= 400");
  const back = page.getByRole("button", { name: "Back to comparison" });
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(previous).toHaveValue(partialId);
  await previous.selectOption(baseline);
  const unchanged = page.getByLabel(/Show unchanged work estimates/);
  await unchanged.check();
  const workSearch = page.getByRole("searchbox", {
    name: "Search compared work",
  });
  await workSearch.fill("QuOtE.pym");
  await expect(page.locator(".comparison-cost")).toHaveCount(1);
  await page.getByRole("button", { name: "Browse changed files" }).click();
  await page
    .getByRole("button", {
      name: "Previous declaration: quote.pym#quote/cost/remote_calls",
    })
    .click();
  await expect(page.locator(".cm-content")).toContainText("<= 200");
  await back.press("Enter");
  await expect(previous).toHaveValue(baseline);
  await expect(unchanged).toBeChecked();
  await expect(workSearch).toHaveValue("QuOtE.pym");
  await expect(
    page.getByRole("region", { name: "Changed files" }),
  ).toBeVisible();
  await expect(
    page.getByLabel("Source editor").locator(".cm-content"),
  ).toContainText("<= 400");
  console.log(
    "Investigation: multi-file search, independent evidence, transitive impact and scope-aware work comparisons passed.",
  );
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
