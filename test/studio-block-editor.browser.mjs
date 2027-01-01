// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { wcag } from "./accessibility.ts";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { startStudio } from "../dist/studio/server.js";
import { browserEvidence } from "./browser-evidence.ts";
import {
  editAs,
  finding,
  openStep,
  showSide,
  stepsOf,
  openFindings,
} from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-block-ui-"));
const original = `op touch(value: Nat) -> Unit cost calls exact 1;
flow main(n: Nat) -> Unit bound n <= 10 budget calls <= 4 {
  // the comment belongs to this repeat
  for i in 3 { call touch(n); }
  return unit;
}
// other source remains intact
rule other() -> Bool = true;
op look(value: Nat, closely: Bool) -> Unit;
`;
let app, browser;
try {
  await writeFile(join(root, "main.pym"), original);
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  const source = page.locator(".cm-content");
  await expect(source).toContainText("flow main");
  await page.getByLabel("Check as I edit").uncheck();
  await editAs(page, "Steps");
  const blocks = stepsOf(page);
  // That the results are shut beside them is no step for the browser's Back.
  assert.ok(!page.url().includes("side="), page.url());
  await openStep(blocks, "times");
  await expect(
    blocks.getByLabel("Number of repetitions", { exact: true }),
  ).toHaveValue("3");
  console.log("Initial parsed block projection is ready");
  const named = blocks.getByLabel("Each one is called", { exact: true });
  await named.fill("n");
  await named.press("Enter");
  await expect(blocks.getByRole("alert")).toHaveText(
    "n is taken here already (line 2).",
  );
  await named.fill("turn");
  await blocks.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(source).toContainText("for turn in 3");
  await expect(named).toHaveValue("turn");
  await blocks.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(source).toContainText("for i in 3");
  await expect(named).toHaveValue("i");
  console.log("What a step keeps gets another name, or it says why not");
  await openStep(blocks, "Call touch");
  const called = blocks.getByLabel("What is called", { exact: true });
  await called.selectOption("look");
  await expect(source).toContainText('call look(n, unknown "Choose closely");');
  await expect(called).toHaveValue("look");
  await blocks.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(source).toContainText("call touch(n);");
  await openStep(blocks, "times");
  console.log("Something else is called with the inputs it has as well");
  await blocks.getByLabel("Number of repetitions", { exact: true }).fill("6");
  await expect(source).toContainText("for i in 6");
  const checked = page.waitForResponse(
    (r) => r.url().endsWith("/api/blocks") && r.status() === 200,
  );
  await blocks
    .getByLabel("Number of repetitions", { exact: true })
    .press("Enter");
  await checked;
  await openFindings(page);
  await expect(finding(page, "K002")).toBeVisible();
  console.log("Changing the repeat count causes a real budget finding");
  await blocks.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(source).toContainText("for i in 3");
  await editAs(page, "Text");
  await expect(source).toBeVisible();
  await expect(source).toContainText("the comment belongs to this repeat");
  await expect(source).toContainText("rule other()");
  await editAs(page, "Steps");
  await openStep(blocks, "times");
  await expect(
    blocks.getByLabel("Number of repetitions", { exact: true }),
  ).toHaveValue("3");
  console.log(
    "Block edits share Text undo and preserve comments and other declarations",
  );
  await page.screenshot({
    path: browserEvidence("product-audit/block-editor-normal.png"),
    fullPage: true,
  });
  const axe = await new AxeBuilder({ page }).withTags(wcag).analyze();
  assert.deepEqual(
    axe.violations.map((v) => ({
      id: v.id,
      nodes: v.nodes.map((n) => n.target),
    })),
    [],
  );
  const stepSection = blocks.getByRole("group", {
    name: "Steps",
    exact: true,
  });
  await stepSection.getByText("Add a step at the end", { exact: true }).click();
  await stepSection
    .getByRole("button", { name: "Leave it open for now", exact: true })
    .last()
    .click();
  await expect(
    blocks.getByLabel("What still needs deciding?", { exact: true }),
  ).toHaveValue("What should happen here?");
  await blocks
    .getByLabel("What still needs deciding?", { exact: true })
    .fill('What if the provider says "no"?');
  await expect(source).toContainText('What if the provider says \\"no\\"?');
  await openStep(blocks, "times");
  await expect(
    blocks.getByLabel("Number of repetitions", { exact: true }),
  ).toHaveValue("3");
  assert.equal(await readFile(join(root, "main.pym"), "utf8"), original);
  await page.setViewportSize({ width: 390, height: 844 });
  // Narrowed while the steps were open, Back from the results leads to them.
  await showSide(page, "Results");
  await expect(blocks).toBeHidden();
  await page.goBack();
  await expect(blocks).toBeVisible();
  await page.screenshot({
    path: browserEvidence("product-audit/block-editor-narrow.png"),
    fullPage: true,
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  console.log(
    "Questions edit real source without saving; normal/narrow layouts and automated accessibility passed",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
