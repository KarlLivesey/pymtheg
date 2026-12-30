// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  openArchitectureStore,
  closeArchitectureStore,
  saveStoreCheckpoint,
  exportStoreBundle,
} from "../dist/architecture/store.js";
import { startStudio } from "../dist/studio/server.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { architectureDocument } from "../dist/architecture/store-document.js";
import { openImport } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-v3-ui-"));
let app, browser, store;
try {
  for (const name of ["source", "target"]) await mkdir(join(root, name));
  store = await openArchitectureStore(join(root, "source"));
  const original =
    "## NFR-7 Règles\nRetain café, Welsh and emoji 🌍 exactly.\n";
  const saved = await saveStoreCheckpoint(
    store,
    "Original architecture",
    "test",
    [
      { path: "règles.md", text: original },
      { path: "z.md", text: "Second document" },
    ],
  );
  const bundle = exportStoreBundle(store, saved.id);
  assert.equal(bundle.schema, "pymtheg.architecture-bundle/v3");
  closeArchitectureStore(store);
  store = null;
  app = await startStudio({ path: join(root, "target") });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  const startImport = async (value) => {
    await openImport(page);
    await page.getByLabel("Architecture files", { exact: true }).setInputFiles({
      name: "bundle.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(value)),
    });
    await page
      .getByRole("button", { name: "Preview import", exact: true })
      .click();
  };
  await startImport(bundle);
  await expect(
    page.getByRole("button", { name: "Save reviewed import", exact: true }),
  ).toBeVisible();
  assert.equal(
    (await queries.architectureOverview(app.service.architecture)).index,
    null,
  );
  await page
    .getByRole("button", { name: "Save reviewed import", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Save reviewed import", exact: true }),
  ).toHaveCount(0);
  const current = (await queries.architectureOverview(app.service.architecture))
    .index;
  assert.equal(
    (
      await architectureDocument(
        app.service.architecture,
        current.id,
        "règles.md",
      )
    ).text,
    original,
  );
  const preparing = page.waitForResponse((response) =>
    response.url().includes("/api/architecture/export?revision="),
  );
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("menuitem", {
      name: "Export documents and records",
      exact: true,
    })
    .click();
  const review = page.getByRole("dialog", { name: "Review revision export" });
  await expect(review).toContainText("Earlier revisions");
  await review.getByText(/^Document paths/).click();
  await expect(review.getByText("règles.md", { exact: true })).toBeVisible();
  const downloading = page.waitForEvent("download");
  await review.getByRole("button", { name: "Download revision" }).click();
  const download = await downloading;
  const output = join(root, "download.json");
  await download.saveAs(output);
  const exported = JSON.parse(await readFile(output, "utf8"));
  assert.deepEqual(exported, await (await preparing).json());
  assert.equal(exported.schema, "pymtheg.architecture-bundle/v3");
  assert.match(exported.contentHash, /^[a-f0-9]{64}$/);
  assert.equal(
    exported.documents.find((d) => d.path === "règles.md").text,
    original,
  );
  const broken = structuredClone(exported);
  broken.documents.find((d) => d.path === "règles.md").text =
    "changed without updating the checksum";
  await startImport(broken);
  await expect(page.getByRole("alert")).toContainText("recorded checksum");
  assert.equal(
    (await queries.architectureOverview(app.service.architecture))
      .activeRevision,
    current.id,
  );
  assert.equal(
    (
      await architectureDocument(
        app.service.architecture,
        current.id,
        "règles.md",
      )
    ).text,
    original,
  );
  await page.screenshot({
    path: browserEvidence("product-audit/post-sixth/v3-bundle.png"),
    fullPage: true,
  });
  console.log(
    "v3 bundle GUI imports and exports non-ASCII paths/text exactly; mismatched content is refused without changing the current architecture.",
  );
} finally {
  if (store) closeArchitectureStore(store);
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
