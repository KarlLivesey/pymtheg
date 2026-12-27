// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
// Run the entire controller through pc-tools headless.
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { startStudio } from "../dist/studio/server.js";
import { askQuestion } from "../dist/architecture/questions-change.js";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { finding, openMap } from "./studio-places.ts";
import { editText } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-first-journey-")),
  tree = `${root}-tree`;
let app, browser;
try {
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    }),
    page = await context.newPage();
  await page.goto(app.url + "&view=editor");
  // The line that tells of a draft is there before any design, once.
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(
      page.getByRole("button", { name: "Start with a recipe" }),
    ).toBeVisible();
    await expect(page.locator(".statusbar")).toHaveCount(1);
  }
  await expect(
    page.getByRole("button", { name: "New design" }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Set up this project" }),
  ).toBeVisible();
  await mkdir(browserEvidence("product-audit"), { recursive: true });
  await page.screenshot({
    path: browserEvidence("product-audit/empty-project-after.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Start with a recipe" }).click();
  await page
    .getByRole("button", { name: /Describe inputs and outputs/ })
    .click();
  await page.getByLabel("Component name").fill("quote");
  await page.getByLabel("Input 1 name").fill("customer");
  await page.getByLabel("Input 1 type").selectOption("String");
  await page.getByRole("button", { name: "Add an input" }).click();
  await page.getByLabel("Input 2 name").fill("quantity");
  await page.getByLabel("Input 2 type").selectOption("Nat");
  await page
    .getByRole("button", { name: "Next: return value", exact: true })
    .click();
  await page.getByLabel("Output type").selectOption("Bool");
  await page.getByLabel("Design file name").fill("design/core/component.pym");
  await page.screenshot({
    path: browserEvidence("product-audit/input-builder.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Create and check", exact: true })
    .click();
  await editText(page, "What goes in and comes back");
  await expect(page.locator(".interface-hint")).toContainText("customer");
  await expect(page.locator(".interface-hint")).toContainText(
    "whole number, zero or greater",
  );
  await expect(page.locator(".interface-hint")).toContainText("true or false");
  await page.keyboard.press("Escape");
  await expect(page.locator(".finding-row")).toContainText(
    "A design decision is still missing",
  );
  const component = await readFile(
    join(root, "design/core/component.pym"),
    "utf8",
  );
  if (
    !component.includes("customer: String, quantity: Nat") ||
    !component.includes("-> Bool")
  )
    throw Error("Input builder did not create the described interface");
  await page.getByRole("button", { name: "New design file" }).click();
  await page
    .getByRole("button", { name: "Create and check", exact: true })
    .click();
  const coach = page.getByRole("region", { name: "Guided design" });
  await expect(coach).toContainText("600 external calls");
  await expect(coach).toContainText("Review source-path feasibility");
  const storedWork = await readFile(join(root, "work-budget.pym"), "utf8");
  await coach.getByText("Adjust this recipe", { exact: true }).click();
  await coach.getByLabel("Calls for each item").fill("2");
  await coach.getByRole("button", { name: "Update design and check" }).click();
  await expect(coach).toContainText("400 external calls");
  await expect(coach).toContainText("fits the declared budget");
  await expect(finding(page, "K002")).toHaveCount(0);
  if ((await readFile(join(root, "work-budget.pym"), "utf8")) !== storedWork)
    throw Error("Adjusting a recipe silently saved over the source");
  await page.screenshot({
    path: browserEvidence("product-audit/guided-work.png"),
    fullPage: true,
  });
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  if (audit.violations.length) throw Error(JSON.stringify(audit.violations));
  await page.getByRole("button", { name: "New design file" }).click();
  await expect(page.getByLabel("Design file name")).toHaveValue(
    "work-budget-2.pym",
  );
  await page.getByLabel("Design file name").fill("work-budget.pym");
  await page
    .getByRole("button", { name: "Create and check", exact: true })
    .click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "already exists",
  );
  await page.keyboard.press("Escape");
  // With a design file and no plan yet, Home leads to where a plan starts:
  // the first record.
  await page.getByRole("link", { name: /^Pymtheg, .*: Home$/ }).click();
  // What is asked in another worktree is answered here without a plan, and
  // stands beside the first steps.
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("add", "work-budget.pym");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "Begin");
  git("worktree", "add", "-q", tree);
  await askQuestion({
    root: tree,
    source: "test",
    by: { name: "Claude", is: "agent" },
    ask: { title: "Which way round?", situation: "" },
  });
  await page.reload();
  const waits = page.getByRole("region", { name: "Waits for you" });
  await expect(waits).toContainText("Which way round?");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: /^Questions/ }).click();
  await page.getByRole("button", { name: /Which way round/ }).click();
  await page.reload();
  const question = page.locator(".question-page");
  await question.getByLabel("Who are you?").fill("Ivy");
  await question.getByRole("button", { name: "That’s me" }).click();
  // Not just any field: the one for the name is there until it is read anew.
  await question.getByLabel("Your answer").fill("By the left");
  await question.getByRole("button", { name: "Decide" }).click();
  await expect(question).toContainText("Decided: By the left");
  await expect(
    page.getByRole("button", { name: "Ask", exact: true }).first(),
  ).toBeVisible();
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(waits).toHaveCount(0);
  await page
    .getByRole("region", { name: "First steps" })
    .getByRole("button", { name: "Write the first record" })
    .click();
  await expect(
    page.getByRole("region", { name: "Planning record" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  // A reload opens the screen that was showing, whatever the address said
  // when the page was loaded.
  await page.goto(new URL("/#view=editor", app.url).href);
  await page.reload();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: "Plan", exact: true }),
  ).toBeVisible();
  // A module is a named group from the first save, before it has any parts.
  await openMap(page);
  const graph = page.locator(".stage");
  await page.getByRole("button", { name: "Add module" }).click();
  const editor = page.getByRole("region", { name: "Planning record" });
  await editor.getByLabel("Short title").fill("Pricing");
  await editor.getByRole("button", { name: "Save module" }).click();
  await expect(graph.getByRole("heading", { name: "Pricing" })).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Add function" }),
  ).toBeInViewport();
  await graph
    .getByRole("button", { name: "Edit module", disabled: false })
    .press("Enter");
  await expect(editor.getByLabel("Short title")).toBeFocused();
  await editor.getByLabel("Short title").fill("Pricing rules");
  await editor.getByRole("button", { name: "Save module" }).click();
  await expect(
    graph.getByRole("heading", { name: "Pricing rules" }),
  ).toBeFocused();
  await page.goBack();
  await expect(
    graph.getByRole("button", { name: "Open Pricing rules" }),
  ).toBeVisible();
  // A browser that refuses to keep anything shows Studio all the same.
  const strict = await (await browser.newContext()).newPage();
  await strict.addInitScript(() => {
    const refused = {
      get() {
        throw new DOMException("Refused", "SecurityError");
      },
    };
    Object.defineProperty(window, "sessionStorage", refused);
    Object.defineProperty(window, "localStorage", refused);
  });
  await strict.goto(app.url + "&view=home");
  await strict.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(
    strict.locator(".plan-row").filter({ hasText: "Pricing rules" }),
  ).toBeVisible();
  console.log(
    "First-use: inputs/output defined without syntax, automatic real check, guided 600→400 correction, no silent save, visible create error, accessibility passed.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(tree, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
}
