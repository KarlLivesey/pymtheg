// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { startStudio } from "../dist/studio/server.js";
import { connectWith, newRecordInForm } from "./browser-new-record.ts";
import { interceptFirst } from "./browser-intercept.ts";
import assert from "node:assert/strict";
import * as queries from "../dist/studio/service-architecture-queries.js";
const root = await mkdtemp(join(tmpdir(), "pym-source-plan-ui-")),
  expect = baseExpect.configure({ timeout: 0 });
let app, browser;
try {
  await initializeWorkspace(root, "Source planning");
  // Two that use the same type: it changes for both.
  const original =
    "type Order = { amount: Nat };\nflow charge(order: Order) -> Bool { return order.amount > 0; }\nflow refund(order: Order) -> Bool { return order.amount > 1; }\n";
  await writeFile(join(root, "pay.pym"), original);
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  console.log("Opened initialized project");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  const form = await newRecordInForm(page, "Charge every order once");
  await form
    .getByLabel("How will we know it is done?")
    .fill("One provider request per order");
  await form
    .getByRole("button", { name: "Save planning record", exact: true })
    .click();
  await expect(form).toHaveCount(0);
  const adding = await connectWith(page, "charge");
  await adding
    .getByRole("group", { name: "Parts of designs" })
    .getByRole("button", { name: "charge", exact: true })
    .click();
  await expect(adding).toHaveCount(0);
  await expect(page.getByText(/^Now R1 needs “charge”/)).toBeVisible();
  // The other of the two, whose answer is lost.
  await interceptFirst(page, "**/api/architecture/plan", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await (await connectWith(page, "refund"))
    .getByRole("group", { name: "Parts of designs" })
    .getByRole("button", { name: "refund", exact: true })
    .click();
  await expect(page.getByText(/^Now R1 needs “refund”/)).toBeVisible();
  console.log("Saved source-linked plan");
  const saved = await queries.architectureOverview(app.service.architecture);
  const entity = saved.index.entities.find((e) => e.kind === "requirement");
  assert.ok(entity);
  assert.ok(
    saved.index.edges.some(
      (e) => e.from === entity.id && e.to === "source:pay.pym#charge",
    ),
  );
  await writeFile(
    join(root, "pay.pym"),
    original
      .replace("amount: Nat", "amount: Int")
      .replace("order.amount > 0", "order.amount > 10"),
  );
  // The form's own step in the history is gone back over first.
  await expect(page).not.toHaveURL(/edit=1/);
  await page.reload();
  console.log("Reloaded after changing referenced type");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: "Attention", exact: true }).click();
  await page
    .locator(".plan-row")
    .filter({ hasText: "Charge every order once" })
    .click();
  const designs = page.getByRole("region", { name: "Its designs" });
  await expect(designs).toContainText(
    "Order in pay.pym, which charge and refund use, is another now.",
  );
  console.log("Found source drift in Attention");
  // Taken off and put back, it is as it was: what changed since is told still,
  // also where the design is gone by then.
  const needsCharge = page.getByRole("button", {
      name: "Take off: needs charge",
    }),
    undo = page.getByRole("button", { name: /^Undo/ }),
    stored = async () => {
      const { index } = await queries.architectureOverview(
        app.service.architecture,
      );
      return (
        await queries.architectureRecord(
          app.service.architecture,
          index.id,
          entity.id,
        )
      ).data;
    },
    linked = await stored();
  for (const isGone of [false, true]) {
    await needsCharge.click();
    await expect(needsCharge).toHaveCount(0);
    if (isGone) await rename(join(root, "pay.pym"), join(root, "pay.away"));
    await undo.click();
    // The line above the connections names it a little longer: only its own is
    // there again once that is saved.
    await expect(needsCharge).toHaveCount(1);
    assert.deepEqual(await stored(), linked);
    if (isGone) {
      await rename(join(root, "pay.away"), join(root, "pay.pym"));
      // Back from another program, as whoever moved it is.
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    }
    await expect(designs).toContainText("Order in pay.pym");
  }
  // The planning overview's categories are on the records view.
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.getByRole("button", { name: /^Filters/ }).click();
  await page.getByLabel("Record type").selectOption("requirement");
  await page.keyboard.press("Escape");
  await page
    .locator(".plan-row")
    .filter({ hasText: "Charge every order once" })
    .click();
  // What changed is looked at there, also in the design itself, and said to fit.
  const order = designs.locator('[data-changed="source:pay.pym#Order"]');
  await order.getByRole("button", { name: "Look at the change" }).click();
  await expect(order.locator(".diff-removed")).toContainText("amount: Nat");
  await expect(order.locator(".diff-added")).toContainText("amount: Int");
  await page.screenshot({
    path: browserEvidence("product-audit/source-linked-plan.png"),
    fullPage: true,
  });
  await order.getByRole("button", { name: "Open pay.pym" }).click();
  await expect(page.locator(".cm-editor")).toBeVisible();
  await page.goBack();
  const fits = designs.getByRole("button", { name: "It still fits" });
  // What did not arrive is not told as kept: nothing of it is stored to tell
  // it by but what is expected of the designs.
  await interceptFirst(page, "**/api/architecture/plan", (route) =>
    route.abort(),
  );
  await fits.click();
  await expect(designs.getByRole("alert")).toContainText("Not kept:");
  assert.deepEqual(await stored(), linked);
  // What arrived is told as kept, though its answer was lost.
  await interceptFirst(page, "**/api/architecture/plan", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await fits.click();
  await expect(page.getByText(/^Said that R1 still fits/)).toBeVisible();
  await expect(designs).toHaveCount(0);
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(designs).toContainText("Order in pay.pym");
  await fits.click();
  await expect(designs).toHaveCount(0);
  const reviewed = await queries.architectureOverview(app.service.architecture);
  assert.ok(
    !(
      await queries.architectureWork(
        app.service.architecture,
        app.service.sources,
        reviewed.index.id,
      )
    ).some((w) => w.kind === "changed-target"),
  );
  // Of all records, not of those of the filter from before.
  await page.getByRole("button", { name: /^Filters/ }).click();
  await page.getByLabel("Record type").selectOption("");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Attention", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Nothing needs attention" }),
  ).toBeVisible();
  await expect(page.locator(".architecture-workspace")).not.toContainText(
    "has changed since this plan reviewed it",
  );
  console.log(
    "A new plan links checked source, detects a dependent type edit after reload, retains its earlier source, saves explicit review and opens the source editor.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
