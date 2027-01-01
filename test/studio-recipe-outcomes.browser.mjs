// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openView, beginWith, openFindings } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-recipe-outcomes-"));
let app, browser;
try {
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1500, height: 1050 },
  });
  await page.goto(app.url + "&view=editor");
  await page.getByRole("button", { name: "Start a design" }).click();
  await beginWith(page, "A request that is sent twice");
  // Pressed the moment it is offered, it runs: what a check found is told a
  // little before what can be run.
  await page.evaluate(() => {
    const press = () => {
      const explore = [...document.querySelectorAll("button")].find(
        (button) => button.textContent.trim() === "Explore retry behaviour",
      );
      if (!explore || explore.disabled) return;
      offered.disconnect();
      explore.click();
    };
    const offered = new MutationObserver(press);
    offered.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
    });
  });
  await page
    .getByRole("button", { name: "Create and check", exact: true })
    .click();
  await openFindings(page);
  await openView(page, "How it comes to that");
  await expect(page.locator(".trace-way .is-end .broken")).toHaveText("2");
  await page.getByRole("button", { name: "New design file" }).click();
  await beginWith(page, "What goes in");
  await page
    .getByRole("button", { name: "Create and check", exact: true })
    .click();
  await page
    .getByRole("region", { name: "Guided design" })
    .getByRole("button", { name: "Preview types and signatures", exact: true })
    .click();
  await expect(page.locator(".scaffold-preview")).toContainText(
    "function main",
  );
  await expect(page.locator(".scaffold-preview")).toContainText("quantity");
  await expect(page.locator(".scaffold-preview")).toContainText(
    "Open decision",
  );
  console.log(
    "Guided outcomes: retry exposes source-mapped double delivery; unfinished component still produces a readable signature preview.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
