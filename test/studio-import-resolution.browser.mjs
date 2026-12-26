// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
// Run the entire controller through pc-tools headless.
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as edits from "../dist/architecture/edits.js";
import { architectureDocument } from "../dist/architecture/store-document.js";
import * as imports from "../dist/architecture/imports.js";
import { interceptFirst } from "./browser-intercept.ts";
import { openImport } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-import-review-ui-"));
let app, browser;
try {
  app = await startStudio({ path: root });
  const signal = new AbortController().signal,
    source = { id: "spec", label: "Storage design", kind: "upload" };
  let initial = await imports.importArchitecture(
    app.service.architecture,
    "Original",
    [{ path: "design.md", text: "Original decision" }],
    signal,
    { source, mode: "add" },
  );
  await edits.editArchitectureDocument(
    app.service.architecture,
    initial.id,
    "design.md",
    "Local decision",
    "Local",
    signal,
  );
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await openImport(page);
  await page.getByLabel("Import action").selectOption("spec");
  const files = page.getByLabel("Architecture files", { exact: true });
  const upstream = {
    name: "design.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("Upstream decision"),
  };
  await files.setInputFiles(upstream);
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  const conflict = page.getByRole("region", {
    name: "Resolve import conflicts",
  });
  await expect(conflict).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save reviewed import", exact: true }),
  ).toBeDisabled();
  await conflict.getByText("Your current version", { exact: true }).click();
  await conflict.getByText("Incoming version", { exact: true }).click();
  await expect(conflict).toContainText("Local decision");
  await expect(conflict).toContainText("Upstream decision");
  const choice = conflict.getByLabel("Keep which version of design.md?");
  await choice.selectOption("keep-both");
  // Keep the submitted choice visible until the review returns.
  const held = Promise.withResolvers();
  await interceptFirst(
    page,
    "**/api/architecture/import-preview",
    async (route) => {
      await held.promise;
      await route.continue();
    },
  );
  try {
    const request = page.waitForRequest("**/api/architecture/import-preview");
    await conflict
      .getByRole("button", { name: "Review resolved import", exact: true })
      .click();
    await request;
    assert.ok(await choice.isDisabled());
  } finally {
    held.resolve();
  }
  await expect(conflict).toHaveCount(0);
  await page
    .getByRole("button", { name: "Save reviewed import", exact: true })
    .click();
  await expect(
    page.getByText("Architecture updated.", { exact: false }),
  ).toBeVisible();
  const index = (await queries.architectureOverview(app.service.architecture))
    .index;
  assert.equal(
    (
      await architectureDocument(
        app.service.architecture,
        index.id,
        "design.md",
      )
    ).text,
    "Local decision",
  );
  const copy = index.documents.find((d) => d.path.startsWith("imports/"));
  assert.ok(copy);
  assert.equal(
    (await architectureDocument(app.service.architecture, index.id, copy.path))
      .text,
    "Upstream decision",
  );
  await openImport(page);
  await page.getByLabel("Import action").selectOption("spec");
  await files.setInputFiles(upstream);
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Resolve import conflicts" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Save reviewed import", exact: true })
    .click();
  await openImport(page);
  await files.setInputFiles({
    ...upstream,
    buffer: Buffer.from("Upstream revision 3"),
  });
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await expect(
    page.getByRole("region", { name: "Resolve import conflicts" }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Save reviewed import", exact: true })
    .click();
  // Saved and shown: the reviewed import closes once its commit is read back.
  await expect(
    page.getByRole("button", { name: "Save reviewed import", exact: true }),
  ).toHaveCount(0);
  const refreshed = (
    await queries.architectureOverview(app.service.architecture)
  ).index;
  assert.equal(
    (
      await architectureDocument(
        app.service.architecture,
        refreshed.id,
        "design.md",
      )
    ).text,
    "Local decision",
  );
  assert.equal(
    (
      await architectureDocument(
        app.service.architecture,
        refreshed.id,
        copy.path,
      )
    ).text,
    "Upstream revision 3",
  );
  await page.screenshot({
    path: browserEvidence("product-audit/import-conflict-tracking.png"),
    fullPage: true,
  });
  console.log(
    "GUI source conflict: keep-both preserved local content, unchanged refresh needed no conflict, and the tracked copy followed the next upstream change.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
