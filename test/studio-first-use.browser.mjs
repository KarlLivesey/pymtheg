// SPDX-License-Identifier: MIT
// Studio opened on an empty folder: the first design, the first record, and a
// question answered. What one says of all that: studio-first-use-said.
import assert from "node:assert/strict";
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
// Run the entire controller through pc-tools headless.
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { wcag } from "./accessibility.ts";
import { startStudio } from "../dist/studio/server.js";
import { askQuestion } from "../dist/architecture/questions-change.js";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { interceptFirst } from "./browser-intercept.ts";
import {
  beginWith,
  callFile,
  finding,
  openMap,
  openFindings,
} from "./studio-places.ts";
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
  // The mark is drawn in the rail, and the browser's tab can read it too.
  await page.waitForFunction(
    () => document.querySelector(".brand-mark")?.naturalWidth > 0,
  );
  const icon = await page.request.get(
    new URL(
      await page.locator('link[rel="icon"]').getAttribute("href"),
      page.url(),
    ).href,
  );
  if (!icon.ok() || icon.headers()["content-type"] !== "image/svg+xml")
    throw new Error(`The tab's icon was answered with ${icon.status()}`);
  // The line that tells of a draft is there before any design, once.
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(
      page.getByRole("button", { name: "Start a design" }),
    ).toBeVisible();
    await expect(page.locator(".statusbar")).toHaveCount(1);
  }
  await expect(
    page.getByRole("button", { name: "New design" }).first(),
  ).toBeVisible();
  // A folder that is no project yet: Home begins with that.
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Set up", exact: true }),
  ).toBeVisible();
  // It is said from the first on where Git would leave out what one writes.
  await mkdir(join(root, ".git"));
  await writeFile(join(root, ".gitignore"), ".pymtheg/\n");
  await page.reload();
  await expect(page.locator(".home-left-out")).toContainText(
    "Git leaves out .pymtheg here",
  );
  await rm(join(root, ".gitignore"));
  await rm(join(root, ".git"), { recursive: true });
  // Where Studio cannot open the project nobody knows whether it is one.
  await page.route("**/api/project", (route) =>
    route.fulfill({ status: 500, json: { error: "The settings are broken." } }),
  );
  await page.goto("about:blank");
  await page.goto(app.url + "&view=home");
  const main = page.locator("main");
  await expect(main).toContainText("Studio could not open the project");
  await expect(main).toContainText("The settings are broken.");
  await expect(page.getByRole("region", { name: "First steps" })).toHaveCount(
    0,
  );
  await page.unroute("**/api/project");
  await page.goto("about:blank");
  await page.goto(app.url + "&view=home");
  await expect(
    page.getByRole("button", { name: "Set up", exact: true }),
  ).toBeVisible();
  // Pressed twice it asks, and does nothing yet: nobody has read the question.
  const asked = page.getByRole("dialog");
  await page
    .getByRole("button", { name: "Set up", exact: true })
    .press("Enter");
  await page.keyboard.press("Enter");
  await expect(asked).toContainText("May the languages’ own tools run here?");
  await expect(asked).not.toContainText("is set up");
  await page.keyboard.press("Escape");
  await expect(asked).toHaveCount(0);
  await page.getByRole("link", { name: "Designs", exact: true }).click();
  await mkdir(browserEvidence("product-audit"), { recursive: true });
  await page.screenshot({
    path: browserEvidence("product-audit/empty-project-after.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Start a design" }).press("Enter");
  await page.keyboard.press("Enter");
  await expect(asked).toContainText("It is kept as my-design.pym.");
  // A name is as long as a disk can keep it while it is written, in any letters.
  await page
    .getByLabel("In one sentence")
    .fill("ग्राहक के रद्द करने के बाद भी पैसा लिया जा सकता है ".repeat(3));
  const longName = await asked.locator("code").first().innerText();
  assert.ok(Buffer.byteLength(longName) <= 200, longName);
  await page.getByLabel("In one sentence").fill("");
  await beginWith(page, "What goes in");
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
  await callFile(page, "design/core/component.pym");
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
  await openFindings(page);
  await expect(page.locator(".finding-row")).toContainText("Still to decide");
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
  // What it is about is its first line, what its file is called, and its line
  // in the list; a held Enter creates nothing.
  await page.getByLabel("In one sentence").fill("Work budget");
  await expect(page.getByRole("dialog")).toContainText(
    "It is kept as work-budget.pym.",
  );
  await page.evaluate(() =>
    document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", repeat: true }),
    ),
  );
  await beginWith(page, "Something done again");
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
  await expect(page.locator(".cm-content")).toContainText("// Work budget");
  await expect(coach).toContainText("fits the declared budget");
  await expect(finding(page, "K002")).toHaveCount(0);
  if ((await readFile(join(root, "work-budget.pym"), "utf8")) !== storedWork)
    throw Error("Adjusting a recipe silently saved over the source");
  await page.screenshot({
    path: browserEvidence("product-audit/guided-work.png"),
    fullPage: true,
  });
  const audit = await new AxeBuilder({ page }).withTags(wcag).analyze();
  if (audit.violations.length) throw Error(JSON.stringify(audit.violations));
  await page.getByRole("button", { name: "New design file" }).click();
  await page.getByLabel("In one sentence").fill("Work Budget!");
  await expect(page.getByRole("dialog")).toContainText(
    "It is kept as work-budget-2.pym.",
  );
  await callFile(page, "work-budget.pym");
  // The form stays until the answer is there, and shows it.
  const answer = Promise.withResolvers();
  await interceptFirst(page, "**/api/save", async (route) => {
    await answer.promise;
    await route.continue();
  });
  await page
    .getByRole("button", { name: "Create and check", exact: true })
    .click();
  const newForm = page.getByRole("dialog");
  await expect(
    newForm.getByRole("button", { name: "Creating…" }),
  ).toBeFocused();
  for (let i = 0; i < 2; i++) await page.keyboard.press("Escape");
  await newForm
    .getByRole("button", { name: "Cancel", exact: true })
    .click({ force: true });
  await expect(newForm).toBeVisible();
  answer.resolve();
  await expect(newForm.getByRole("alert")).toContainText("already exists");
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
  await page.getByRole("button", { name: /^Talk/ }).click();
  await page.getByRole("button", { name: /Which way round/ }).click();
  await page.reload();
  const question = page.locator(".question-page");
  await question.getByLabel("Who are you?").fill("Ivy");
  await question.getByRole("button", { name: "That’s me" }).click();
  // Not just any field: the one for the name is there until it is read anew.
  await question.getByLabel("Your answer").fill("By the left");
  // A photo goes along, and stands right under the answer.
  await question.locator("input[type=file]").setInputFiles({
    name: "left.png",
    mimeType: "image/png",
    buffer: await page.screenshot(),
  });
  await expect(question.getByRole("img", { name: /^Photo 1,/ })).toBeVisible();
  await question.getByRole("button", { name: "Decide" }).click();
  await expect(question).toContainText("Decided: By the left");
  await expect(
    question.getByRole("button", { name: /^Photo\. You, .*with the answer/ }),
  ).toBeVisible();
  await expect(question.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Say something" }).first(),
  ).toBeVisible();
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await expect(waits).toHaveCount(0);
  await page
    .getByRole("region", { name: "First steps" })
    .getByRole("button", { name: "Write the first record" })
    .click();
  await expect(page.getByLabel("What it is called")).toBeFocused();
  await page.keyboard.press("Escape");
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
  const line = page.getByRole("region", { name: "New record", exact: true });
  await expect(line.getByLabel("Kind")).toHaveValue("module");
  await line.getByLabel("What it is called").fill("Pricing");
  await page.keyboard.press("Enter");
  // Its group on the map has the name too, with how far it is.
  await expect(
    graph.getByRole("heading", { name: "Pricing", exact: true }),
  ).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Add function" }),
  ).toBeInViewport();
  await graph
    .getByRole("button", { name: "Edit module", disabled: false })
    .press("Enter");
  const itsTitle = page
    .locator(".architecture-detail")
    .getByLabel("title", { exact: true });
  await expect(itsTitle).toBeFocused();
  await expect(page.getByLabel("Kind", { exact: true })).toHaveValue("module");
  // What was refused there is still what one goes on with from the map.
  await interceptFirst(page, "**/api/architecture/plan", (route) =>
    route.fulfill({ status: 400, json: { error: "Not now." } }),
  );
  await itsTitle.fill("Pricing rules");
  await itsTitle.press("Enter");
  await expect(page.getByText("“Pricing rules” was not kept.")).toBeVisible();
  await page.getByRole("button", { name: "Back to the map" }).click();
  await graph
    .getByRole("button", { name: "Edit module", disabled: false })
    .press("Enter");
  await expect(itsTitle).toHaveValue("Pricing rules");
  await itsTitle.press("Enter");
  await expect(page.getByText(/^Changed the title of /)).toBeVisible();
  await page.getByRole("button", { name: "Back to the map" }).click();
  await expect(
    graph.getByRole("heading", { name: "Pricing rules", exact: true }),
  ).toBeFocused();
  await page.goBack();
  await expect(
    graph.getByRole("group", { name: /^Pricing rules, 0 of 1/ }),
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
