// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { architectureHead } from "../dist/architecture/access.js";
import { withDesignLock } from "../dist/architecture/design-lock.js";
import { until } from "./until.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-gui-rebase-"));
let app, browser;
try {
  app = await startStudio({ path: root });
  const signal = new AbortController().signal,
    item = {
      ...newPlanItem("R1"),
      kind: "decision",
      status: "accepted",
      title: "Original decision",
      owner: "architecture",
    };
  const initial = await studio.savePlanItem(
    app.service,
    "",
    item,
    "Original",
    signal,
  );
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1500, height: 1050 },
  });
  await page.goto(app.url + "&view=editor");
  await expect(
    page.getByRole("heading", { level: 1, name: "Plan", exact: true }),
  ).toBeVisible();
  await page
    .locator(".plan-row")
    .filter({ hasText: "Original decision" })
    .click();
  await page
    .getByRole("button", { name: "Edit planning record", exact: true })
    .click();
  const form = page.getByRole("region", { name: "Planning record" });
  await form.getByLabel("Short title").fill("My recovered decision");
  await studio.savePlanItem(
    app.service,
    initial.id,
    { ...item, title: "Concurrent stored decision" },
    "Other editor",
    signal,
    { document: "architecture/plan.json", originalId: "R1" },
  );
  await form
    .getByRole("button", { name: "Save planning record", exact: true })
    .click();
  await expect(form.getByRole("alert")).toContainText("record changed");
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(
    page.getByRole("button", {
      name: "Restore architecture draft",
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Restore architecture draft", exact: true })
    .click();
  await expect(form.getByLabel("Short title")).toHaveValue(
    "My recovered decision",
  );
  await form
    .getByRole("button", { name: "Save planning record", exact: true })
    .click();
  await form
    .getByRole("button", { name: "Review current version", exact: true })
    .click();
  await expect(
    form.getByRole("region", { name: "Review conflicting edit" }),
  ).toContainText("Concurrent stored decision");
  const originalPanel = form
    .getByRole("region", { name: "Review conflicting edit" })
    .locator(".architecture-conflict-columns > section")
    .first();
  await expect(originalPanel).toContainText("Original decision");
  await expect(originalPanel).not.toContainText("My recovered decision");
  await page.screenshot({
    path: browserEvidence("product-audit/conflict-review.png"),
    fullPage: true,
  });
  await form
    .getByRole("button", { name: "Continue with my draft", exact: true })
    .click();
  await form
    .getByRole("button", { name: "Save planning record", exact: true })
    .click();
  await expect(form).toHaveCount(0);
  const index = (await queries.architectureOverview(app.service.architecture))
    .index;
  assert.equal(
    index.entities.find((e) => e.id === "plan:R1").name,
    "My recovered decision",
  );
  assert.equal(
    (
      await queries.architectureRecord(
        app.service.architecture,
        initial.id,
        "plan:R1",
      )
    ).data.title,
    "Original decision",
  );
  await page.screenshot({
    path: browserEvidence("product-audit/recovered-record-current.png"),
    fullPage: true,
  });
  // The original agreement survives the competing edit and the recovered
  // draft. Compare its wording before settling the saved draft.
  const changed = page.getByText(/The decision wording changed/);
  await expect(changed).toBeVisible();
  await page
    .getByRole("button", { name: "Edit planning record", exact: true })
    .click();
  await expect(form.getByLabel("Status", { exact: true })).toHaveValue(
    "proposed",
  );
  await form
    .getByText("Compare decision wording", { exact: true })
    .press("Enter");
  const difference = form.getByRole("region", {
    name: "Decision wording changes",
  });
  await expect(difference.locator(".diff-removed")).toHaveText(
    "Original decision",
  );
  await expect(difference.locator(".diff-added")).toHaveText(
    "My recovered decision",
  );
  await difference
    .getByRole("button", { name: "Set status to accepted" })
    .press("Enter");
  const save = form.getByRole("button", {
    name: "Save planning record",
    exact: true,
  });
  await expect(save).toBeFocused();
  assert.equal(await architectureHead(app.service.architecture), index.id);
  await save.press("Enter");
  await expect(form).toHaveCount(0);
  await expect(page.locator(".architecture-detail .record-state")).toHaveText(
    "accepted",
  );
  await expect(changed).toHaveCount(0);
  // Two tabs save while another write holds the design lock: both wait
  // their turn. Another record lands on top; the same record is a conflict.
  await studio.savePlanItem(
    app.service,
    await architectureHead(app.service.architecture),
    { ...newPlanItem("R2"), title: "Second decision", owner: "architecture" },
    "Add R2",
    signal,
  );
  const second = await browser.newPage({
    viewport: { width: 1500, height: 1050 },
  });
  const tabs = [page, second];
  // Each tab opens while the other holds an unsaved, stored draft: it is
  // told of that draft but not blocked by it (drafts are kept per tab).
  const editIn = async (tab, row, title, otherDraft) => {
    // A fresh load: Studio keeps its view in the URL fragment, so going to
    // the same address alone would keep the page as it was.
    await tab.goto(app.url + "&view=editor");
    await tab.reload();
    await expect(
      tab.getByRole("heading", { level: 1, name: "Plan", exact: true }),
    ).toBeVisible();
    if (otherDraft)
      await expect(
        tab.getByRole("region", { name: "Draft in another tab" }),
      ).toContainText(`“${otherDraft}” is kept for another tab`);
    await tab.locator(".plan-row").filter({ hasText: row }).click();
    await tab
      .getByRole("button", { name: "Edit planning record", exact: true })
      .click();
    const editor = tab.getByRole("region", { name: "Planning record" });
    // The edit is stored as this tab's draft before the next tab opens.
    const stored = tab.waitForResponse(
      (r) =>
        r.url().endsWith("/api/architecture/draft") &&
        r.request().method() === "POST" &&
        r.request().postDataJSON()?.draft?.item?.title === title,
    );
    await editor.getByLabel("Short title").fill(title);
    assert.ok((await stored).ok());
    return editor;
  };
  const saveBoth = async (forms) => {
    let release, locked;
    const isLocked = new Promise((resolve) => (locked = resolve)),
      holding = withDesignLock(
        root,
        () => (locked(), new Promise((resolve) => (release = resolve))),
      );
    await isLocked;
    for (const [n, editor] of forms.entries()) {
      await editor
        .getByRole("button", { name: "Save planning record", exact: true })
        .click();
      // Queued in this order, or answered at once (refused).
      await until(
        async () =>
          app.service.architecture.architectureJobs.size === n + 1 ||
          (await editor.getByRole("alert").count()) > 0,
      );
    }
    release();
    await holding;
  };
  const titleOf = async (id) =>
    (
      await queries.architectureRecord(
        app.service.architecture,
        await architectureHead(app.service.architecture),
        "plan:" + id,
      )
    ).data.title;
  const both = [
    await editIn(page, "My recovered decision", "Tab A decision"),
    await editIn(second, "Second decision", "Tab B decision", "Tab A decision"),
  ];
  await saveBoth(both);
  // Each form closes once saved, or shows why it was not.
  for (const editor of both) {
    const alert = editor.getByRole("alert");
    await until(
      async () => (await editor.count()) === 0 || (await alert.count()) > 0,
    );
    assert.equal(
      await editor.count(),
      0,
      (await alert.count()) ? await alert.textContent() : "",
    );
  }
  assert.equal(await titleOf("R1"), "Tab A decision");
  assert.equal(await titleOf("R2"), "Tab B decision");
  const same = [
    await editIn(page, "Tab A decision", "Tab A again"),
    await editIn(second, "Tab A decision", "Tab B again", "Tab A again"),
  ];
  await saveBoth(same);
  await expect(same[0]).toHaveCount(0);
  await expect(same[1].getByRole("alert")).toContainText("record changed");
  assert.equal(await titleOf("R1"), "Tab A again");
  await Promise.all(tabs.map((tab) => tab.close()));
  console.log(
    "Architecture conflict GUI: competing edit is shown, Cancel retains the draft, explicit comparison rebases it, save preserves historical versions; two tabs' saves queue, the same record's second is a conflict.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
