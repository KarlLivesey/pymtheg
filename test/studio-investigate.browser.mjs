// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import AxeBuilder from "@axe-core/playwright";
import { wcag } from "./accessibility.ts";
// Run only through pc-tools headless.
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { startStudio } from "../dist/studio/server.js";
import { mkdtemp, cp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as studio from "../dist/studio/service.js";
import { openView, openFindings, checkedPart } from "./studio-places.ts";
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
  await openFindings(page);
  await openView(page, "What was checked");
  // What holds, each by its name, and the promises that it rests on, each with
  // its line.
  const holds = checkedPart(page, "What holds"),
    find = page.getByLabel("Find a flow or a machine");
  await find.fill("quote");
  await expect(holds).toContainText(
    /quote: .*remote_calls stays within its budget/,
  );
  await find.fill("");
  const taken = checkedPart(page, "It takes for granted, and did not check:");
  await expect(taken).toContainText("currentPrice");
  await expect(
    taken.getByRole("button", { name: /line \d+$/ }).first(),
  ).toBeVisible();
  await page.locator(".checked-details summary").press("Enter");
  await expect(
    page
      .locator(".checked-details li")
      .filter({ hasText: "currentPrice: remote_calls" })
      .first(),
  ).toBeVisible();
  console.log("stage: unresolved");
  await expect(checkedPart(page, "Not known")).toContainText(
    /pay.*Who reconciles a possible capture before another attempt\?/,
  );
  console.log("stage: structure");
  await openView(page, "Structure");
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
  // So few of them are chosen, and not looked for.
  await expect(page.getByLabel("Find design files")).toHaveCount(0);
  await page.locator(".file-list .file-row", { hasText: "quote" }).click();
  await expect(page.locator(".cm-content")).toContainText("flow quote");
  const baseline = await completed(opened);
  await openView(page, "Compare");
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
  await openView(page, "History");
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
  const audit = await new AxeBuilder({ page }).withTags(wcag).analyze();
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
  await openView(page, "Compare");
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
  console.log("stage: found by its name");
  const to = (file) =>
    page.evaluate((file) => {
      location.hash = `view=designs&file=${file}`;
    }, file);
  const at = page.locator(".cm-activeLine");
  await to("system.pym");
  await expect(page.locator(".where")).toContainText("system.pym");
  await openView(page, "What was checked");
  await find.fill("quote");
  await holds
    .getByRole("button", { name: "quote", exact: true })
    .press("Enter");
  await expect(page.locator(".where")).toContainText("quote.pym");
  await expect(at).toHaveText("flow quote(quantity: Nat) -> Unit");
  // Where much is open only the first of it stands there, and the field finds
  // the rest.
  await writeFile(
    join(root, "many.pym"),
    Array.from(
      { length: 24 },
      (_, i) => `flow step${i}() -> Unit {\n  unknown "who decides ${i}";\n}\n`,
    ).join(""),
  );
  await to("many.pym");
  await expect(page.locator(".where")).toContainText("many.pym");
  await openView(page, "What was checked");
  const open = checkedPart(page, "Not known"),
    last = open.getByRole("button", { name: "step23", exact: true });
  await expect(open.getByRole("button", { name: /^\d+ more$/ })).toBeVisible();
  await expect(last).toHaveCount(0);
  await find.fill("step23");
  await expect(
    page.locator(".checked").getByRole("button", { name: /^step(?!23$)/ }),
  ).toHaveCount(0);
  await last.first().press("Enter");
  await expect(at).toHaveText("flow step23() -> Unit {");
  console.log(
    "Investigation: multi-file search, independent evidence, transitive impact and scope-aware work comparisons passed.",
  );
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
