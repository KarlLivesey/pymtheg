// SPDX-License-Identifier: MIT
import { openMap } from "./studio-places.ts";
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import { browserEvidence } from "./browser-evidence.ts";
import * as sourceCatalogues from "../dist/studio/service-source-catalogue.js";
const root = await mkdtemp(join(tmpdir(), "pym-selection-cache-ui-")),
  expect = baseExpect.configure({ timeout: 0 });
let app, browser;
try {
  const file = join(root, "source.pym");
  const source =
    "flow charge() -> Bool { return true; }\nflow unrelated() -> Nat { return 0; }";
  await writeFile(file, source);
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
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await openMap(page);
  await page.getByRole("button", { name: "Add module" }).click();
  const form = page.getByRole("region", { name: "Planning record" });
  await form.getByLabel("Short title").fill("Keep my selected component");
  await form.getByRole("button", { name: "Link charge", exact: true }).click();
  const chosen = form
    .getByRole("region", {
      name: "Source link source:source.pym#charge",
      exact: true,
    })
    .locator("pre")
    .first();
  await expect(chosen).toContainText("flow charge");
  for (let i = 1; i <= 4; i++) {
    await writeFile(file, source.replace("return 0", "return " + i));
    await sourceCatalogues.page(
      app.service.sources,
      {},
      new AbortController().signal,
    );
  }
  await form.getByRole("button", { name: "Save module", exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Keep my selected component" }),
  ).toBeVisible();
  await page.screenshot({
    path: browserEvidence("product-audit/source-selection-survives-cache.png"),
    fullPage: true,
  });
  // Of one that changed since it was chosen the draft stays, and it is saved
  // once what was chosen is read again.
  await openMap(page);
  await page.getByRole("button", { name: "Add module" }).click();
  await form.getByLabel("Short title").fill("Keep the newer one");
  await form.getByRole("button", { name: "Link charge", exact: true }).click();
  await expect(chosen).toContainText("flow charge");
  await writeFile(file, source.replace("return true", "return false"));
  const save = form.getByRole("button", { name: "Save module", exact: true });
  await save.click();
  await expect(form.getByRole("alert")).toContainText(
    "selected component or a dependency changed",
  );
  await expect(
    form.getByRole("region", { name: "Review conflicting edit" }),
  ).toHaveCount(0);
  await form
    .getByRole("button", { name: "Refresh checked components", exact: true })
    .click();
  await expect(chosen).toContainText("return false");
  await save.click();
  await expect(form).toHaveCount(0);
  console.log(
    "A source selection survives four unrelated captures and saves without a review acknowledgement or false source-change conflict.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
