// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, writeFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { browserEvidence } from "./browser-evidence.ts";
import assert from "node:assert/strict";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { planFilter } from "./studio-places.ts";
const root = await mkdtemp(join(tmpdir(), "pym-source-repair-ui-")),
  expect = baseExpect.configure({ timeout: 0 });
let app, browser;
try {
  await writeFile(
    join(root, "old.pym"),
    "flow charge() -> Bool { return true; }",
  );
  app = await startStudio({ path: root });
  const saved = await studio.savePlanItem(
    app.service,
    "",
    {
      ...newPlanItem("R1"),
      title: "Charge once",
      links: [{ kind: "depends-on", target: "source:old.pym#charge" }],
    },
    "Original link",
    new AbortController().signal,
  );
  await rename(join(root, "old.pym"), join(root, "new.pym"));
  await writeFile(
    join(root, "new.pym"),
    "flow capture() -> Bool { return true; }",
  );
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
      viewport: { width: 1440, height: 1100 },
    }),
    page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await planFilter(page).click();
  await page.getByLabel("Record type").selectOption("requirement");
  await page.keyboard.press("Escape");
  await page.locator(".plan-row").filter({ hasText: "Charge once" }).click();
  const designs = page.getByRole("region", { name: "Its designs" });
  await expect(designs).toContainText("charge is not in old.pym any more.");
  // Nobody can say that it fits what is not there; all else can be changed.
  await expect(
    designs.getByRole("button", { name: "It still fits" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Change status" }).click();
  await page
    .getByRole("menuitemradio", { name: "superseded", exact: true })
    .click();
  await expect(page.getByText(/^Changed the status of R1/)).toBeVisible();
  const kept = await queries.architectureOverview(app.service.architecture);
  const historical = (
    await queries.architectureRecord(
      app.service.architecture,
      kept.index.id,
      "plan:R1",
    )
  ).data;
  assert.equal(historical.status, "superseded");
  assert.equal(historical.links[0].target, "source:old.pym#charge");
  await designs.getByRole("button", { name: "Look at capture" }).click();
  await expect(designs).toContainText("flow capture()");
  await expect(designs).toContainText("flow charge()");
  assert.equal(
    (
      await queries.architectureRecord(
        app.service.architecture,
        saved.id,
        "plan:R1",
      )
    ).data.links[0].target,
    "source:old.pym#charge",
  );
  await page.screenshot({
    path: browserEvidence("product-audit/source-repair-comparison.png"),
    fullPage: true,
  });
  await designs
    .getByRole("button", { name: "Yes, it is capture now", exact: true })
    .click();
  await expect(designs).toHaveCount(0);
  await expect(
    page.getByText("Now R1 is connected with capture"),
  ).toBeVisible();
  const next = await queries.architectureOverview(app.service.architecture);
  assert.equal(
    (
      await queries.architectureRecord(
        app.service.architecture,
        next.index.id,
        "plan:R1",
      )
    ).data.links[0].target,
    "source:new.pym#capture",
  );
  console.log(
    "Renamed and moved source is suggested, both versions are reviewable, and the saved plan changes only after explicit replacement and save.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
