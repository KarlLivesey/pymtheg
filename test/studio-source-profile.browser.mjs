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
import { openImport, renew } from "./studio-places.ts";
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
    await renew(page, id);
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/api/architecture/import-preview"),
    );
    await page.getByLabel("Folder to add", { exact: true }).setInputFiles(root);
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
  const form = page.getByRole("region", { name: "Add documents" });
  await expect(form).toContainText("nothing changed");
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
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
  await expect(form).toContainText(/\d+ other files are not taken/);
  await expect(form).toContainText("One file is only noted");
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
  // Opened again it begins anew.
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await openImport(page);
  await expect(
    form.getByRole("heading", { name: "Which files?" }),
  ).toBeVisible();
  // Reuse the folder for a new source. Only selected documents leave the browser.
  await form
    .locator("summary")
    .filter({ hasText: /^More$/ })
    .click();
  await form.getByLabel("Only these").fill("docs/**\n*.json");
  await form.getByLabel("Not these").fill("docs/design.md");
  const request = page.waitForRequest((r) =>
    r.url().endsWith("/api/architecture/import-preview"),
  );
  await page.getByLabel("Folder to add", { exact: true }).setInputFiles(root);
  const added = (await request).postDataJSON();
  assert.deepEqual(added.source.include, ["docs/**", "*.json"]);
  assert.deepEqual(added.source.exclude, ["docs/design.md"]);
  assert.deepEqual(
    added.documents
      .filter((d) => !d.path.startsWith(".pymtheg-imports/"))
      .map((d) => d.path),
    ["package.json"],
  );
  await form.getByText(/other files are not taken/).click();
  const reasons = page.getByRole("list", { name: "Skipped files by reason" });
  await expect(reasons).toContainText("Left out by a pattern (1)");
  // Patterns count once one is done with writing them.
  const not = form.getByLabel("Not these"),
    leftOut = await not.inputValue();
  await not.fill("");
  await not.press("Tab");
  await expect(reasons).not.toContainText("Left out by a pattern");
  await not.fill(leftOut);
  await not.press("Tab");
  await expect(reasons).toContainText("Left out by a pattern (1)");
  // What was found stays while a name is written, and goes under it.
  await writeFile(join(root, "docs/extra.md"), "# Extra\n");
  await page.getByLabel("Folder to add", { exact: true }).setInputFiles(root);
  const add = form.getByRole("button", { name: "Add 1 document", exact: true });
  await expect(add).toBeEnabled();
  await form.getByLabel("A name for where they come from").fill("Ours");
  await expect(add).toBeEnabled();
  await form.getByLabel("A name for where they come from").fill("");
  // Added, and chosen again: the same folder, as something of it came before.
  await add.click();
  await expect(form).toHaveCount(0);
  await openImport(page);
  await page.getByLabel("Folder to add", { exact: true }).setInputFiles(root);
  await expect(
    form.getByRole("heading", { name: /as before: nothing changed$/ }),
  ).toBeVisible();
  await form.getByRole("button", { name: "It is another folder" }).click();
  await expect(form).not.toContainText("as before");
  await expect(form).toContainText("here already");
  console.log(
    "Studio folder refresh respects the init selection, preserves CLI source location and creates no unnecessary checkpoint.",
  );
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
