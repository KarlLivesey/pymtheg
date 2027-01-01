// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
// Readiness and actual content determine correctness, never machine speed.
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { act, beginWith, finding, openFindings } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-edit-safety-"));
let app, browser;
try {
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    }),
    page = await context.newPage();
  await page.goto(app.url + "&view=editor");
  await page.getByRole("button", { name: "Start a design" }).click();
  await beginWith(page, "Something done again");
  await page.getByRole("button", { name: "Create and check" }).click();
  const coach = page.getByRole("region", { name: "Guided design" });
  await expect(coach).toContainText("600 external calls");
  await page.locator(".cm-content").press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  // The focus comes back to where its action is.
  const add = page.getByRole("button", { name: "More", exact: true });
  await act(page, "Add a block…");
  await expect(
    page.getByRole("button", { name: /Leave a visible question/ }),
  ).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();
  await act(page, "Add a block…");
  await page.getByRole("button", { name: /Name a reusable decision/ }).click();
  await expect(page.locator(".cm-content")).toContainText(">= 0;");
  await page.getByRole("button", { name: /Check design/ }).click();
  await openFindings(page);
  await expect(finding(page, "P002")).toHaveCount(0);
  await page.getByLabel("Check as I edit").uncheck();
  await page.locator(".cm-content").press("ControlOrMeta+End");
  await page.keyboard.insertText("\n// unsaved marker\n");
  await finding(page, "K002").click();
  // Of an older text: the row opens alone, and leads to that text.
  await expect(page.locator(".cm-content")).toContainText("unsaved marker");
  await page.getByRole("button", { name: /^Go to line/ }).click();
  await expect(
    page.getByText("Text of the check", { exact: true }),
  ).toBeVisible();
  if (
    (await page.locator(".cm-content").innerText()).match(/rule name/g)
      ?.length > 1
  )
    throw Error("Insertion replayed into snapshot");
  await page.getByRole("button", { name: /Back to editing/ }).click();
  await expect(page.locator(".cm-content")).toContainText("unsaved marker");
  await page.locator(".cm-content").press("ControlOrMeta+End");
  await page.keyboard.insertText("~");
  await page.getByRole("button", { name: /Check design/ }).click();
  await expect(coach).toContainText("budget cannot be checked");
  await expect(coach).not.toContainText("fits the declared budget");
  await expect(coach).not.toContainText("null external");
  await page.getByRole("button", { name: "New design file" }).click();
  await beginWith(page, "A rule");
  await page.getByRole("button", { name: "Create and check" }).click();
  await expect(page.locator(".where")).toContainText("eligibility.pym");
  await expect(page.locator(".cm-content")).toContainText("rule eligible");
  await expect(page.locator(".cm-content")).not.toContainText("rule name");
  console.log(
    "Editing safety: valid snippet defaults, one-shot document-bound insertion, preserved snapshot, and no budget assurance after syntax errors passed.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
