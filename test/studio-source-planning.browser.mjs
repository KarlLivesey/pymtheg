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
import assert from "node:assert/strict";
import * as queries from "../dist/studio/service-architecture-queries.js";
const root = await mkdtemp(join(tmpdir(), "pym-source-plan-ui-")),
  expect = baseExpect.configure({ timeout: 0 });
let app, browser;
try {
  await initializeWorkspace(root, "Source planning");
  const original =
    "type Order = { amount: Nat };\nflow charge(order: Order) -> Bool { return order.amount > 0; }\n";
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
  const link = form.getByRole("region", {
    name: "Source link source:pay.pym#charge",
    exact: true,
  });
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
  const work = page.getByRole("region", { name: "What needs attention" });
  await expect(work).toContainText("pay.pym#Order changed");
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
    await expect(page.getByRole("button", { name: /charge$/ })).not.toHaveCount(
      0,
    );
    assert.deepEqual(await stored(), linked);
    if (isGone) await rename(join(root, "pay.away"), join(root, "pay.pym"));
    else await expect(work).toContainText("pay.pym#Order changed");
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
  await page
    .getByRole("button", { name: "Edit planning record", exact: true })
    .click();
  await expect(link).toContainText(
    "This component or a current dependency changed since this plan was saved:",
  );
  await link
    .getByRole("button", { name: "Inspect source:pay.pym#Order", exact: true })
    .click();
  const typeLink = link.getByRole("region", {
    name: "Source link source:pay.pym#Order",
    exact: true,
  });
  await expect(typeLink).toContainText("amount: Int");
  await typeLink
    .getByText("Source when this plan was last reviewed", { exact: true })
    .click();
  await expect(typeLink).toContainText("amount: Nat");
  await link
    .getByText("Source when this plan was last reviewed", { exact: true })
    .last()
    .click();
  await expect(link.locator("details pre").last()).toContainText("flow charge");
  await page.screenshot({
    path: browserEvidence("product-audit/source-linked-plan.png"),
    fullPage: true,
  });
  await form
    .getByRole("button", {
      name: "I reviewed these source components and dependencies",
      exact: true,
    })
    .click();
  await form
    .getByRole("button", { name: "Save planning record", exact: true })
    .click();
  await expect(form).toHaveCount(0);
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
  await page.getByRole("button", { name: "Attention", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Nothing needs attention" }),
  ).toBeVisible();
  await expect(page.locator(".architecture-workspace")).not.toContainText(
    "has changed since this plan reviewed it",
  );
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.getByRole("button", { name: /^Filters/ }).click();
  await page.getByLabel("Record type").selectOption("requirement");
  await page.keyboard.press("Escape");
  await page
    .locator(".plan-row")
    .filter({ hasText: "Charge every order once" })
    .click();
  await page
    .getByRole("button", { name: "Edit planning record", exact: true })
    .click();
  await link
    .getByRole("button", { name: "Open pay.pym in source editor", exact: true })
    .last()
    .click();
  await expect(page.locator(".cm-editor")).toBeVisible();
  console.log(
    "A new plan links checked source, detects a dependent type edit after reload, retains its earlier source, saves explicit review and opens the source editor.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
