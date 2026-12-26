// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { browserEvidence } from "./browser-evidence.ts";
import * as studio from "../dist/studio/service.js";
import * as edits from "../dist/architecture/edits.js";
import * as imports from "../dist/architecture/imports.js";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-fork-ui-"));
let app, browser;
try {
  app = await startStudio({ path: root });
  const signal = new AbortController().signal,
    source = {
      id: "requirements",
      label: "Payment requirements",
      kind: "upload",
    },
    docs = (text) => [{ path: "payments.md", text }];
  let saved = await imports.importArchitecture(
    app.service.architecture,
    "Initial",
    docs("# Payments\n\nRetry twice."),
    signal,
    { source, mode: "add" },
  );
  saved = await studio.savePlanItem(
    app.service,
    saved.id,
    {
      ...newPlanItem("R1"),
      title: "No duplicate charge",
      links: [{ kind: "depends-on", target: "heading:payments.md#payments" }],
    },
    "Link",
    signal,
  );
  await edits.editArchitectureDocument(
    app.service.architecture,
    saved.id,
    "payments.md",
    "# Payments\n\nNever retry.",
    "Local",
    signal,
  );
  const input = {
    source,
    mode: "refresh",
    documents: docs("# Payments\n\nRetry three times."),
  };
  const pending = await imports.previewArchitectureImport(
      app.service.imports,
      "Both",
      input,
      signal,
    ),
    c = pending.conflicts[0];
  const ready = await imports.previewArchitectureImport(
    app.service.imports,
    "Both",
    {
      ...input,
      resolutions: [
        {
          path: c.path,
          localHash: c.localHash,
          incomingHash: c.incomingHash,
          choice: "keep-both",
        },
      ],
    },
    signal,
  );
  await imports.commitPreparedArchitectureImport(
    app.service.imports,
    ready.token,
    signal,
  );
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
      viewport: { width: 1440, height: 1080 },
    }),
    page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await page.getByRole("button", { name: "Attention", exact: true }).click();
  const row = page
    .locator(".plan-row")
    .filter({ hasText: "No duplicate charge" });
  await row.click();
  const work = page.getByRole("region", { name: "What needs attention" });
  await expect(work).toContainText(
    "separately tracked copy from Payment requirements",
  );
  await expect(work).toContainText("local copy payments.md");
  await work
    .getByRole("button", { name: "Open tracked copy", exact: true })
    .click();
  await expect(
    page.getByText("Retry three times.", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: browserEvidence("product-audit/fork-attention.png"),
    fullPage: true,
  });
  console.log(
    "A kept local policy reports its upstream divergence and opens the independently retained upstream text.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
