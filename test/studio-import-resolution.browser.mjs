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
import { openImport, renew } from "./studio-places.ts";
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
  await renew(page, "spec");
  const files = page.getByLabel("Files to add", { exact: true });
  const upstream = {
    name: "design.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("Upstream decision"),
  };
  await files.setInputFiles(upstream);
  const form = page.getByRole("region", { name: "Add documents" });
  const conflict = form.getByRole("group", { name: /design\.md/ });
  await expect(conflict).toBeVisible();
  const add = form.locator(".bring-end .primary");
  await expect(add).toBeDisabled();
  await expect(form).toContainText("First say which one stays.");
  await conflict.getByText("Look at both", { exact: true }).click();
  await expect(conflict.getByRole("region", { name: "Here" })).toContainText(
    "Local decision",
  );
  await expect(
    conflict.getByRole("region", { name: "In your files" }),
  ).toContainText("Upstream decision");
  // What is said can be said anew, and the button says what it does.
  await conflict.getByRole("radio", { name: /The one from your/ }).check();
  await expect(add).toHaveText("Replace 1 document");
  await conflict.getByRole("radio", { name: /^Both/ }).check();
  await expect(add).toHaveText("Add 1 document");
  await add.click();
  await expect(form).toHaveCount(0);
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
  await renew(page, "spec");
  await files.setInputFiles(upstream);
  await expect(form).toContainText("nothing changed");
  await expect(form).toContainText("There is nothing to add.");
  await expect(add).toHaveCount(0);
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await openImport(page);
  await renew(page, "spec");
  await files.setInputFiles({
    ...upstream,
    buffer: Buffer.from("Upstream revision 3"),
  });
  await expect(add).toHaveText("Replace 1 document");
  await add.click();
  await expect(form).toHaveCount(0);
  // A file that is added again, changed, can take the place of the first.
  const hooks = (text) => ({
    ...upstream,
    name: "hooks.md",
    buffer: Buffer.from(text),
  });
  await openImport(page);
  await files.setInputFiles(hooks("# Hooks\n\nTwo."));
  await expect(add).toHaveText("Add 1 document");
  await add.click();
  await expect(form).toHaveCount(0);
  await openImport(page);
  await files.setInputFiles(hooks("# Hooks\n\nThree."));
  await form.getByRole("radio", { name: /The one from your/ }).check();
  await expect(add).toHaveText("Replace 1 document");
  await add.click();
  await expect(form).toHaveCount(0);
  // A name that is said only after the file was chosen leads to its source too:
  // the first one there can be replaced then.
  const part = (name, text) => ({
    ...upstream,
    name,
    buffer: Buffer.from(text),
  });
  const more = form.locator("summary").filter({ hasText: /^More$/ }),
    called = form.getByLabel("A name for where they come from");
  await openImport(page);
  await more.click();
  await called.fill("Book");
  await files.setInputFiles([part("part.md", "One"), part("rest.md", "Two")]);
  await expect(add).toHaveText("Add 2 documents");
  await add.click();
  await expect(form).toHaveCount(0);
  await openImport(page);
  await files.setInputFiles(part("part.md", "One, changed"));
  const ofPart = form.getByRole("group", { name: /part\.md/ });
  await expect(ofPart).toContainText("came from somewhere else");
  await more.click();
  await called.fill("Book");
  await expect(ofPart).toContainText("came from somewhere else");
  // Left by a press on an answer: nothing moves from under it, and it holds.
  await ofPart.getByRole("radio", { name: /^Both/ }).click();
  await expect(ofPart).not.toContainText("came from somewhere else");
  await expect(ofPart.getByRole("radio", { name: /^Both/ })).toBeChecked();
  await expect(add).toHaveText("Add 1 document");
  await ofPart.getByRole("radio", { name: /The one from your/ }).check();
  await expect(add).toHaveText("Replace 1 document");
  await add.click();
  await expect(form).toHaveCount(0);
  // An answer for all is held as it was meant: pressed straight from the name,
  // it counts for what its source offers, and not for what was offered before.
  await openImport(page);
  await more.click();
  await called.fill("Pair");
  await files.setInputFiles([part("left.md", "L"), part("right.md", "R")]);
  await add.click();
  await expect(form).toHaveCount(0);
  await openImport(page);
  await files.setInputFiles([
    part("left.md", "L, changed"),
    part("right.md", "R, changed"),
    part("middle.md", "M"),
  ]);
  const all = form.getByRole("group", { name: /Which ones stay/ }),
    theirs = all.getByRole("radio", { name: /The ones from your/ });
  await expect(all).toContainText("2 cannot be replaced, and stay.");
  await more.click();
  await called.fill("Pair");
  await theirs.click();
  await expect(add).toHaveText("Add 1, replace 2");
  await expect(theirs).toBeChecked();
  await expect(all).not.toContainText("cannot be replaced");
  await add.click();
  await expect(form).toHaveCount(0);
  const now = (await queries.architectureOverview(app.service.architecture))
    .index;
  for (const [path, text] of [
    ["left.md", "L, changed"],
    ["right.md", "R, changed"],
    ["middle.md", "M"],
  ])
    assert.equal(
      (await architectureDocument(app.service.architecture, now.id, path)).text,
      text,
    );
  // Somebody else saves while the form is open: all is compared anew, and it
  // is asked what was not to be asked before.
  await openImport(page);
  await files.setInputFiles({ ...upstream, name: "ropes.md" });
  await expect(add).toHaveText("Add 1 document");
  await imports.importArchitecture(
    app.service.architecture,
    "Somebody",
    [{ path: "ropes.md", text: "Theirs" }],
    new AbortController().signal,
  );
  await expect(form).toContainText("Something was saved here meanwhile.");
  await expect(form.getByRole("group", { name: /ropes\.md/ })).toBeVisible();
  await expect(add).toBeDisabled();
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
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
