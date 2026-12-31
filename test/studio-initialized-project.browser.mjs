// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { interceptFirst } from "./browser-intercept.ts";
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { previewProjectDocumentation } from "../dist/project/documents.js";
import { architectureOverview } from "../dist/studio/service-architecture-queries.js";
import { startStudio } from "../dist/studio/server.js";
const root = await mkdtemp(join(tmpdir(), "pym-init-ui-")),
  expect = baseExpect.configure({ timeout: 0 });
let app, browser;
try {
  const initialized = await initializeWorkspace(root, "My next app");
  await mkdir(join(root, "src"));
  app = await startStudio({ path: join(root, "src") });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(0);
  // Before the project is read the page says that alone, and offers nothing.
  const read = Promise.withResolvers();
  await interceptFirst(page, "**/api/project", async (route) => {
    await read.promise;
    await route.continue();
  });
  await page.goto(app.url + "&view=editor");
  await expect(page.getByRole("main")).toHaveText("Reading the designs…");
  await expect(page.locator(".tools button, .sidebar *")).toHaveCount(0);
  await expect(page.locator(".project-title")).toHaveText("");
  read.resolve();
  await expect(page.locator(".project-title")).toHaveText("My next app");
  await expect(page.locator(".project-title")).toBeVisible();
  await expect(page.locator(".workspace-name")).toContainText("0 design files");
  await expect(
    page.getByRole("button", { name: "Set up", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(
    page.getByRole("button", { name: /^(New record|Write the first record)$/ }),
  ).toBeVisible();
  await page.screenshot({
    path: browserEvidence("product-audit/init-empty-workspace.png"),
    fullPage: true,
  });
  await app.close();
  app = null;
  await mkdir(join(root, "docs"));
  await writeFile(
    join(root, "docs", "architecture.md"),
    "# Storage plan\nAcknowledge writes after durable storage.",
  );
  await previewProjectDocumentation(
    root,
    initialized.workspace,
    true,
    new AbortController().signal,
  );
  app = await startStudio({ path: join(root, "src") });
  await page.goto(app.url + "&view=editor");
  await expect(page.locator(".project-title")).toHaveText("My next app");
  await expect(page.locator(".project-title")).toBeVisible();
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await page.getByRole("button", { name: /docs\/architecture.md/ }).click();
  await expect(page.locator("body")).toContainText(
    "Acknowledge writes after durable storage.",
  );
  await page.screenshot({
    path: browserEvidence("product-audit/init-imported-documents.png"),
    fullPage: true,
  });
  // Nothing is added to an earlier version of the plan: where that has no
  // record the way leads to the current one.
  const { index } = await architectureOverview(app.service.architecture);
  const offer = page.locator(".empty-state button").filter({ visible: true });
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await offer.press("Enter");
  await page.keyboard.type("Store writes");
  await page.keyboard.press("Enter");
  await expect(page.locator(".plan-row")).toContainText("Store writes");
  await page.goto(`${app.url}&view=plan&rev=${index.id}`);
  await expect(offer).toHaveText("Show the current version");
  await offer.press("Enter");
  await expect(page.locator(".plan-row")).toContainText("Store writes");
  console.log(
    "Initialized project identity appears from a subfolder; an empty workspace offers planning, and explicitly imported documentation remains readable after restart.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
