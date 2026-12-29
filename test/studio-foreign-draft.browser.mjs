// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  openArchitectureStore,
  closeArchitectureStore,
  saveStoreCheckpoint,
  exportStoreHistory,
  importStoreHistory,
  saveStoreDraft,
} from "../dist/architecture/store.js";
import { startStudio } from "../dist/studio/server.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { architectureDocument } from "../dist/architecture/store-document.js";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-foreign-draft-ui-"));
let a, b, app, browser;
try {
  for (const path of ["local", "remote"]) await mkdir(join(root, path));
  a = await openArchitectureStore(join(root, "local"));
  b = await openArchitectureStore(join(root, "remote"));
  const current = await saveStoreCheckpoint(a, "Local design", "This machine", [
    { path: "local.md", text: "Keep local decisions." },
  ]);
  const origin = await saveStoreCheckpoint(
    b,
    "Remote review",
    "Other machine",
    [{ path: "remote.md", text: "Original remote text." }],
  );
  await saveStoreDraft(b, 0, {
    kind: "document",
    baseRevision: origin.id,
    label: "Finish remote decision",
    document: { path: "remote.md", text: "Unfinished remote decision." },
  });
  await importStoreHistory(a, exportStoreHistory(b));
  closeArchitectureStore(a);
  a = null;
  closeArchitectureStore(b);
  b = null;
  app = await startStudio({ path: join(root, "local") });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await expect(page.locator("body")).toContainText(
    "What you wrote on “remote.md” is kept.",
  );
  await page
    .getByRole("button", { name: "Go on with it", exact: true })
    .click();
  await expect(page.getByLabel("Document path", { exact: true })).toHaveValue(
    "remote.md",
  );
  await page.screenshot({
    path: browserEvidence("product-audit/foreign-draft-probe.png"),
    fullPage: true,
  });
  await expect(page.getByLabel("Document text", { exact: true })).toHaveValue(
    "Unfinished remote decision.",
  );
  await page
    .getByRole("button", {
      name: "Save",
      exact: true,
    })
    .click();
  await expect(page.getByLabel("Document path", { exact: true })).toHaveCount(
    0,
  );
  const overview = await queries.architectureOverview(app.service.architecture);
  assert.notEqual(overview.index.id, current.id);
  assert.equal(
    (
      await architectureDocument(
        app.service.architecture,
        overview.index.id,
        "local.md",
      )
    ).text,
    "Keep local decisions.",
  );
  assert.equal(
    (
      await architectureDocument(
        app.service.architecture,
        overview.index.id,
        "remote.md",
      )
    ).text,
    "Unfinished remote decision.",
  );
  console.log(
    "A draft from elsewhere is offered with the documents, and saves explicitly as a new current document while preserving local work.",
  );
} finally {
  if (a) closeArchitectureStore(a);
  if (b) closeArchitectureStore(b);
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
