// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
// Copy into test/ and run only through pc-tools headless.
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-trial-assumptions-ui-"));
let app, browser;
try {
  const source =
    "op fetch() -> Unit effects(remote.Store) atomic; flow main() -> Bool effects(remote.Store) { call fetch(); return true; }";
  await writeFile(join(root, "main.pym"), source);
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await expect(
    page.getByRole("button", { name: "Try it", exact: true }),
  ).toBeVisible();
  // On a phone, too, it is there without opening a menu.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Try it", exact: true }).click();
  const panel = page.getByRole("region", { name: "Try inputs", exact: true });
  await panel
    .getByRole("button", { name: "Run these inputs", exact: true })
    .click();
  await expect(panel.locator(".trial-result")).toContainText("true");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await panel
    .locator("summary")
    .filter({ hasText: "Assumptions for this example" })
    .click();
  await expect(panel.locator(".trial-result")).toContainText(
    "environment contracts",
  );
  await expect(panel.locator(".trial-result")).toContainText(
    "atomic boundary explicitly assumed",
  );
  await expect(panel.locator(".trial-result")).toContainText(
    "cancellation is not injected",
  );
  // Without that word no inputs could give a result: what is missing is said,
  // and none are asked for.
  await page.locator(".cm-content").press("ControlOrMeta+a");
  await page.keyboard.insertText(source.replace(" atomic;", ";"));
  await page.getByRole("button", { name: /Check design/ }).click();
  await expect(panel).toContainText("main cannot be tried out yet");
  await expect(
    page.getByRole("heading", { name: "Try it", exact: true }),
  ).toBeVisible();
  await expect(panel).toContainText("write atomic at fetch");
  await expect(
    panel.getByRole("button", { name: "Run these inputs" }),
  ).toHaveCount(0);
  console.log(
    "The returned model value shows its environmental and cancellation assumptions.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
