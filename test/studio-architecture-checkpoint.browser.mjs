// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as imports from "../dist/architecture/imports.js";
import { openHistory } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-name-version-ui-"));
let app, browser;
try {
  app = await startStudio({ path: root });
  const original = await imports.importArchitecture(
    app.service.architecture,
    "Initial baseline",
    [{ path: "design.md", text: "Accepted design" }],
    new AbortController().signal,
  );
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1500, height: 1050 },
  });
  await page.goto(app.url + "&view=editor");
  // Cancelling the naming form returns focus to the More menu's button.
  const more = page.getByRole("button", { name: "More", exact: true });
  await more.click();
  await page
    .getByRole("menuitem", { name: "Name current version", exact: true })
    .click();
  const form = page.getByRole("form", { name: "Name current version" });
  await form
    .getByRole("button", { name: "Cancel naming", exact: true })
    .click();
  await expect(form).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.click();
  await page
    .getByRole("menuitem", { name: "Name current version", exact: true })
    .click();
  await form
    .getByLabel("Version name", { exact: true })
    .fill("Ready for API review");
  // A user who moves on while the save is pending keeps their place: the
  // save is held, a tab is chosen, and the tab keeps focus once it lands.
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route("**/api/architecture/checkpoint", async (route) => {
    await held;
    await route.continue();
  });
  await form
    .getByRole("button", { name: "Save named version", exact: true })
    .click();
  const changes = page.getByRole("button", {
    name: "Attention",
    exact: true,
  });
  await changes.click();
  await expect(changes).toBeFocused();
  release();
  await expect(form).toHaveCount(0);
  await expect(changes).toBeFocused();
  const current = (await queries.architectureOverview(app.service.architecture))
    .index;
  assert.notEqual(current.id, original.id);
  assert.equal(current.snapshotHash, original.snapshotHash);
  await openHistory(page);
  await expect(page.getByLabel("Stored revision")).toHaveValue(current.id);
  await expect(page.locator(".architecture-revision-context")).toContainText(
    "Saved after: Initial baseline",
  );
  const options = await page
    .getByLabel("Stored revision")
    .locator("option")
    .allTextContents();
  assert.ok(options.some((s) => s.includes("Initial baseline")));
  assert.ok(options.some((s) => s.includes("Ready for API review")));
  await page.screenshot({
    path: browserEvidence("product-audit/named-checkpoint.png"),
    fullPage: true,
  });
  await page
    .getByLabel("Compare with", { exact: true })
    .selectOption(original.id);
  await expect(page.locator(".architecture-changes")).toContainText(
    "0 records changed",
  );
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Export all history", exact: true })
    .click();
  const preview = page.getByRole("dialog", { name: "Review history export" });
  await expect(preview).toContainText("Named revisions: 2");
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.click();
  await page
    .getByRole("menuitem", { name: "Export all history", exact: true })
    .click();
  await preview.getByRole("button", { name: "Download history" }).click();
  const download = await downloaded,
    path = join(root, "history.json");
  await download.saveAs(path);
  const archive = JSON.parse(await readFile(path, "utf8"));
  assert.equal(archive.schema, "pymtheg.architecture-history/v4");
  assert.equal(archive.snapshots.length, 1);
  assert.equal(archive.revisions.length, 2);
  assert.equal(archive.revisions[0].parentId, original.id);
  assert.equal(archive.revisions[1].parentId, null);
  await page.reload();
  await expect(page.getByLabel("Stored revision")).toHaveValue(current.id);
  await page.getByLabel("Stored revision").selectOption(original.id);
  await expect(
    page.getByText(/This is an earlier version of the plan/),
  ).toBeVisible();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "Name current version", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  // Nothing is added to it, and beside the map, which is of today, it says
  // that the list is not.
  await expect(
    page.getByRole("button", { name: "New record", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect(
    page.getByText(/show an earlier version of the plan/),
  ).toBeVisible();
  // Home is of the current plan: its links open that, not the historical
  // revision on show.
  await page.getByRole("link", { name: /^Pymtheg, .*: Home$/ }).click();
  await page
    .getByRole("region", { name: "Next to build" })
    .getByRole("button", { name: "Plan records from a document" })
    .click();
  await expect(
    page.getByText(/This is an earlier version of the plan/),
  ).toHaveCount(0);
  console.log(
    "Named checkpoint GUI: two names, one content snapshot, no invented content diff, portable v4 history, reload and historical-view protection.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
