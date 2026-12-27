// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import { analyseFile } from "../dist/analysis/index.js";
import { json } from "../dist/shared/identity.js";
import { browserEvidence } from "./browser-evidence.ts";
import {
  act,
  finding,
  openDesignList,
  openView,
  showSide,
} from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-keyboard-import-"));
let app, browser, context;
try {
  const file = join(root, "main.pym");
  await writeFile(
    file,
    "flow main() -> Bool {\r\n  return 3;\r\n}\r\n" +
      "op ping() -> Unit; op need(v: Int) -> Unit requires v > 0;\r\n" +
      "flow f(x: Int) -> Unit { call ping(); call need(x); return unit; }",
  );
  const report = analyseFile(file).report;
  const uploaded = json(report);
  // The counterexample records the earlier operation in its own assumptions.
  assert.ok(report.diagnostics.some((one) => one.code === "C004"));
  await writeFile(join(root, "types.pym"), "type Count = Nat;");
  // Enough findings for the filter, which the import has to clear.
  const earlier = 10;
  await writeFile(
    file,
    'import "types.pym"; flow main() -> Bool { return missing; }' +
      Array.from(
        { length: earlier - 1 },
        (_, i) => `\nflow m${i}() -> Bool { return missing; }`,
      ).join(""),
  );
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  context = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(0);
  // Enable interception before navigation/keyboard interaction. waitForEvent
  // alone subscribes asynchronously and can lose the native chooser under load.
  page.on("filechooser", () => {});
  await page.goto(app.url + "&view=editor");
  await expect(page.locator(".statusbar")).toHaveAttribute("data-run-id", /./);
  const baseline = await page.locator(".statusbar").getAttribute("data-run-id");
  assert.ok(baseline);
  console.log("Initial source check is ready.");
  const source = page.getByLabel("Specification source", { exact: true });
  // The list of the designs is behind the name, and gives the focus back.
  await openDesignList(page);
  await expect(
    page.getByRole("button", { name: "main.pym", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^main\.pym/ })).toBeFocused();
  // What is tried stands with the results: asked for beside the text, it comes.
  await showSide(page, "Text");
  await act(page, "Try inputs");
  const trial = page.getByRole("region", { name: "Try inputs", exact: true });
  await expect(trial).toBeInViewport();
  await act(page, "Try inputs");
  await expect(trial).toHaveCount(0);
  // A window that gets wide is no way back: a form that is open stays.
  await showSide(page, "Text");
  await act(page, "Scenario…");
  const seed = page.getByLabel("Seed", { exact: true });
  await seed.fill("731");
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect(page.getByRole("separator")).toBeVisible();
  await expect(seed).toHaveValue("731");
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(page.getByRole("separator")).toBeHidden();
  // Back closes what is open and stays here; what was written is there again.
  await page.goBack();
  await expect(seed).toHaveCount(0);
  await expect(source).toBeVisible();
  await act(page, "Scenario…");
  await expect(seed).toHaveValue("731");
  await page.keyboard.press("Escape");
  await expect(seed).toHaveCount(0);
  await act(page, "Add a block…");
  const picker = page.getByRole("dialog", { name: "Insert a block" });
  await expect(picker).toBeVisible();
  await page.goBack();
  await expect(picker).toHaveCount(0);
  await expect(source).toBeVisible();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  // Turned so that the text is no longer seen, it is not open either: neither
  // at once nor by going forward.
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.getByRole("button", { name: "Add a block" }).click();
  await expect(picker).toBeVisible();
  await page.goBack();
  await expect(picker).toHaveCount(0);
  await finding(page, "N002").first().click();
  await page.goForward();
  await expect(picker).toBeVisible();
  await page.setViewportSize({ width: 390, height: 900 });
  await expect(page.locator(".finding-detail")).toBeVisible();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  // Behind the list there is nothing the keys could come to.
  await showSide(page, "Text");
  await openDesignList(page);
  await expect(page.getByRole("main")).toHaveCount(1);
  await page.keyboard.press("End");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.locator(".cm-content")).not.toBeFocused();
  await page.getByRole("button", { name: "Close", exact: true }).press("Enter");
  await showSide(page, "Results");
  const includeSource = page.getByLabel("Include source text");
  await openView(page, "History");
  await includeSource.check();
  await page.getByLabel("Keep original paths").check();
  await page.getByRole("button", { name: "Findings", exact: true }).click();
  await page.getByLabel("Search findings").fill("previous design");
  await expect(finding(page, "N002")).toHaveCount(0);
  // The sheet opens from the keyboard on whom one asks. Escape and Back close
  // it and stay here, with the focus on its button.
  const actions = page.getByRole("button", { name: "Actions", exact: true });
  const sheet = page.getByRole("dialog", { name: "Actions" });
  for (const close of [
    () => page.keyboard.press("Escape"),
    () => page.goBack(),
  ]) {
    await actions.press("Enter");
    await expect(page.getByLabel("Behaviour entry point")).toBeFocused();
    await expect(page.getByLabel("Behaviour entry point")).toHaveValue("main");
    await close();
    await expect(sheet).toHaveCount(0);
    await expect(actions).toBeFocused();
  }
  // Closed and opened in one breath it is still one step.
  await actions.evaluate(async (open) => {
    const close = document.querySelector(".sheet-close");
    for (const one of [open, close, open]) {
      one.click();
      // Drawn, and before the browser has gone back.
      await Promise.resolve();
      await Promise.resolve();
    }
  });
  await expect(sheet).toBeVisible();
  await expect.poll(() => page.evaluate(() => location.hash)).toContain("over");
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(actions).toBeFocused();
  await actions.press("Enter");
  const importing = sheet.getByRole("button", { name: "Import check report" });
  while (!(await importing.evaluate((one) => one === document.activeElement)))
    await page.keyboard.press("Tab");
  console.log("Keyboard focus reached report import.");
  const chooser = page.waitForEvent("filechooser");
  await page.keyboard.press("Enter");
  await (
    await chooser
  ).setFiles({
    name: "report.json",
    mimeType: "application/json",
    buffer: Buffer.from("machine Example {}"),
  });
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Invalid JSON");
  await expect(alert).not.toContainText("machine Example");
  await expect(page.locator(".statusbar")).toHaveAttribute(
    "data-run-id",
    baseline,
  );
  const retry = page.waitForEvent("filechooser");
  await alert
    .getByRole("button", { name: "Choose another report" })
    .press("Enter");
  // Reach the background import threshold with the same small report.
  const upload = join(root, "report.json");
  await writeFile(upload, uploaded.padEnd(1024 * 1024));
  await (await retry).setFiles(upload);
  console.log("Report file selected through the keyboard-opened chooser.");
  await page.waitForFunction(
    () =>
      !!document.querySelector(".results-head.older") ||
      !!document.querySelector(".notice.danger"),
  );
  assert.equal(
    await page.locator(".notice.danger").count(),
    0,
    await page.locator(".notice.danger").allTextContents(),
  );
  await expect(page.locator(".results-head")).toContainText(
    "Imported report. Its recorded evidence has not been rerun in this session.",
  );
  await expect(finding(page, "T002")).toContainText("line 2");
  await showSide(page, "Text");
  await source.press("ControlOrMeta+Home");
  await source.press("F8");
  await expect(page.locator(".source-finding")).toHaveText("3");
  // The source has Windows line ends, which the editor does not count.
  await expect(page.locator(".fault-mark.fault").first()).toHaveText("3");
  const fault = page.getByRole("region", { name: "Fault in this line" });
  await fault.getByRole("button", { name: /^Why/ }).press("Enter");
  await expect(fault).toContainText("T002");
  await page.screenshot({
    path: browserEvidence("product-audit/keyboard-report-import.png"),
    fullPage: true,
  });
  await showSide(page, "Results");
  await openView(page, "History");
  await expect(includeSource).not.toBeChecked();
  const paths = page.getByLabel("Keep original paths");
  await expect(paths).not.toBeChecked();
  async function download() {
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: /Export report/ }).press("Enter");
    return JSON.parse(await readFile(await (await pending).path(), "utf8"));
  }
  const portable = await download();
  assert.equal(portable.sourcePaths, "relative");
  assert.equal(JSON.stringify(portable).includes(root), false);
  assert.equal(portable.report.snapshot.files[0].text, "");
  assert.equal(portable.report.diagnostics[0].span.file, "main.pym");
  await paths.check();
  await includeSource.check();
  // The report format serializes bigint witnesses as decimal strings.
  assert.deepEqual((await download()).report, JSON.parse(uploaded));
  await expect(page.locator(".history-card.selected")).toContainText(
    "imported check · report.json",
  );
  await openView(page, "Compare");
  await page.getByLabel("Previous run").selectOption(baseline);
  const search = page.getByRole("searchbox", {
    name: "Search compared findings",
  });
  await search.fill("missing text");
  await expect(page.getByText("No matching findings.")).toBeVisible();
  await page
    .getByRole("button", { name: "Clear all finding filters" })
    .press("Enter");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await search.fill("missing text");
  await page.getByRole("button", { name: /^Worth a look/ }).press("Enter");
  await page.getByRole("button", { name: "Browse changed files" }).click();
  const fileFindings = page.getByRole("button", {
    name: "Findings for this file · main.pym",
  });
  await expect(fileFindings).toHaveAccessibleDescription(
    `${report.diagnostics.length} new, ${earlier} no longer reported`,
  );
  await fileFindings.press("Enter");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await expect(page.locator(".comparison-finding")).toHaveCount(
    report.diagnostics.length + earlier,
  );
  await page
    .getByRole("combobox", { name: "Finding changes", exact: true })
    .selectOption("added");
  await page
    .getByRole("button", { name: "New findings for this file · main.pym" })
    .press("Enter");
  await expect(search).toBeFocused();
  const group = page.getByRole("combobox", { name: "Show findings" });
  await expect(group).toHaveValue("added");
  await expect(page.locator(".comparison-finding")).toHaveCount(
    report.diagnostics.length,
  );
  const errors = page.getByRole("button", { name: /^Faults/ });
  await errors.press("Enter");
  await group.selectOption("notReported");
  await expect(page.locator(".comparison-finding")).toHaveCount(earlier);
  await expect(page.locator(".comparison-finding").first()).toContainText(
    "N002",
  );
  await search.fill("t002");
  await expect(page.getByText("No matching findings.")).toBeVisible();
  await group.selectOption("added");
  await page
    .getByRole("button", { name: /main\.pym:2:10 · View current source/ })
    .press("Enter");
  await expect(
    page.getByLabel("Run source snapshot").locator(".source-finding"),
  ).toHaveText("3");
  await showSide(page, "Results");
  await finding(page, "T002").click();
  const toLine = page.getByRole("button", { name: "Go to line 2" });
  await toLine.press("Enter");
  await expect(source).toBeFocused();
  // Back leads to where one was in the results.
  await page.goBack();
  await expect(toLine).toBeFocused();
  await expect(source).toBeHidden();
  await toLine.press("Enter");
  await expect(source).toBeFocused();
  await page.keyboard.press("F8");
  await expect(page.locator(".source-finding")).toHaveText("call need(x);");
  await showSide(page, "Results");
  await page.getByRole("button", { name: "Back to comparison" }).press("Enter");
  await expect(search).toHaveValue("t002");
  await expect(group).toHaveValue("added");
  await expect(errors).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("button", { name: "Clear file filter" }),
  ).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined });
  });
  const copy = page.getByRole("button", { name: "Copy comparison summary" });
  const manual = page.getByLabel("Copy comparison summary manually");
  await copy.press("Enter");
  await expect(manual).toBeFocused();
  const summary = await manual.inputValue();
  assert.ok(
    summary.includes(`newly reported findings · ${report.diagnostics.length}`),
  );
  assert.ok(summary.includes("findings no longer reported · 1"));
  assert.doesNotMatch(summary, /main\.pym|report\.json|call need/);
  await page.getByRole("button", { name: "Swap runs" }).press("Enter");
  await expect(manual).toHaveCount(0);
  await copy.press("Enter");
  await expect(manual).toHaveValue(/newly reported findings · 1/);
  await expect(group).toHaveValue("");
  assert.ok(
    (await manual.inputValue()).includes(
      `findings no longer reported · ${report.diagnostics.length}`,
    ),
  );
  await expect(errors).toHaveAttribute("aria-pressed", "false");
  await expect(
    page.getByRole("button", { name: /T002.*View previous source/ }),
  ).toBeVisible();
  const previous = page.waitForEvent("filechooser");
  await page
    .getByRole("button", { name: "Import previous report" })
    .press("Enter");
  await (
    await previous
  ).setFiles({
    name: "previous.json",
    mimeType: "application/json",
    buffer: Buffer.from(uploaded),
  });
  await expect(
    page.getByLabel("Previous run").locator("option:checked"),
  ).toContainText("previous.json");
  await expect(page.locator(".statusbar")).toHaveAttribute(
    "data-run-id",
    baseline,
  );
  console.log(
    "At 390px, Tab reaches report import, Enter opens the chooser, and a real report imports as historical evidence.",
  );
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
