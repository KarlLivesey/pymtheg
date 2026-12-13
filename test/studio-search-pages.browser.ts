// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";
const root = await mkdtemp(join(tmpdir(), "pym-search-ui-"));
const expect = baseExpect.configure({ timeout: 0 });
let app, browser;
try {
  app = await startStudio({ path: root });
  await studio.importArchitecture(
    app.service,
    "Search collection",
    Array.from({ length: 125 }, (_, i) => ({
      path: `doc${String(i).padStart(3, "0")}.md`,
      text: `# Design ${i}\nSearchneedle ${i}\n`,
    })),
    new AbortController().signal,
  );
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(0);
  // Fail each record page once. Retry must preserve the filter and any rows.
  const failed = new Set<string>();
  await page.route("**/api/architecture/records-page?*", async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const offset = params.get("offset") ?? "";
    if (params.get("query") === "Design" && !failed.has(offset)) {
      failed.add(offset);
      await route.fulfill({
        status: 503,
        json: { error: "Records unavailable." },
      });
    } else await route.continue();
  });
  await page.goto(app.url + "&view=editor");
  const search = page.getByRole("textbox", {
    name: "Search architecture",
    exact: true,
  });
  await search.fill("Design");
  const rows = page
    .getByRole("list", { name: "Design records" })
    .getByRole("listitem");
  const alert = page.locator(".architecture-list").getByRole("alert");
  const retry = alert.getByRole("button", { name: "Retry loading records" });
  await expect(alert).toContainText("Records unavailable.");
  await retry.click();
  await expect(rows).toHaveCount(100);
  await page.getByRole("button", { name: "Show next 100 records" }).click();
  await expect(alert).toContainText("Couldn’t load more design records.");
  await expect(rows).toHaveCount(100);
  await retry.click();
  await expect(rows).toHaveCount(125);
  await expect(rows.last()).toContainText("Design 124");
  await expect(search).toHaveValue("Design");
  await expect(alert).toHaveCount(0);

  // Reading a result on the second page should keep our place in the list.
  const lastRecord = rows.last().getByRole("button");
  await lastRecord.focus();
  await lastRecord.press("Enter");
  const back = page.getByRole("button", {
    name: "← Back to records",
    exact: true,
  });
  await expect(back).toBeFocused();
  await back.press("Enter");
  await expect(lastRecord).toBeFocused();
  await expect(lastRecord).toBeInViewport();
  await expect(rows).toHaveCount(125);
  await expect(search).toHaveValue("Design");

  // On a phone the owner picker travels with the filters, above the rows.
  await page.setViewportSize({ width: 390, height: 844 });
  const filters = page.getByRole("button", { name: /^Filters/ });
  await filters.press("Enter");
  await page.getByLabel("Record owner").selectOption("documents");
  await filters.press("Enter");
  await expect(filters).toHaveText("Filters (1)");
  await expect(rows).toHaveCount(100);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page
    .getByRole("button", { name: "Documents and decisions", exact: true })
    .click();
  await search.fill("Searchneedle");
  await expect(
    page.getByText("125 matches · showing up to 100", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".architecture-row")).toHaveCount(100);
  await page
    .getByRole("button", { name: "Show more documents", exact: true })
    .click();
  await expect(page.locator(".architecture-row")).toHaveCount(125);
  await expect(
    page.getByRole("button", { name: "Show more documents", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: /doc124.md/ }).click();
  await expect(page.locator(".architecture-detail")).toContainText(
    "Searchneedle 124",
  );
  await page.screenshot({
    path: browserEvidence("product-audit/search-last-page.png"),
    fullPage: true,
  });
  console.log(
    "Full-text search exposes all 125 results and opens the final document through bounded pages.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
