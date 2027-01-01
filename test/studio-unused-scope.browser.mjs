// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStudio } from "../dist/studio/server.js";
import { browserEvidence } from "./browser-evidence.ts";
import {
  finding,
  askBehaviour,
  openFindings,
  openView,
  checkedPart,
} from "./studio-places.ts";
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
  await expect(
    page.getByRole("button", { name: "Try it", exact: true }),
  ).toBeVisible();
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
  const toggle = page.getByRole("button", { name: "Try it", exact: true });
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
  await askBehaviour(page, "Try it at random");
  await openFindings(page);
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
  await openView(page, "What was checked");
  const open = checkedPart(page, "Not known");
  await expect(
    open
      .locator(".checked-rows > li")
      .filter({ hasText: "Unused results scope key need" }),
  ).toContainText("Scenario scope entries");
  // What does not hold leads to its line, and to how it comes to that.
  await expect(checkedPart(page, "What does not hold")).toContainText(
    /main: .+\(line \d+\)/,
  );
  await page
    .getByRole("button", { name: /^How it comes to that: .*Call requirements/ })
    .press("Enter");
  await expect(
    page.getByRole("region", { name: "How it comes to that" }),
  ).toBeFocused();
  await expect(page.locator(".trace-way")).toContainText(/precondition/i);
  await page.screenshot({
    path: browserEvidence("product-audit/unused-scope-trace.png"),
    fullPage: true,
  });
  await openView(page, "What was checked");
  await expect(open).toBeVisible();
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
