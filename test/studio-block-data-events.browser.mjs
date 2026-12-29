// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { startStudio } from "../dist/studio/server.js";
import { browserEvidence } from "./browser-evidence.ts";
import {
  askBehaviour,
  editAs,
  finding,
  openStep,
  showResults,
  stepsAreRead,
  stepsOf,
} from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-data-events-ui-"));
const source = `// Preserve this design note.
type Request = { amount: Nat, label: String };
flow amount(r: Request) -> Nat { let all = r.amount; return all; }
machine Counter {
  state count: Nat in 0..2 = 0;
  event advance when count < 2 { count = count + 1; }
  invariant bounded = count <= 1;
}
machine Other {
    state set: Bool = true;
    invariant wide = set;
}`;
let app, browser;
try {
  await writeFile(join(root, "main.pym"), source);
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1080 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await expect(page.locator(".cm-content")).toContainText("machine Counter");
  await page.getByLabel("Check as I edit").uncheck();
  await editAs(page, "Steps");
  const blocks = stepsOf(page);
  await blocks
    .locator(".visual-definition")
    .filter({ hasText: "Request" })
    .first()
    .locator("summary")
    .first()
    .click();
  const amount = blocks
    .getByRole("article", { name: "Request", exact: true })
    .getByRole("article", { name: "amount", exact: true });
  await amount.getByLabel("Field type", { exact: true }).fill("String");
  await amount.getByLabel("Field type", { exact: true }).press("Enter");
  await expect(finding(page, "T002")).toBeVisible();
  console.log("Changing a data field exposes the affected caller");
  await blocks.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(amount.getByLabel("Field type", { exact: true })).toHaveValue(
    "Nat",
  );
  await expect(finding(page, "T002")).toHaveCount(0);
  console.log("Undo restores the field type and caller check");
  await openStep(blocks, "advance, when count is less than 2");
  await page.getByLabel("Behaviour entry point").selectOption("Counter");
  // A run may not move or switch off a button that is about to be pressed.
  await page.locator(".run-controls").evaluate((controls) => {
    const places = (globalThis.places = new Set());
    const note = () =>
      places.add(
        [
          ...controls.querySelectorAll(
            "button:not(.stop, [role^=menuitem]), select",
          ),
        ]
          .map((e) => `${e.offsetLeft},${e.offsetTop} ${e.disabled}`)
          .join("; "),
      );
    new MutationObserver(note).observe(controls, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    note();
  });
  await askBehaviour(page, "Simulate");
  await showResults(blocks);
  await page.getByRole("button", { name: "Evidence", exact: true }).click();
  await expect(
    page.getByText("Counterexample found", { exact: true }),
  ).toBeVisible();
  assert.equal(await page.evaluate(() => globalThis.places.size), 1);
  console.log("Original event guard yields a real counterexample");
  const guard = blocks.getByLabel("When this can happen", { exact: true });
  await guard.fill("count < 1");
  // Until it is checked, the line is said as it is written.
  await expect(
    blocks.locator(".step-row").filter({ hasText: "advance" }),
  ).toContainText("when count < 1");
  await guard.press("Enter");
  await stepsAreRead(blocks);
  await askBehaviour(page, "Simulate");
  await expect(
    page
      .locator("article.evidence-card")
      .filter({
        has: page.getByRole("heading", {
          name: "Counter · bounded",
          exact: true,
        }),
      })
      .getByText("No violation in sampled runs", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".cm-content")).toContainText(
    "Preserve this design note.",
  );
  await expect(blocks.getByLabel("Set count", { exact: true })).toHaveValue(
    "count + 1",
  );
  await openStep(blocks, "bounded: count is at most 1");
  await expect(
    blocks.getByLabel("Must always hold", { exact: true }),
  ).toHaveValue("count <= 1");
  // One more thing that can happen, and what it changes: each asks what is
  // still open, and one Undo takes it back.
  const add = (words) =>
    blocks.getByRole("button", { name: words, exact: true });
  const text = await page.locator(".cm-content").innerText();
  // Only Cancel and Escape end an edit that is under way. `held` keeps the
  // answer back while `does` runs.
  const held = async (does) => {
    const answer = Promise.withResolvers();
    await page.route("**/api/step*", async (route) => {
      await answer.promise;
      await route.continue().catch(() => {});
    });
    await does();
    answer.resolve();
    await stepsAreRead(blocks);
    await page.unroute("**/api/step*");
  };
  // Who goes on to another line has asked for it all the same, and stays there.
  await openStep(blocks, "Keep r.amount as all");
  const back = blocks.locator(".step-row").filter({ hasText: "Give back" });
  await held(async () => {
    await blocks.getByLabel("Kept as", { exact: true }).fill("every");
    await page.keyboard.press("Enter");
    await back.click();
    await expect(back).toBeFocused();
  });
  await expect(back).toHaveText(/Give back every/);
  await expect(back).toBeFocused();
  await expect(back).toHaveAttribute("aria-expanded", "true");
  await add("Undo").click();
  await expect(back).toHaveText(/Give back all/);
  assert.equal(await page.locator(".cm-content").innerText(), text);
  const newEvent = add("Add something that can happen").first();
  await held(async () => {
    await newEvent.click();
    await page.keyboard.type("late");
    await page.keyboard.press("Enter");
    await blocks.getByRole("button", { name: "Cancel" }).click();
    await expect(newEvent).toBeFocused();
    // The next one can be asked for at once.
    await newEvent.click();
    await page.keyboard.type("next");
    await expect(blocks.getByLabel("What is it called?")).toHaveValue("next");
    await page.keyboard.press("Escape");
  });
  assert.equal(await page.locator(".cm-content").innerText(), text);
  // Pressed twice, it comes once.
  await held(async () => {
    await newEvent.click();
    await page.keyboard.type("twice");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
  });
  const twice = blocks.locator(".step-row").filter({ hasText: "twice" });
  await expect(twice).toHaveCount(1);
  // Escape closes what asked, and not the line.
  await held(async () => {
    await add("Change something").click();
    await add("count").click();
    await blocks.getByRole("button", { name: "Cancel" }).focus();
    await page.keyboard.press("Escape");
    await expect(add("Change something")).toBeFocused();
  });
  await expect(twice).toContainText("nothing changes");
  await add("Undo").click();
  await expect(twice).toHaveCount(0);
  assert.equal(await page.locator(".cm-content").innerText(), text);
  await add("Add something that can happen").first().click();
  await page.keyboard.type("advance");
  await page.keyboard.press("Enter");
  await expect(blocks.getByRole("alert")).toHaveText(
    "advance is taken here already (line 6).",
  );
  await expect(blocks.getByLabel("What is it called?")).toBeFocused();
  await blocks.getByLabel("What is it called?").fill("reset");
  await page.keyboard.press("Enter");
  await expect(guard).toBeFocused();
  await expect(guard).toHaveAttribute("placeholder", "When can this happen?");
  // The other machine is written as it was.
  await expect(page.locator(".cm-content")).toContainText("    state set");
  await add("Change something").click();
  await expect(
    blocks.getByRole("group", { name: "What changes?" }),
  ).toHaveCount(1);
  await add("count").click();
  await expect(blocks.getByLabel("Set count", { exact: true })).toBeFocused();
  // What is not decided yet is worth a look, and no fault.
  await expect(page.locator(".statusbar")).toContainText("worth a look");
  await expect(page.locator(".statusbar")).not.toContainText("fault");
  for (const left of ["reset", null]) {
    await stepsAreRead(blocks);
    await add("Undo").click();
    const row = blocks.locator(".step-row").filter({ hasText: "reset" });
    await expect(row).toHaveCount(left ? 1 : 0);
    if (left) await expect(row).toContainText("nothing changes");
  }
  await expect(blocks.locator(":focus")).toHaveCount(1);
  assert.equal(await page.locator(".cm-content").innerText(), text);
  // A rule, and a number: what is missing is said where it is.
  await add("Add something that must hold").first().click();
  await page.keyboard.type("even");
  await page.keyboard.press("Enter");
  const holds = blocks.getByLabel("Must always hold", { exact: true });
  await expect(holds).toBeFocused();
  await expect(holds).toHaveAttribute("placeholder", "What must always hold?");
  await stepsAreRead(blocks);
  await add("Add something it keeps").first().click();
  await page.keyboard.type("tries");
  await blocks.getByLabel("What is it?").selectOption("A number");
  await add("Add").click();
  const most = blocks.getByLabel("To", { exact: true });
  await expect(most).toBeFocused();
  await expect(most).toHaveAccessibleDescription("Say how far it goes.");
  await most.fill("3");
  await page.keyboard.press("Enter");
  const begins = blocks.getByLabel("Begins at", { exact: true });
  await expect(begins).toBeFocused();
  await expect(begins).toHaveValue("0");
  for (const name of ["tries", "even"]) {
    await stepsAreRead(blocks);
    await add("Undo").click();
    await expect(
      blocks.locator(".step-row").filter({ hasText: name }),
    ).toHaveCount(0);
  }
  assert.equal(await page.locator(".cm-content").innerText(), text);
  await add("Add something it keeps").first().click();
  await blocks.getByLabel("What is it?").selectOption("A number");
  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  console.log(
    JSON.stringify(
      axe.violations.map((v) => ({
        id: v.id,
        nodes: v.nodes.map((n) => ({
          target: n.target,
          summary: n.failureSummary,
          html: n.html,
        })),
      })),
    ),
  );
  await page.screenshot({
    path: browserEvidence("product-audit/block-data-events-audit.png"),
    fullPage: true,
  });
  assert.deepEqual(
    axe.violations.map((v) => v.id),
    [],
  );
  await page.screenshot({
    path: browserEvidence("product-audit/block-data-events.png"),
    fullPage: true,
  });
  assert.equal(await readFile(join(root, "main.pym"), "utf8"), source);
  console.log(
    "Data-field edit exposes its affected caller and Undo restores it; event guard edit changes a real simulation from a counterexample to bounded sampled success. Source and disk provenance are preserved; axe passes.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
