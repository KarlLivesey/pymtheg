// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setupProject } from "../dist/project/setup.js";
import { startStudio } from "../dist/studio/server.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { architectureDocument } from "../dist/architecture/store-document.js";
import * as imports from "../dist/architecture/imports.js";
import { openImport } from "./studio-places.ts";
const root = await mkdtemp(join(tmpdir(), "pym-source-profile-ui-")),
  expect = baseExpect.configure({ timeout: 0 });
let app, browser, context;
try {
  await mkdir(join(root, "docs"));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "README.md"), "# Project");
  await writeFile(join(root, ".hidden.md"), "# Hidden root note");
  await writeFile(join(root, "docs", ".private.md"), "# Hidden nested note");
  await writeFile(join(root, "docs", "design.md"), "# Plan");
  await writeFile(join(root, "package.json"), '{"private":true}');
  await writeFile(join(root, "src", "code.pym"), "flow main() -> Unit {}");
  const initial = await setupProject(
    root,
    "Same source",
    true,
    new AbortController().signal,
  );
  app = await startStudio({ path: root });
  const retained = await queries.architectureOverview(app.service.architecture);
  assert.ok(
    !retained.index.documents.some(
      (d) => d.path === ".hidden.md" || d.path === "docs/.private.md",
    ),
  );
  const overview = await queries.architectureOverview(app.service.architecture);
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  async function previewFolder(id) {
    await openImport(page);
    await page.getByLabel("Import action").selectOption(id);
    const folder = page.getByLabel("Choose a folder");
    if (id === "scoped") await expect(folder).toBeChecked();
    else await folder.check();
    await page
      .getByLabel("Architecture folder", { exact: true })
      .setInputFiles(root);
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/api/architecture/import-preview"),
    );
    await page
      .getByRole("button", { name: "Preview import", exact: true })
      .click();
    return response;
  }
  const received = await previewFolder(overview.sources[0].id);
  const preview = await received.json();
  if (preview.summary.changed.length) {
    const incoming = JSON.parse(received.request().postData());
    const path = preview.summary.changed[0];
    console.log(
      "Inventory before:",
      (
        await architectureDocument(
          app.service.architecture,
          initial.documentation.revision,
          path,
        )
      ).text,
    );
    console.log(
      "Inventory incoming:",
      incoming.documents.find((d) => d.path === path)?.text,
    );
  }
  assert.deepEqual(preview.conflicts, [], JSON.stringify(preview));
  assert.deepEqual(preview.summary.changed, [], JSON.stringify(preview));
  assert.deepEqual(preview.summary.added, [], JSON.stringify(preview));
  assert.deepEqual(preview.summary.removed, [], JSON.stringify(preview));
  await page
    .getByRole("button", { name: "Save reviewed import", exact: true })
    .click();
  await expect(
    page.getByText("Architecture updated.", { exact: false }),
  ).toBeVisible();
  assert.equal(
    (await queries.architectureOverview(app.service.architecture))
      .activeRevision,
    initial.documentation.revision,
  );
  // Reuse the folder to check that saved patterns filter the upload itself.
  await imports.importArchitecture(
    app.service.architecture,
    "Scoped",
    [{ path: "package.json", text: '{"private":true}' }],
    new AbortController().signal,
    {
      mode: "add",
      source: {
        id: "scoped",
        label: "Scoped",
        kind: "folder",
        include: ["*.json", "docs/**"],
        exclude: ["docs/design.md"],
        attach: ["README.md", "docs/design.md"],
      },
    },
  );
  await page.reload();
  const scoped = await previewFolder("scoped");
  assert.ok(scoped.ok(), await scoped.text());
  // Only the document and attachment are kept, even when many skipped
  // files share one directory entry in the saved inventory.
  const picked = await page
    .getByLabel("Architecture folder")
    .evaluate((input) => input.files.length);
  await expect(
    page.getByText(
      `1 document selected · ${(picked - 2).toLocaleString()} files skipped`,
    ),
  ).toBeVisible();
  const uploaded = scoped.request().postDataJSON().documents;
  const inventory = uploaded.find((d) =>
    d.path.startsWith(".pymtheg-imports/"),
  );
  assert.deepEqual(JSON.parse(inventory.text).attachments, [
    {
      path: "README.md",
      bytes: 9,
      sha256: createHash("sha256").update("# Project").digest("hex"),
    },
  ]);
  assert.deepEqual(
    uploaded
      .map((d) => d.path)
      .filter((path) => !path.startsWith(".pymtheg-imports/")),
    ["package.json"],
  );
  // A reopened picker starts empty and must not offer the previous preview.
  const open = page.getByRole("button", {
    name: "Import documents",
    exact: true,
  });
  const review = page.getByRole("region", { name: "Import preview" });
  await expect(review).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await open.click();
  await expect(
    page.getByRole("button", { name: "Preview import", exact: true }),
  ).toBeDisabled();
  await expect(review).toBeHidden();
  // Reuse the folder for a new source. Only selected documents leave the browser.
  await page.getByLabel("Import action").selectOption("");
  await page.getByLabel("Choose a folder").check();
  await page
    .getByLabel("Architecture folder", { exact: true })
    .setInputFiles(root);
  await page.getByText("Filter folder files").click();
  await page.getByLabel("Include patterns").fill("docs/**\n*.json");
  const exclude = page.getByLabel("Exclude patterns");
  await exclude.fill("docs/design.md");
  await page.getByText("Review folder selection", { exact: true }).click();
  const reasons = page.getByRole("list", { name: "Skipped files by reason" });
  await expect(reasons).toContainText("Excluded by a pattern (1)");
  const request = page.waitForRequest((r) =>
    r.url().endsWith("/api/architecture/import-preview"),
  );
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  const added = (await request).postDataJSON();
  assert.deepEqual(added.source.include, ["docs/**", "*.json"]);
  assert.deepEqual(added.source.exclude, ["docs/design.md"]);
  assert.deepEqual(
    added.documents
      .filter((d) => !d.path.startsWith(".pymtheg-imports/"))
      .map((d) => d.path),
    ["package.json"],
  );
  await expect(review).toBeVisible();
  await exclude.clear();
  await expect(review).toBeHidden();
  await expect(reasons).not.toContainText("Excluded by a pattern");
  console.log(
    "Studio folder refresh respects the init selection, preserves CLI source location and creates no unnecessary checkpoint.",
  );
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
