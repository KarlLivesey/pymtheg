// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.mjs";
// Run only via pc-tools headless after independent review releases its browser work.
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { startStudio } from "../dist/studio/server.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as studio from "../dist/studio/service.js";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-evidence-revision-"));
let app, browser;
try {
  app = await startStudio({ path: root });
  const signal = new AbortController().signal;
  const first = await studio.importArchitecture(
    app.service,
    "Original design",
    [{ path: "notes.md", text: "First notes" }],
    signal,
  );
  const item = {
    ...newPlanItem("R1"),
    title: "Keep accepted work",
    owner: "storage",
    acceptance: "Read after restart",
  };
  const baseline = await studio.savePlanItem(
    app.service,
    first.id,
    item,
    "Record requirement",
    signal,
  );
  const current = await studio.editArchitectureDocument(
    app.service,
    baseline.id,
    "notes.md",
    "Updated unrelated notes",
    "Current review target",
    signal,
  );
  await studio.saveArchitectureDraft(app.service, 0, {
    kind: "plan",
    target: { document: "architecture/plan.json", originalId: "R1" },
    baseRevision: baseline.id,
    item: { ...item, evidence: "Reviewed the current target" },
  });
  // The draft is recovered after a restart: a stopped Studio's draft is
  // the one a fresh tab restores (a live one's belongs to another tab).
  await app.close();
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await page
    .getByRole("button", { name: "Restore architecture draft", exact: true })
    .click();
  const form = page.getByRole("region", { name: "Planning record" });
  await form.getByText("Record supporting evidence", { exact: true }).click();
  await expect(
    form.getByLabel("Evidence or review notes", { exact: true }),
  ).toHaveValue("Reviewed the current target");
  await form
    .getByRole("button", { name: "Use currently viewed revision", exact: true })
    .click();
  await expect(
    form.getByLabel("Revision the evidence concerns", { exact: true }),
  ).toHaveValue(current.id);
  await expect(
    form
      .getByLabel("Revision the evidence concerns", { exact: true })
      .locator("option:checked"),
  ).toContainText("Current review target");
  await form
    .getByRole("button", { name: "Save planning record", exact: true })
    .click();
  await expect(form).toHaveCount(0);
  const head = (await studio.architectureOverview(app.service)).index;
  assert.equal(
    (await studio.architectureRecord(app.service, head.id, "plan:R1")).data
      .evidenceRevision,
    current.id,
  );
  console.log(
    "Restored draft records evidence against the displayed current revision, with named choices and retained notes.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
