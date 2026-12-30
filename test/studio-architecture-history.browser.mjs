// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  openArchitectureStore,
  closeArchitectureStore,
  saveStoreCheckpoint,
  exportStoreHistory,
  saveStoreDraft,
} from "../dist/architecture/store.js";
import { startStudio } from "../dist/studio/server.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { interceptFirst } from "./browser-intercept.ts";
import { openImport, openList } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-gui-history-"));
let app, browser, store;
try {
  const source = join(root, "source"),
    target = join(root, "target");
  await (await import("node:fs/promises")).mkdir(source);
  await (await import("node:fs/promises")).mkdir(target);
  store = await openArchitectureStore(source);
  const first = await saveStoreCheckpoint(
    store,
    "First architecture",
    "author",
    [
      {
        path: "règles.md",
        text: "## R03 Keep plans\nRetain prior decisions.",
      },
    ],
  );
  const second = await saveStoreCheckpoint(
    store,
    "Reviewed architecture",
    "author",
    [
      {
        path: "règles.md",
        text: "## R03 Keep plans\nRetain prior decisions.\nReview changes.",
      },
    ],
  );
  await saveStoreDraft(store, 0, {
    kind: "plan",
    baseRevision: first.id,
    item: {
      ...newPlanItem("R4"),
      title: "Unfinished plan",
      owner: "architecture",
    },
  });
  const archive = exportStoreHistory(store);
  assert.equal(archive.schema, "pymtheg.architecture-history/v4");
  closeArchitectureStore(store);
  store = null;
  app = await startStudio({ path: target });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1500, height: 1050 },
  });
  await page.goto(app.url + "&view=editor");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await openImport(page);
  await page.getByLabel("Architecture files", { exact: true }).setInputFiles({
    name: "history.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(archive)),
  });
  const start = page.getByRole("button", {
    name: "Preview import",
    exact: true,
  });
  const incoming = page.getByRole("region", { name: "History import preview" });
  // Hold one request so cancellation never races the server.
  const arrived = Promise.withResolvers();
  const held = Promise.withResolvers();
  await interceptFirst(
    page,
    "**/api/architecture/history-preview",
    async (route) => {
      arrived.resolve();
      await held.promise;
      await route.abort();
    },
  );
  try {
    await start.click();
    await arrived.promise;
    await expect(
      page.getByRole("button", { name: "Checking history archive…" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Cancel preview" }).click();
    await expect(start).toBeEnabled();
    await expect(incoming).toHaveCount(0);
  } finally {
    held.resolve();
  }
  await start.click();
  await expect(incoming).toContainText("2 named revisions · 1 active document");
  await incoming.getByText("Archive checkpoint and document hash").click();
  await expect(incoming).toContainText(second.id);
  assert.equal(
    (await queries.architectureOverview(app.service.architecture)).index,
    null,
  );
  await page
    .getByRole("button", { name: "Import reviewed history", exact: true })
    .click();
  await expect(incoming).toHaveCount(0);
  assert.equal(
    (await queries.architectureOverview(app.service.architecture)).index.id,
    second.id,
  );
  const more = page.getByRole("button", { name: "More", exact: true });
  await more.click();
  await page.getByRole("menuitem", { name: "History space" }).click();
  const space = page.getByRole("dialog", { name: "History space" });
  await expect(space).toContainText(/Retained history uses [1-9]/);
  await space.getByRole("button", { name: "Preview compression" }).click();
  await expect(space).toContainText(
    /Lossless compression could reclaim [1-9][0-9,]* retained bytes/,
  );
  await space.getByLabel("Minimum recent revisions to keep").fill("1");
  await space.getByRole("button", { name: "Preview pruning" }).click();
  await expect(space).toContainText(
    "Keeping 2 revisions because “First architecture” is protected (recovery draft).",
  );
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  const downloaded = page.waitForEvent("download");
  await more.click();
  await page
    .getByRole("menuitem", { name: "Export all history", exact: true })
    .click();
  const preview = page.getByRole("dialog", { name: "Review history export" });
  await expect(preview).toContainText("Named revisions: 2");
  await expect(preview).toContainText("Recovery draft: included");
  await preview.getByText("Document paths (1)", { exact: true }).click();
  await expect(preview.getByText("règles.md", { exact: true })).toBeVisible();
  await preview.getByRole("button", { name: "Download history" }).click();
  const download = await downloaded;
  const file = join(root, "download.json");
  await download.saveAs(file);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), archive);
  await openList(page);
  await expect(
    page.getByRole("button", {
      name: "Go on with it",
      exact: true,
    }),
  ).toBeVisible();
  await page.reload();
  await page
    .getByRole("button", { name: "Go on with it", exact: true })
    .click();
  await expect(
    page
      .getByRole("region", { name: "Planning record" })
      .getByLabel("Short title"),
  ).toHaveValue("Unfinished plan");
  console.log(
    "Architecture history GUI: reviewed import preserves both named revisions and exact export; recovered unfinished plan remains available.",
  );
} finally {
  if (store) closeArchitectureStore(store);
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
