// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import {
  openArchitectureStore,
  closeArchitectureStore,
  saveStoreCheckpoint,
} from "../dist/architecture/store.js";
import { prepareHeadingIdentities } from "../dist/architecture/heading-identities.js";
import { proposeContractChange } from "../dist/architecture/planning.js";
import { startStudio } from "../dist/studio/server.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
const root = await mkdtemp(join(tmpdir(), "pym-link-repair-")),
  expect = baseExpect.configure({ timeout: 0 });
let store, app, browser;
try {
  store = await openArchitectureStore(root);
  const original = {
    path: "ops.md",
    text: "# Ops\n## Backups\nnightly full backup kept 30 days\n",
  };
  const first = prepareHeadingIdentities([], [original]),
    base = await saveStoreCheckpoint(store, "Original", "test", first),
    target = base.entities.find(
      (e) => e.kind === "heading" && e.name === "Backups",
    );
  const plan = {
    ...proposeContractChange("D1", target, base.id),
    title: "Keep backups",
    acceptance: "A backup is retained",
    status: "accepted",
  };
  const planned = prepareHeadingIdentities(first, [
    original,
    {
      path: "plan.json",
      text: JSON.stringify({ schema: "pymtheg.plan/v1", items: [plan] }),
    },
  ]);
  await saveStoreCheckpoint(store, "Planned", "test", planned);
  const next = prepareHeadingIdentities(planned, [
    {
      path: "ops.md",
      text: "# Ops\n## Backups\nno backups; rely on replicas\n",
    },
    {
      path: "legacy/ops.md",
      text: original.text.replace("# Ops", "# Ops (archived)"),
    },
    planned.find((d) => d.path === "plan.json"),
  ]);
  const index = await saveStoreCheckpoint(
      store,
      "Moved with edit",
      "test",
      next,
    ),
    replacement = index.entities.find(
      (e) =>
        e.kind === "heading" &&
        e.document === "legacy/ops.md" &&
        e.name === "Backups",
    );
  assert.ok(index.edges.some((e) => e.from === "plan:D1" && e.unresolved));
  closeArchitectureStore(store);
  store = null;
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1100 },
  });
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await page.getByRole("button", { name: "Attention", exact: true }).click();
  await page.locator(".plan-row").filter({ hasText: "Keep backups" }).click();
  const onPage = page.locator(".architecture-detail"),
    needs = onPage.getByText("not found, or there twice");
  await expect(needs).toBeVisible();
  // What it was is there to compare with what can take its place.
  await onPage.getByRole("button", { name: "Look at what it was" }).click();
  await expect(
    onPage.getByRole("region", { name: "Previously reviewed target" }),
  ).toContainText("nightly full backup");
  await page.screenshot({
    path: browserEvidence("product-audit/post-eighth/link-repair.png"),
    fullPage: true,
  });
  await onPage.getByRole("button", { name: /^Take off: / }).click();
  await expect(needs).toHaveCount(0);
  await onPage.getByRole("button", { name: "Add to this record" }).click();
  await onPage.getByRole("menuitem", { name: "What it needs" }).click();
  await onPage
    .getByLabel("How it is connected")
    .selectOption(plan.links[0].kind);
  await onPage
    .getByRole("textbox", { name: "What it is connected with" })
    .fill(replacement.id);
  await onPage
    .getByRole("group", { name: "Search results" })
    .getByRole("button", { name: /Backups/ })
    .click();
  await expect(page.getByText(/^Now D1 .*“Backups”/)).toBeVisible();
  const head = (await queries.architectureOverview(app.service.architecture))
      .index,
    saved = await queries.architectureRecord(
      app.service.architecture,
      head.id,
      "plan:D1",
    );
  assert.equal(saved.data.links[0].target, replacement.id);
  console.log(
    "Moved-and-edited heading stays unresolved until explicit repair; old and chosen content remain comparable and the repaired plan persists.",
  );
} finally {
  if (store) closeArchitectureStore(store);
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
