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
import { newPlanItem } from "../dist/architecture/planning.js";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as imports from "../dist/architecture/imports.js";
import { switchedRoute, tryAgain } from "./browser-intercept.ts";
import { openVersion } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-branches-ui-"));
let a, b, peer, app, browser;
try {
  for (const path of ["local", "remote", "peer"]) await mkdir(join(root, path));
  a = await openArchitectureStore(join(root, "local"));
  b = await openArchitectureStore(join(root, "remote"));
  const base = await saveStoreCheckpoint(a, "Base design", "test", [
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
    [
      { path: "decision.md", text: "## Storage\nChoose journal." },
      // What Pymtheg keeps itself is no document that somebody wrote.
      {
        path: "architecture/plan.json",
        text: JSON.stringify({
          schema: "pymtheg.plan/v1",
          items: Array.from({ length: 7 }, (_, i) => ({
            ...newPlanItem(`N${i}`),
            title: `Note ${i}`,
          })),
        }),
      },
      {
        path: "catalogue.json",
        text: JSON.stringify({ functions: [], types: { Account: {} } }),
      },
      ...Array.from({ length: 7 }, (_, i) => ({
        path: `notes/${i}.md`,
        text: `## Note ${i}\nKept.`,
      })),
    ],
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
  const unread = await switchedRoute(
    page,
    "**/api/plan-changes/compared?**",
    (route) => route.fulfill({ status: 500, json: { error: "Not now" } }),
  );
  await page.goto(app.url + "&view=editor");
  const notice = page.getByRole("region", {
    name: "Other lines of this plan that wait for a look",
  });
  await expect(notice).toContainText(
    "Another line of this plan waits for a look:",
  );
  await page.getByRole("button", { name: "Attention", exact: true }).click();
  // Its page is there, wherever it is opened, and stays while one looks at its
  // documents.
  const place = (name) => page.getByRole("link", { name, exact: true });
  await place("Documents").click();
  await expect(notice).toBeVisible();
  await notice
    .getByRole("button", {
      name: "“Remote journal decision”",
      exact: true,
    })
    .click();
  const band = page.locator(".past-band");
  await expect(band).toContainText(
    "“Remote journal decision” is another line of this plan.",
  );
  // What is different in it is said where one reviews it.
  const differs = page.getByRole("region", {
    name: "Another line of this plan",
  });
  await expect(differs).toBeVisible();
  await place("Documents").click();
  await expect(differs).toHaveCount(0);
  await expect(band).toContainText("is another line of this plan.");
  await place("Plan").click();
  // How much it is first; of many the first few, the others on a press.
  await expect(differs).toContainText(
    "Eight records are only there and nine documents differ.",
  );
  await expect(differs.getByRole("link", { name: /^Note/ })).toHaveCount(5);
  await differs.getByText("and three more", { exact: true }).click();
  // Not all are planned: a type leads to itself.
  await expect(differs.getByRole("link", { name: "Account" })).toHaveAttribute(
    "href",
    `#view=plan&record=type:Account&rev=${other.id}`,
  );
  await expect(differs.getByRole("link", { name: /^Note/ })).toHaveCount(7);
  await expect(differs).toContainText("and six more documents");
  await differs.getByText("decision.md").click();
  await expect(differs).toContainText("− Choose WAL.");
  await expect(differs).toContainText("+ Choose journal.");
  await expect(differs).toContainText("decision.md different");
  // The list below is of what needs attention there, and says so.
  await expect(
    page.getByRole("heading", { name: /^What was found there [0-9]/ }),
  ).toBeVisible();
  // The way down to the two answers; neither is chosen before one does.
  await differs
    .getByRole("button", { name: "Decide what to do with it" })
    .click();
  await expect(
    page.getByRole("region", { name: "What to do with it" }),
  ).toBeFocused();
  const keep = page.getByRole("radio", { name: /^Keep the plan of today/ }),
    takeIt = page.getByRole("radio", { name: /^Take that plan/ });
  await expect(keep).not.toBeChecked();
  await expect(takeIt).not.toBeChecked();
  await takeIt.check();
  await page.getByRole("button", { name: "Take that plan…" }).click();
  const question = page.getByRole("dialog", { name: /^Take (the|that) plan/ });
  await expect(question).toContainText(
    "Eight records come, and nine documents become as they are there.",
  );
  await question.getByRole("button", { name: "Leave it as it is" }).click();
  // Of a version that it did come from all is known: the import lies beside it.
  await openVersion(page, base.id);
  await expect(band).toContainText("not as it is today");
  await page.getByRole("button", { name: /^Take the plan back/ }).click();
  await expect(question).toContainText("No record will be different.");
  await question.getByRole("button", { name: "Leave it as it is" }).click();
  await openVersion(page, other.id);
  await keep.check();
  await page.getByLabel("Who looked at it (optional)").fill("Sam");
  const why = page.getByLabel("Why, for those who come later (optional)");
  await why.fill("Retain the local WAL requirement");
  const reviewedResponse = page.waitForResponse((r) =>
    r.url().endsWith("/api/architecture/review-branch"),
  );
  await page
    .getByRole("button", {
      name: "Keep the plan of today",
      exact: true,
    })
    .click();
  const response = await reviewedResponse;
  assert.equal(response.status(), 200, await response.text());
  await expect(notice).toHaveCount(0);
  await expect(keep).toHaveCount(0);
  // One goes on where it is said by now how it stands.
  await expect(page.getByText(/^Sam looked at it/)).toBeFocused();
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
  // One that was looked at is still offered.
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByText("One other line of this plan was looked at").click();
  await page
    .getByRole("button", { name: "“Remote journal decision”", exact: true })
    .click();
  const audit = page.getByRole("region", { name: "What to do with it" });
  await expect(audit).toContainText(
    /Sam looked at it .*: “Retain the local WAL requirement”/,
  );
  await audit.getByRole("button", { name: "Withdraw that…" }).click();
  await why.fill("Reassess provider assumptions");
  await audit.getByRole("button", { name: "Withdraw it", exact: true }).click();
  // It waits for a look again, and what was said is kept.
  await expect(keep).not.toBeChecked();
  await expect(audit).toBeFocused();
  const lookedBefore = audit.getByText("Who looked at it before");
  await lookedBefore.click();
  await expect(audit).toContainText(
    "Somebody withdrew that: “Reassess provider assumptions”",
  );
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
  await openVersion(page, other.id);
  await lookedBefore.click();
  await page
    .locator("summary")
    .filter({ hasText: "All withdrawal explanations (2)" })
    .click();
  await expect(audit).toContainText("Independent availability concern");
  await expect(audit).toContainText("Reassess provider assumptions");
  await page.screenshot({
    path: browserEvidence("product-audit/post-eighth/branch-reviewed.png"),
    fullPage: true,
  });
  // Something is saved elsewhere while one reads the review: taking the plan to
  // the branch is refused, as nobody was shown that it would go.
  await expect(differs).toContainText("Eight records are only there");
  const goThere = page.getByRole("button", { name: "Take that plan…" }),
    take = question.getByRole("button", { name: "Take that plan" });
  await takeIt.check();
  await goThere.click();
  await imports.importArchitecture(
    app.service.architecture,
    "Saved elsewhere",
    [{ path: "elsewhere.md", text: "## Elsewhere\nAn hour of work." }],
    new AbortController().signal,
  );
  await take.click();
  await expect(question.getByRole("alert")).toContainText("changed since");
  await question.getByRole("button", { name: "Leave it as it is" }).click();
  // The review says it by now, and what one has read can be confirmed.
  await expect(differs).toContainText("elsewhere.md");
  await keep.check();
  // Where it cannot be read again, what one read and wrote stays, and nothing
  // is decided until it is.
  await why.fill("Half a rea");
  unread.on();
  await imports.importArchitecture(
    app.service.architecture,
    "Saved elsewhere once more",
    [{ path: "later.md", text: "## Later\nAnother hour." }],
    new AbortController().signal,
  );
  await expect(differs.getByRole("alert")).toContainText(
    "could not be read again",
  );
  await expect(differs).toContainText("elsewhere.md");
  const keepIt = page.getByRole("button", {
    name: "Keep the plan of today",
    exact: true,
  });
  await expect(keepIt).toHaveAttribute("aria-disabled", "true");
  await tryAgain(page, [unread], () =>
    differs.getByRole("button", { name: "Try again" }).click(),
  );
  await expect(differs).toContainText("later.md");
  await expect(differs.getByRole("alert")).toHaveCount(0);
  await expect(why).toHaveValue("Half a rea");
  // The words are of the page, not of the form that shows them.
  await takeIt.check();
  await expect(why).toHaveCount(0);
  await keep.check();
  await expect(why).toHaveValue("Half a rea");
  await page
    .getByRole("button", { name: "Keep the plan of today", exact: true })
    .click();
  await expect(keep).toHaveCount(0);
  await expect(differs).toContainText("elsewhere.md");
  // Who takes it has looked at it: it does not wait, and says what was done.
  await audit.getByRole("button", { name: "Withdraw that…" }).click();
  await audit.getByRole("button", { name: "Withdraw it", exact: true }).click();
  await takeIt.check();
  await goThere.click();
  await take.click();
  await expect(band).toHaveCount(0);
  await expect(page.locator("#plan-history-title")).toBeFocused();
  await place("Documents").click();
  await place("Plan").click();
  await expect(
    page.getByText("One other line of this plan was looked at"),
  ).toBeVisible();
  await expect(notice).toHaveCount(0);
  await openVersion(page, other.id);
  await expect(audit).toContainText(/^Somebody took that plan/);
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
