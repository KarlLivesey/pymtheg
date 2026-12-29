// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, unlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { previewProjectDocumentation } from "../dist/project/documents.js";
import { browserEvidence } from "./browser-evidence.ts";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as imports from "../dist/architecture/imports.js";
import { architectureDocument } from "../dist/architecture/store-document.js";
import { openSetup } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-document-removal-ui-"));
let app, browser;
try {
  await mkdir(join(root, "docs"));
  await writeFile(
    join(root, "docs/design.md"),
    "# Design\nOriginal retained text.",
  );
  const { workspace } = await initializeWorkspace(root);
  const initial = await previewProjectDocumentation(
    root,
    workspace,
    true,
    new AbortController().signal,
  );
  app = await startStudio({ path: root });
  await unlink(join(root, "docs/design.md"));
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 960 },
  });
  // Someone else has the document open.
  const reading = await browser.newPage();
  reading.setDefaultTimeout(0);
  await reading.goto(app.url + "&view=documents");
  const rows = reading.locator(".document-row");
  await expect(rows).toHaveCount(1);
  await reading.evaluate(() => {
    location.hash += "&doc=docs/design.md&at=design";
  });
  const text = reading.getByRole("region", { name: "Retained document" });
  await expect(text).toContainText("Original retained text.");
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await openSetup(page);
  const dialog = page.getByRole("dialog", { name: "Set up this project" });
  await dialog
    .getByRole("button", { name: "Review project setup", exact: true })
    .click();
  const changes = dialog.getByRole("region", { name: "Documentation changes" });
  await expect(changes).toContainText(
    "Importing would add 0, change 0 and remove 1.",
  );
  await expect(changes).not.toContainText(".pymtheg-imports");
  await expect(changes).toContainText("docs/design.md");
  await page.screenshot({
    path: browserEvidence("product-audit/document-removal-preview.png"),
    fullPage: true,
  });
  // The submit label changes while the request is pending. Its disappearance
  // does not mean the removal has committed; wait for the response first.
  const removal = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/project/initialize") &&
      response.request().method() === "POST",
  );
  await dialog
    .getByRole("button", { name: "Apply document removals", exact: true })
    .click();
  assert.equal((await removal).status(), 200);
  await expect(
    dialog.getByRole("button", { name: "Importing documents…", exact: true }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("button", {
      name: "Apply document removals",
      exact: true,
    }),
  ).toHaveCount(0);
  assert.ok(
    !(
      await queries.architectureOverview(app.service.architecture)
    ).index.documents.some((doc) => doc.path === "docs/design.md"),
  );
  assert.equal(
    (
      await architectureDocument(
        app.service.architecture,
        initial.revision,
        "docs/design.md",
      )
    ).text,
    "# Design\nOriginal retained text.",
  );
  const isGone = reading.getByRole("heading", { name: "“Design” is gone" }),
    asItWas = reading.getByRole("button", { name: "Show it as it was" });
  await expect(asItWas).toBeVisible();
  await expect(isGone).toBeVisible();
  // Nothing in the address changed: Back leads to the list, and asks for
  // nothing that is not there.
  await expect(reading).toHaveURL(/design\.md&at=design$/);
  let asked = 0;
  await reading.route("**/api/architecture/document?*", (route) => {
    asked++;
    return route.continue();
  });
  await reading.goBack();
  await expect(isGone).toHaveCount(0);
  await expect(reading).toHaveURL(/view=documents$/);
  assert.equal(asked, 0);
  await reading.goForward();
  await expect(asItWas).toBeVisible();
  // It stays so while others write.
  await imports.importArchitecture(
    app.service.architecture,
    "Another",
    [
      {
        path: "docs/other.md",
        text: "# Other\n\nOnly in the current version.",
      },
    ],
    new AbortController().signal,
  );
  const other = rows.filter({ hasText: "other.md" });
  await expect(other).toBeVisible();
  await expect(isGone).toBeVisible();
  // Whoever chooses another while the earlier version is on its way has the
  // other, of the version it was chosen in.
  let letGo, sent;
  const held = new Promise((resolve) => (letGo = resolve)),
    isSent = new Promise((resolve) => (sent = resolve));
  const earlier = "**/api/architecture?*revision=*";
  await reading.route(earlier, async (route) => {
    sent();
    await held;
    await route.continue().catch(() => {});
  });
  await asItWas.click();
  await isSent;
  await other.click();
  await expect(text).toContainText("Only in the current version.");
  letGo();
  await reading.unroute(earlier);
  await expect(reading).toHaveURL(/doc=docs%2Fother\.md$|doc=docs\/other\.md$/);
  await reading.goBack();
  await asItWas.click();
  await expect(text).toContainText("Original retained text.");
  // Nothing is planned from what an earlier version says.
  await reading.getByRole("button", { name: "More for this document" }).click();
  await expect(
    reading.getByRole("menuitem", { name: /^Plan records from it/ }),
  ).toContainText("Go back to the current version first");
  console.log(
    "Studio previews the last document removal explicitly, applies it on request and preserves its prior revision.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
