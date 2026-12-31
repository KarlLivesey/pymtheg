// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import { waitForRecovery } from "./recovery-ack.ts";
import { browserEvidence } from "./browser-evidence.ts";
import {
  askBehaviour,
  beginWith,
  callFile,
  editAs,
  finding,
  openDesignList,
  openStep,
  showResults,
  showSide,
  stepsAreRead,
  stepsOf,
} from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-range-ui-"));
const original = `machine Counter {
  state count: Nat in 0..2 = 0;
  event inc when count < 4 { count = count + 1; }
  invariant safe = count <= 4;
}\n`;
const engine = process.env.PYM_TEST_ENGINE ?? "chromium";
let app, browser;
try {
  await writeFile(join(root, "main.pym"), original);
  await writeFile(
    join(root, "other.pym"),
    "op use(n: Nat) -> Unit requires n > 0 effects(remote.Net);\nflow caller(n: Nat) -> Unit effects(remote.Net) {\n  call use(n);\n  return unit;\n}\n",
  );
  app = await startStudio({ path: root });
  browser = await browserType(engine).launch({
    headless: true,
    executablePath: browserExecutable(engine),
  });
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 1100 } })
  ).newPage();
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await expect(page.locator(".statusbar")).toContainText("completed");
  await editAs(page, "Steps");
  const blocks = stepsOf(page);
  await openStep(blocks, "count: 0 to 2");
  const form = page.getByRole("form", {
    name: "Range for Counter.count",
    exact: true,
  });
  const min = form.getByLabel("Minimum for Counter.count", { exact: true });
  const max = form.getByLabel("Maximum for Counter.count", { exact: true });
  await page.getByLabel("Behaviour entry point").selectOption("Counter");
  await askBehaviour(page, "Simulate");
  await expect(finding(page, "B011")).toBeVisible();
  console.log("initial range counterexample visible");
  await min.fill("-");
  await waitForRecovery(app, (r) => r.context.rangeDrafts?.[0]?.min, "-");
  await expect(page.locator(".cm-content")).toContainText("0..2");
  await editAs(page, "Text");
  await editAs(page, "Steps");
  await expect(min).toHaveValue("-");
  await page
    .getByRole("navigation", { name: "Design files" })
    .getByRole("button", { name: /other.pym/ })
    .click();
  await expect(
    page.getByRole("region", { name: "Unfinished range edits" }),
  ).toContainText("Counter.count");
  await page
    .getByRole("button", { name: "Open range for Counter.count", exact: true })
    .click();
  await expect(min).toHaveValue("-");
  console.log("draft retained across files before restart");
  await app.close();
  app = await startStudio({ path: root });
  await page.goto(app.url + "&view=editor");
  // Recovered drafts automatically open the relevant definition, without positional IDs.
  console.log("restarted");
  await expect(min).toBeVisible();
  await expect(min).toHaveValue("-");
  await expect(page.locator(".statusbar")).toContainText("Draft saved locally");
  console.log("recovery complete");
  await min.fill("5");
  await max.fill("4");
  await expect(form).toContainText("minimum must not exceed maximum");
  await expect(
    form.getByRole("button", { name: "Apply range", exact: true }),
  ).toBeDisabled();
  await min.fill("-1");
  await expect(form).toContainText("Nat values cannot be negative");
  await min.fill("0");
  console.log("valid range entered");
  await max.press("Enter");
  await expect(page.locator(".cm-content")).toContainText("0..4");
  assert.equal(
    await page.evaluate(
      () => !!document.activeElement?.closest(".block-editor"),
    ),
    true,
    "Range Apply must keep keyboard focus in Steps while its check is pending",
  );
  await stepsAreRead(blocks);
  await expect
    .poll(
      () =>
        page.evaluate(() => document.activeElement?.getAttribute("aria-label")),
      { timeout: 0 },
    )
    .toBe("Minimum for Counter.count");
  await page.getByLabel("Behaviour entry point").selectOption("Counter");
  // How the machine stands is said below its name, and a rule that can be
  // broken leads to its steps.
  const stands = blocks.locator(".machine-stands");
  await openStep(blocks, "safe");
  const rule = blocks.getByLabel("Must always hold", { exact: true });
  await rule.fill("count <= 3");
  await rule.press("Enter");
  await stepsAreRead(blocks);
  // Until they are tried the line of the check above it says so.
  await expect(blocks.getByText("has not been tried")).toBeVisible();
  await expect(stands).toHaveCount(0);
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(stands).toHaveText(
    "One rule can be broken. Tried in all 5 states it can be in.",
  );
  await blocks
    .getByRole("button", { name: "Go through it step by step" })
    .click();
  await expect(page.locator(".way-table, .way-lines").first()).toContainText(
    "inc",
  );
  await blocks.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(stands).toHaveText(
    "Its rule held. Tried in all 5 states it can be in.",
  );
  await expect(
    blocks.locator(".step-row").filter({ hasText: "safe" }),
  ).toContainText("Held in every state");
  await openStep(blocks, "count: 0 to 4");
  await askBehaviour(page, "Simulate");
  await showResults(blocks);
  await page.getByRole("button", { name: "Evidence", exact: true }).click();
  await expect(
    page
      .locator("article.evidence-card")
      .filter({
        has: page.getByRole("heading", {
          name: "Counter · state-domains",
          exact: true,
        }),
      })
      .getByText("No violation in sampled runs", { exact: true }),
  ).toBeVisible();
  console.log("applied range passes the same bounded simulation");
  await waitForRecovery(app, (r) => r.context.rangeDrafts?.length, 0);
  assert.equal(await readFile(join(root, "main.pym"), "utf8"), original);
  await blocks.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.locator(".cm-content")).toContainText("0..2");
  await expect(max).toHaveValue("2");
  console.log("undo complete");
  await max.fill("8");
  await waitForRecovery(app, (r) => r.context.rangeDrafts?.[0]?.max, "8");
  await writeFile(join(root, "main.pym"), original.replace("0..2", "0..6"));
  await page
    .getByRole("button", { name: "Open range for Counter.count", exact: true })
    .click();
  console.log("reopened external edit");
  await expect(form).toContainText("This state changed since you started");
  await expect(max).toHaveValue("8");
  await form
    .getByRole("button", { name: "Restart with current range", exact: true })
    .click();
  await expect(max).toHaveValue("6");
  await max.fill("7");
  await page.setViewportSize({ width: 390, height: 844 });
  // Its notice leads to the field, from the results too.
  await showSide(page, "Results");
  await page
    .getByRole("button", { name: "Open range for Counter.count", exact: true })
    .press("Enter");
  await expect(min).toBeFocused();
  await expect(min).toBeInViewport();
  await form
    .getByRole("button", { name: "Apply range", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(
    form.getByRole("button", { name: "Apply range", exact: true }),
  ).toBeInViewport();
  const axe = await new AxeBuilder({ page })
    .include(".state-range-editor")
    .analyze();
  assert.deepEqual(axe.violations, []);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await page.screenshot({
    path: browserEvidence("product-audit/state-range-narrow.png"),
    fullPage: true,
  });
  await min.fill("1");
  await expect(form).toContainText(
    "current starting value 0 is outside these bounds",
  );
  const applyRange = form.getByRole("button", {
    name: "Apply range",
    exact: true,
  });
  await applyRange.focus();
  await page.keyboard.press("Space");
  await expect(page.locator(".cm-content")).toContainText("1..7");
  assert.equal(
    await page.evaluate(
      () => !!document.activeElement?.closest(".block-editor"),
    ),
    true,
  );
  await stepsAreRead(blocks);
  await expect(min).toBeFocused();
  await showSide(page, "Results");
  await page.getByRole("button", { name: "Findings", exact: true }).click();
  await expect(finding(page, "B012")).toBeVisible();
  await showSide(page, "Steps");
  const initial = blocks.getByLabel("Begins at", { exact: true });
  await initial.fill("1");
  await initial.press("Enter");
  await expect(finding(page, "B012")).toHaveCount(0);
  await openDesignList(page);
  await page
    .getByRole("navigation", { name: "Design files" })
    .getByRole("button", { name: /other.pym/ })
    .click();
  await showSide(page, "Results");
  await page.getByRole("button", { name: "Evidence", exact: true }).click();
  await expect(
    page
      .locator(".obligations")
      .filter({ hasText: "Establish use precondition" }),
  ).toContainText("other.pym:3:3");
  // A new design made from the list is what one sees then.
  await openDesignList(page);
  await page.getByRole("button", { name: "New design file" }).click();
  await beginWith(page, "What goes in");
  await page
    .getByRole("button", { name: "Next: return value", exact: true })
    .click();
  await callFile(page, "fresh.pym");
  await page
    .getByRole("button", { name: "Create and check", exact: true })
    .click();
  await expect(page.locator(".current-file-name")).toContainText("fresh.pym");
  await expect(
    page.getByRole("button", { name: "Check design" }),
  ).toBeVisible();
  console.log(
    "Located initial-domain error, corrected starting value, Space-activated range focus and pending-call line/column verified.",
  );
  console.log(
    `${engine}: incomplete range survives Text/Steps and restart; invalid ranges keep source; Enter applies both bounds, one Undo restores; stale state requires explicit reset; narrow form has no axe violation.`,
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
