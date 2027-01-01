// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
// Copy to test/ before running through pc-tools headless. No sleeps or timing assertions.
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { askBehaviour, openView, openFindings } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-trial-edit-race-"));
const responseReady = Promise.withResolvers();
const release = Promise.withResolvers();
const responseSettled = Promise.withResolvers();
let app,
  browser,
  context,
  intercepted = false;
try {
  await writeFile(
    join(root, "other.pym"),
    "flow eligible(age: Nat) -> Nat ensures result >= 18 { if age < 18 { return age; } return 18; }",
  );
  await writeFile(
    join(root, "main.pym"),
    'import "other.pym";\nflow eligible(age: Nat, allowed: Set<Nat>, limits: Map<String, Nat>) -> Bool bound limits <= 1 { match limits.get("minimum") { Some(n) => { return age >= n && allowed.has(age); } None => { return false; } } }',
  );
  app = await startStudio({ path: join(root, "main.pym") });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.route("**/api/try-inputs", async (route) => {
    if (intercepted) {
      await route.continue();
      return;
    }
    intercepted = true;
    try {
      const response = await route.fetch();
      const body = await response.json();
      assert.equal(
        body.output,
        false,
        "The held response must be the old age=17 result",
      );
      responseReady.resolve();
      await release.promise;
      await route.fulfill({ response });
    } catch (error) {
      // Aborting the old browser request may reject its eventual delivery.
      if (!/cancel|abort|closed/i.test(String(error))) {
        responseReady.reject(error);
        throw error;
      }
    } finally {
      responseSettled.resolve();
    }
  });
  await page.goto(app.url + "&view=editor");
  await expect(
    page.getByRole("button", { name: "Try it", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Try it", exact: true }).click();
  const panel = page.getByRole("region", { name: "Try inputs", exact: true });
  const input = panel.getByLabel("Try input age", { exact: true });
  const run = panel.getByRole("button", {
    name: "Run these inputs",
    exact: true,
  });
  await panel.getByRole("button", { name: "Add set element" }).press("Enter");
  await panel.getByLabel("Try input allowed / element 1").fill("18");
  const addEntry = panel.getByRole("button", { name: "Add map entry" });
  await addEntry.press("Enter");
  await expect(addEntry).toBeFocused();
  await expect(addEntry).toBeDisabled();
  await expect(addEntry).toHaveAccessibleDescription(/1 entry · at most 1/);
  await panel.getByLabel("Try input limits / entry 1 / key").fill("minimum");
  await panel.getByLabel("Try input limits / entry 1 / value").fill("18");
  await input.fill("17");
  await run.click();
  await responseReady.promise;
  await input.fill("18");
  await expect(input).toHaveValue("18");
  assert.equal(
    await run.isEnabled(),
    true,
    "Editing inputs must retire the old request immediately",
  );
  await expect(
    panel.getByRole("button", { name: "Cancel example", exact: true }),
  ).toHaveCount(0);
  release.resolve();
  await responseSettled.promise;
  await expect(panel.locator(".trial-result")).toHaveCount(0);
  await run.click();
  await expect(panel.locator(".trial-result")).toContainText("true");
  await panel
    .getByRole("button", { name: "Create scenario from trial" })
    .click();
  await expect(page.getByLabel("age example 1", { exact: true })).toHaveValue(
    "18",
  );
  await expect(page.getByLabel("allowed example 1 / element 1")).toHaveValue(
    "18",
  );
  await expect(page.getByLabel("limits example 1 / entry 1 / key")).toHaveValue(
    "minimum",
  );
  await expect(
    page.getByRole("dialog").getByRole("button", { name: "Add map entry" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Apply scenario" }).click();
  await openFindings(page);
  await openView(page, "What was checked");
  const replay = page
    .locator(".evidence-card details")
    .filter({ hasText: "Replayed inputs" });
  await replay.locator("summary").press("Enter");
  await expect(replay).toContainText("other.pym#eligible");
  const recorded = replay.locator("pre").first();
  const original = await recorded.innerText();
  await replay.getByRole("button", { name: "Edit a copy" }).click();
  const age = replay.getByLabel("Try input age", { exact: true });
  await expect(age).toHaveValue(JSON.parse(original).age);
  await age.fill("18");
  await replay.getByRole("button", { name: "Run these inputs" }).click();
  await expect(replay.locator(".trial-result pre")).toHaveText('"18"');
  // The selected eligible flow belongs to a different file.
  const draft = replay.getByRole("button", {
    name: "Create scenario from trial",
  });
  await expect(draft).toHaveCount(0);
  const openFlow = replay.getByRole("button", {
    name: /other\.pym:.*Open replayed flow/,
  });
  await expect(openFlow).toBeVisible();
  await replay.getByRole("button", { name: "Discard copy" }).click();
  await expect(recorded).toHaveText(original);
  // What was tried in its own panel stays there behind this one.
  await expect(
    page.locator('.try-inputs[aria-label="Try inputs"] .trial-result'),
  ).toContainText("true");
  await replay.getByRole("button", { name: "Run this example" }).click();
  await replay
    .getByRole("button", { name: /other\.pym:.*Open failure location/ })
    .click();
  await expect(page.locator(".source-finding")).toHaveText("result >= 18");
  await expect(openFlow).toHaveCount(0);
  // The applied map and set belong to the entry in the previous file.
  await askBehaviour(page, "Scenario…");
  await page.getByRole("button", { name: "Advanced scope JSON" }).click();
  await expect(page.getByLabel("Finite scope JSON")).toHaveValue("{}");
  await page.keyboard.press("Escape");
  await draft.press("Enter");
  await expect(
    page.getByRole("dialog").getByLabel("age example 1", { exact: true }),
  ).toHaveValue(JSON.parse(original).age);
  await page.getByRole("button", { name: "Apply scenario" }).click();
  await openView(page, "History");
  await page
    .locator(".history-card")
    .filter({ hasText: "main.pym" })
    .press("Enter");
  await askBehaviour(page, "Scenario…");
  await page.getByRole("button", { name: "Advanced scope JSON" }).click();
  await expect(page.getByLabel("Finite scope JSON")).toHaveValue("{}");
  console.log(
    "Editing inputs retires the held old result; the new input runs independently and returns true.",
  );
} finally {
  release.resolve();
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
