// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStudio } from "../dist/studio/server.js";
import { browserEvidence } from "./browser-evidence.ts";
import { finding, askBehaviour } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-unused-scope-ui-"));
let app, browser, context;
const source =
  "op mk() -> Int ensures result > 5; op need(v: Int) -> Int requires v > 0; flow main() -> Int { call mk() as c; let k = c - 10; call need(k) as d; return d; }";
try {
  await writeFile(join(root, "main.pym"), source);
  await mkdir(join(root, ".pymtheg"), { recursive: true });
  await writeFile(
    join(root, ".pymtheg/settings.json"),
    JSON.stringify({
      version: 1,
      scenarios: {
        Retired: { file: "main.pym", entry: "retired" },
        "With an unused result": {
          file: "main.pym",
          entry: "main",
          seed: "42",
          maxSteps: 20,
          maxSamples: 100,
          timeoutMs: 45000,
          scope: { results: { mk: ["6"], need: ["1"] } },
        },
      },
    }),
  );
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  context = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await expect(page.getByLabel("Behaviour entry point")).toHaveValue("main");
  await askBehaviour(page, "Scenario…");
  const saved = page.getByLabel("Project scenario", { exact: true });
  await saved.selectOption("Retired");
  await expect(page.getByRole("dialog")).toContainText(
    "retired is unavailable",
  );
  await expect(
    page.getByRole("button", { name: "Apply scenario" }),
  ).toBeDisabled();
  await saved.selectOption("With an unused result");
  await page
    .getByRole("button", { name: "Apply scenario", exact: true })
    .click();
  const toggle = page.getByRole("button", { name: "Try inputs", exact: true });
  await toggle.click();
  const trial = page.getByRole("region", { name: "Try inputs", exact: true });
  await trial.getByText("Choose operation outcomes").click();
  await trial.getByLabel("Set outcome for mk").check();
  await trial.getByLabel("Outcome for mk", { exact: true }).fill("12");
  await trial.getByLabel("Set outcome for need").check();
  await trial.getByLabel("Outcome for need", { exact: true }).fill("3");
  const run = trial.getByRole("button", { name: "Run these inputs" });
  await run.click();
  await expect(trial.locator(".trial-result pre")).toHaveText('"3"');
  await expect(trial.locator(".trial-result")).not.toContainText("did not use");
  const create = trial.getByRole("button", {
    name: "Create scenario from trial",
  });
  await create.press("Enter");
  const draft = page.getByRole("dialog");
  await expect(draft.getByLabel("mk example 1", { exact: true })).toHaveValue(
    "12",
  );
  await expect(draft.getByLabel("need example 1", { exact: true })).toHaveValue(
    "3",
  );
  await expect(draft.getByLabel("Maximum steps")).toHaveValue("20");
  await draft.getByRole("button", { name: "Close" }).click();
  await expect(create).toBeFocused();
  await trial.getByLabel("Use scenario outcomes").check();
  await expect(trial.locator(".trial-result")).toHaveCount(0);
  await run.click();
  await expect(trial.locator(".trial-result")).toContainText(
    "Condition violated",
  );
  await expect(trial.locator(".trial-result")).toContainText(
    "This trial did not use the supplied outcome for need.",
  );
  await expect(trial.locator(".trial-locations code")).toHaveText([
    /call need\(k\)/,
    "v > 0",
  ]);
  await trial.getByRole("button", { name: /Open failed call/ }).press("Enter");
  await expect(page.locator(".source-finding")).toContainText("call need(k)");
  await trial
    .getByRole("button", { name: /Open required condition/ })
    .press("Enter");
  await expect(page.locator(".source-finding")).toHaveText("v > 0");
  await create.press("Enter");
  await draft.getByLabel("need example 1", { exact: true }).fill("2");
  await draft.getByRole("button", { name: "Apply scenario" }).press("Enter");
  await expect(create).toHaveCount(0);
  await expect(trial).toBeFocused();
  await toggle.click();
  await askBehaviour(page, "Simulate");
  await expect(finding(page, "B014")).toBeVisible();
  await expect(finding(page, "B010")).toBeVisible();
  const edit = page.getByRole("button", { name: "Edit run scenario" });
  await finding(page, "B014").click();
  await edit.press("Enter");
  await expect(draft.getByLabel("need example 1", { exact: true })).toHaveValue(
    "2",
  );
  await draft.getByRole("button", { name: "Close" }).click();
  await expect(edit).toBeFocused();
  const evidence = page.getByRole("button", { name: "Evidence", exact: true });
  await evidence.click();
  await expect(
    page
      .locator(".evidence-card")
      .filter({ hasText: "Scenario scope entries" }),
  ).toContainText("Unused results scope key need");
  const search = page.getByLabel("Search evidence");
  const status = page.getByLabel("Evidence status");
  await search.fill("main");
  await status.selectOption("problems");
  await page
    .getByRole("button", { name: /Open trace for .*Call requirements/ })
    .press("Enter");
  await expect(
    page.getByRole("region", { name: "Trace analysis" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Show where it fails" }).click();
  await expect(page.locator(".trace-summary")).toContainText(/precondition/i);
  await expect(
    page.getByRole("row", { name: /violation Added/i }),
  ).toContainText(/precondition/i);
  await page.screenshot({
    path: browserEvidence("product-audit/unused-scope-trace.png"),
    fullPage: true,
  });
  await evidence.press("Enter");
  await expect(search).toHaveValue("main");
  await expect(status).toHaveValue("problems");
  assert.equal(await readFile(join(root, "main.pym"), "utf8"), source);
  console.log(
    "An unused result scope stays visible separately while its real precondition counterexample and final trace remain available.",
  );
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
