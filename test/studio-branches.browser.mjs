// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  closeArchitectureStore,
  exportStoreHistory,
  importStoreHistory,
  openArchitectureStore,
  readStoreIndex,
  saveStoreCheckpoint,
  withdrawStoreBranchReview,
} from "../dist/architecture/store.js";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as imports from "../dist/architecture/imports.js";
import { openHistory } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-branches-ui-"));
let a, b, peer, app, browser;
try {
  for (const path of ["local", "remote", "peer"]) await mkdir(join(root, path));
  a = await openArchitectureStore(join(root, "local"));
  b = await openArchitectureStore(join(root, "remote"));
  await saveStoreCheckpoint(a, "Base design", "test", [
    { path: "decision.md", text: "## Storage\nChoose a journal." },
  ]);
  await importStoreHistory(b, exportStoreHistory(a));
  const current = await saveStoreCheckpoint(a, "Local WAL decision", "test", [
    { path: "decision.md", text: "## Storage\nChoose WAL." },
  ]);
  const other = await saveStoreCheckpoint(
    b,
    "Remote journal decision",
    "test",
    [{ path: "decision.md", text: "## Storage\nChoose journal." }],
  );
  await importStoreHistory(a, exportStoreHistory(b));
  assert.equal(readStoreIndex(a).id, current.id);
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
  const notice = page.getByRole("region", { name: "Branches needing review" });
  await expect(notice).toContainText("1 separate saved branch needs review");
  await page.getByRole("button", { name: "Attention", exact: true }).click();
  await expect(notice).toBeVisible();
  await notice
    .getByRole("button", {
      name: "Review Remote journal decision",
      exact: true,
    })
    .click();
  await expect(page.getByLabel("Stored revision")).toHaveValue(other.id);
  await expect(page.locator(".architecture-revision-context")).toContainText(
    "Separate saved branch",
  );
  // The plan did not come from it: nobody knows what going there would change.
  await page.getByRole("button", { name: /^Take the plan back/ }).click();
  const question = page.getByRole("dialog", { name: /^Take the plan back to/ });
  await expect(question).toContainText(
    "Which records will be different is not known.",
  );
  await question.getByRole("button", { name: "Leave it as it is" }).click();
  // Nor of a version that it did come from, where the import came since.
  const shown = page.getByLabel("Stored revision"),
    base = await shown
      .locator("option", { hasText: "Base design" })
      .getAttribute("value");
  await shown.selectOption(base);
  await expect(shown).toHaveValue(base);
  await page.getByRole("button", { name: /^Take the plan back/ }).click();
  await expect(question).toContainText(
    "Which records will be different is not known.",
  );
  await question.getByRole("button", { name: "Leave it as it is" }).click();
  await shown.selectOption(other.id);
  await page.getByLabel("Branch reviewer").fill("Karl");
  await page
    .getByLabel("Branch review notes")
    .fill("Retain the local WAL requirement");
  const reviewedResponse = page.waitForResponse((r) =>
    r.url().endsWith("/api/architecture/review-branch"),
  );
  await page
    .getByRole("button", {
      name: "I reviewed this branch; keep the current design",
      exact: true,
    })
    .click();
  const response = await reviewedResponse;
  assert.equal(response.status(), 200, await response.text());
  await expect(notice).toHaveCount(0);
  await expect(page.locator(".architecture-revision-context")).toContainText(
    "reviewed; current design retained",
  );
  await app.close();
  app = await startStudio({ path: join(root, "local") });
  await page.goto(app.url + "&view=editor");
  await expect(notice).toHaveCount(0);
  assert.equal(
    (await queries.architectureOverview(app.service.architecture))
      .activeRevision,
    current.id,
  );
  const archive = await studio.exportArchitectureHistory(app.service);
  assert.deepEqual(
    archive.revisions.find((r) => r.id === other.id).reviewedAgainst,
    [current.id],
  );
  peer = await openArchitectureStore(join(root, "peer"));
  await importStoreHistory(peer, archive);
  await withdrawStoreBranchReview(
    peer,
    archive.revisions.find((r) => r.id === other.id).reviewRecords[0].id,
    current.id,
    { reviewer: "Second reviewer", reason: "Independent availability concern" },
  );
  await openHistory(page);
  await page.getByLabel("Stored revision").selectOption(other.id);
  await page
    .locator("summary")
    .filter({ hasText: "Review history for this branch" })
    .click();
  const audit = page.getByRole("region", { name: "Review this branch" });
  await expect(audit).toContainText("Karl");
  await expect(audit).toContainText("Compared with Local WAL decision");
  await expect(audit).toContainText("Retain the local WAL requirement");
  await page
    .getByLabel("Branch review notes")
    .fill("Reassess provider assumptions");
  await audit
    .getByRole("button", { name: "Withdraw this review", exact: true })
    .click();
  await expect(notice).toBeVisible();
  await expect(audit).toContainText("Withdrawn review");
  await expect(audit).toContainText("Reassess provider assumptions");
  assert.equal(
    (await queries.architectureOverview(app.service.architecture))
      .activeRevision,
    current.id,
  );
  await imports.importArchitectureHistory(
    app.service.architecture,
    exportStoreHistory(peer),
    new AbortController().signal,
  );
  await page.reload();
  await openHistory(page);
  await page.getByLabel("Stored revision").selectOption(other.id);
  await page
    .locator("summary")
    .filter({ hasText: "Review history for this branch" })
    .click();
  await page
    .locator("summary")
    .filter({ hasText: "All withdrawal explanations (2)" })
    .click();
  await expect(
    page.getByRole("region", { name: "Review this branch" }),
  ).toContainText("Independent availability concern");
  await expect(
    page.getByRole("region", { name: "Review this branch" }),
  ).toContainText("Reassess provider assumptions");
  await page.screenshot({
    path: browserEvidence("product-audit/post-eighth/branch-reviewed.png"),
    fullPage: true,
  });
  console.log(
    "Branch acknowledgement survives restart and export, keeps the local head, and clears only the reviewed tip.",
  );
} finally {
  if (peer) closeArchitectureStore(peer);
  if (a) closeArchitectureStore(a);
  if (b) closeArchitectureStore(b);
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
