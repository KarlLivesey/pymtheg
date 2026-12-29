// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { addAndGoOn, draftInForm } from "./browser-new-record.ts";
import { expect } from "@playwright/test";
import * as edits from "../dist/architecture/edits.js";
import * as imports from "../dist/architecture/imports.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import assert from "node:assert/strict";
import AxeBuilder from "@axe-core/playwright";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as studio from "../dist/studio/service.js";
const root = await mkdtemp(join(tmpdir(), "pym-create-only-ui-"));
const otherPlan = (id, title = "Another title") =>
  JSON.stringify({
    schema: "pymtheg.plan/v1",
    items: [{ ...newPlanItem(id), title }],
  });
let app, browser;
try {
  app = await startStudio({ path: root });
  await studio.savePlanItem(
    app.service,
    "",
    {
      ...newPlanItem("REQ-1"),
      title: "Original title",
      detail: "Important reasoning",
      owner: "design",
    },
    "Initial",
    new AbortController().signal,
  );
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
    viewport: { width: 1500, height: 1050 },
  });
  const page = await context.newPage();
  await page.goto(app.url + "&view=editor");
  // The page of a record, where all of it is written, and the form a draft
  // comes back to.
  const check = async () => {
    const audit = await new AxeBuilder({ page }).analyze();
    const violations = audit.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.map((n) => n.html),
    }));
    console.log(JSON.stringify(violations, null, 2));
    assert.deepEqual(violations, []);
  };
  await addAndGoOn(page, "Keep one customer record");
  await check();
  const form = await draftInForm(page, app.service, "R1", {
    title: "Keep one of each",
  });
  await check();
  await form.getByRole("button", { name: "Save planning record" }).click();
  await expect(form).toHaveCount(0);
  // An ID with two definitions is the one other way into it: neither can be
  // named by its ID, so neither is changed where it stands.
  await imports.importArchitecture(
    app.service.architecture,
    "Another plan",
    [
      {
        path: "other/plan.json",
        text: otherPlan("REQ-1"),
      },
    ],
    new AbortController().signal,
  );
  // The form's own step in the history is gone back over first.
  const isBack = () => expect(page).not.toHaveURL(/edit=1/);
  await isBack();
  await page.reload();
  const detail = page.locator(".architecture-detail"),
    edit = detail.getByRole("button", { name: "Edit planning record" }),
    save = form.getByRole("button", { name: "Save planning record" }),
    title = form.getByLabel("Short title"),
    restore = page.getByRole("button", { name: "Restore architecture draft" });
  await page.locator(".plan-row").filter({ hasText: "Another title" }).click();
  await expect(detail).toContainText("is there more than once");
  await expect(edit).toBeVisible();
  // Opened and left as saved is no edit, nor is what is changed back.
  await edit.click();
  await expect(title).toHaveValue("Another title");
  await expect(save).toBeDisabled();
  await title.fill("Another one");
  await expect(save).toBeEnabled();
  await title.fill("Another title");
  await expect(save).toBeDisabled();
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await isBack();
  await page.reload();
  await expect(edit).toBeVisible();
  await expect(restore).toHaveCount(0);
  // By the ID alone neither opens: that is said, with the way to both.
  const goToReq1 = () =>
      page.evaluate(() => {
        location.hash = "#view=plan&record=plan:REQ-1";
      }),
    unclear = page
      .getByRole("alert")
      .filter({ hasText: "It cannot be opened by its ID alone." });
  await goToReq1();
  await unclear.getByRole("button", { name: "Show them", exact: true }).click();
  await expect(page.locator(".plan-row")).toHaveCount(2);
  await expect(detail).toHaveCount(0);
  // That is asked again at each change, also beside another record that is open:
  // once it is the ID of one alone, that one opens.
  const other = page.locator(".plan-row").filter({ hasText: "Another title" });
  await other.click();
  await goToReq1();
  await expect(unclear).toBeVisible();
  for (const [id, title] of [
    ["REQ-1", "A third title"],
    ["REQ-2", "Another title"],
  ]) {
    const { index } = await queries.architectureOverview(
      app.service.architecture,
    );
    await edits.editArchitectureDocument(
      app.service.architecture,
      index.id,
      "other/plan.json",
      otherPlan(id, title),
      title,
      new AbortController().signal,
    );
    if (id === "REQ-1")
      await expect(
        page.locator(".plan-row").filter({ hasText: title }),
      ).toBeVisible();
  }
  await expect(
    detail.getByRole("heading", { level: 2, name: "Original title" }),
  ).toBeVisible();
  await expect(unclear).toHaveCount(0);
  await page.screenshot({
    path: browserEvidence(
      "product-audit/post-eighth/planning-accessibility.png",
    ),
    fullPage: true,
  });
  console.log(
    "Architecture planning form passes the automated accessibility scan.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
