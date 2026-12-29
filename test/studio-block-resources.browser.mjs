// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { startStudio } from "../dist/studio/server.js";
import { browserEvidence } from "./browser-evidence.ts";
import {
  changeOf,
  editAs,
  finding,
  openStep,
  stepsOf,
} from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-resource-blocks-"));
const original =
  (await readFile("examples/mvp/files-fixed.pym", "utf8")) +
  '\nflow createFile() -> Unit effects(state.File) { unknown "Which file?"; return unit; }\n';
let app, browser;
try {
  await writeFile(join(root, "files.pym"), original);
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1080 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await expect(page.locator(".cm-content")).toContainText("flow process");
  await page.getByLabel("Check as I edit").uncheck();
  await editAs(page, "Steps");
  const blocks = stepsOf(page);
  await blocks
    .locator(".visual-definition")
    .filter({ hasText: "File" })
    .locator("summary")
    .first()
    .click();
  const lifecycle = blocks.getByLabel("File lifecycle", { exact: true });
  await expect(lifecycle).toContainText("Starts in Open");
  await expect(lifecycle).toContainText("Closed · cleanup complete");
  const cancellation = blocks.getByRole("group", {
    name: "If cancelled",
    exact: true,
  });
  const destination = cancellation.getByLabel("Destination state", {
    exact: true,
  });
  await openStep(cancellation, "becomes");
  await expect(destination).toHaveValue("Closed");
  await destination.focus();
  await destination.press("Home");
  await destination.press("Enter");
  await expect(destination).toHaveValue("Open");
  await expect(finding(page, "O004").first()).toBeVisible();
  await expect(page.locator(".cm-content")).toContainText(
    "on cancel { transition f -> Open;",
  );
  await blocks.getByRole("button", { name: "Undo", exact: true }).click();
  await openStep(cancellation, "becomes");
  await expect(
    cancellation.getByLabel("Destination state", { exact: true }),
  ).toHaveValue("Closed");
  await expect(finding(page, "O004")).toHaveCount(0);
  console.log("Keyboard cleanup and Undo are complete");
  const createdFlow = blocks.getByRole("article", {
    name: "createFile",
    exact: true,
  });
  const steps = createdFlow.getByRole("group", { name: "Steps", exact: true });
  await steps.getByText("Add a step at the end", { exact: true }).click();
  console.log(
    "Creation controls",
    await steps.locator(".visual-add").evaluate((el) => ({
      open: el.open,
      fields: [...el.querySelectorAll("select")].map((select) => ({
        label: select.closest("label")?.textContent,
        disabled: select.disabled,
      })),
    })),
  );
  await page.screenshot({
    path: browserEvidence("product-audit/resource-create-controls.png"),
    fullPage: true,
  });
  await steps
    .getByLabel("Resource to create", { exact: true })
    .selectOption("File");
  console.log("Selected File for creation");
  await steps
    .getByRole("button", { name: "Create resource", exact: true })
    .click();
  console.log("Created source", await page.locator(".cm-content").innerText());
  await expect(
    steps.locator(".step-row", { hasText: "Create a File as ownedFile" }),
  ).toBeVisible();
  console.log("Created resource block is ready");
  // At a question that stands before it, the file is not there to be changed.
  await openStep(steps, "Which file?");
  const before = steps.getByRole("group", { name: "Decide it" });
  await expect(before.getByLabel("Resource to create")).toBeVisible();
  await expect(before.getByLabel("Resource to change")).toHaveCount(0);
  await steps.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(steps.locator(".step-row").first()).toContainText("ownedFile");
  await steps
    .getByLabel("Resource to change", { exact: true })
    .selectOption("ownedFile");
  await steps.getByLabel("New state", { exact: true }).selectOption("Closed");
  console.log("Selected normal cleanup");
  await steps
    .getByRole("button", { name: "Add state change", exact: true })
    .click();
  await expect(
    steps.locator(".step-row", { hasText: "ownedFile becomes Closed" }),
  ).toBeVisible();
  console.log("Normal cleanup block is ready");
  await (await changeOf(blocks, "createFile"))
    .getByRole("button", { name: "Add cancellation steps", exact: true })
    .click();
  console.log("Added cancellation section");
  const cleanup = createdFlow.getByRole("group", {
    name: "If cancelled",
    exact: true,
  });
  await expect(
    cleanup.getByLabel("What still needs deciding?", { exact: true }),
  ).toHaveValue("How are resources settled if cancelled?");
  // Decided where it stands: the step takes the place of the question.
  const instead = cleanup.getByRole("group", { name: "Decide it" });
  await instead
    .getByLabel("Resource to change", { exact: true })
    .selectOption("ownedFile");
  await instead.getByLabel("New state", { exact: true }).selectOption("Closed");
  await instead
    .getByRole("button", { name: "Add state change", exact: true })
    .click();
  await expect(
    cleanup.locator(".step-row", { hasText: "ownedFile becomes Closed" }),
  ).toBeVisible();
  await expect(cleanup.locator(".step-row")).toHaveCount(1);
  await expect(finding(page, "O004")).toHaveCount(0);
  await expect(finding(page, "O001")).toHaveCount(0);
  await expect(finding(page, "C001")).toHaveCount(0);
  await expect(lifecycle).toBeVisible();
  await page.setViewportSize({ width: 540, height: 960 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  assert.deepEqual(
    axe.violations.map((v) => ({
      id: v.id,
      nodes: v.nodes.map((n) => n.target),
    })),
    [],
  );
  await page.screenshot({
    path: browserEvidence("product-audit/block-resource-lifecycle.png"),
    fullPage: true,
  });
  assert.equal(await readFile(join(root, "files.pym"), "utf8"), original);
  console.log(
    "Declared lifecycle is readable; keyboard cleanup edit exposes the real cancellation leak; Undo clears it. Created a resource and settled normal/cancellation exits in Blocks; no unreachable work. Narrow layout and axe pass; disk unchanged.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
