// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import assert from "node:assert/strict";
import { browserEvidence } from "./browser-evidence.ts";
import { mkdtemp, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Run this entire controller only through pc-tools headless.
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import { mkdir, readFile } from "node:fs/promises";
import { finding, askBehaviour } from "./studio-places.ts";
// Wait for observed UI state; the outer helper owns the resource budget.
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-gui-"));
let app, browser, context;
try {
  await cp("examples", join(root, "examples"), { recursive: true });
  await mkdir(join(root, ".pymtheg"), { recursive: true });
  await cp(".pymtheg/settings.json", join(root, ".pymtheg/settings.json"));
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage(),
    errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(app.url + "&view=editor");
  await expect(
    page.getByRole("heading", { name: "Findings", exact: true }),
  ).toBeVisible();
  const quoteBudget = finding(page, "K002");
  await expect(quoteBudget).toHaveCount(1);
  await quoteBudget.click();
  await expect(page.locator(".finding-detail")).toContainText("quote:");
  await expect(page.locator(".source-finding")).toBeVisible();
  const original = await readFile("examples/mvp/checkout.pym", "utf8");
  await page.locator(".cm-content").press("ControlOrMeta+a");
  const edited = original.replace(
    "budget remote_calls <= 500",
    "budget remote_calls <= 600",
  );
  await page.keyboard.insertText(edited);
  await expect(
    page.getByText("Before your last edit.", {
      exact: false,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Check design/ }).click();
  await expect(quoteBudget).toHaveCount(0);
  // A check that is asked for shows its first fault at the line, whichever
  // view is open; later the message opens for no one but who asks for it.
  const editor = page.locator(".cm-content"),
    message = page.locator(".fault-message"),
    fault = page.locator(".fault-mark.fault", { hasText: "nothing" });
  await page.getByRole("button", { name: "Work", exact: true }).click();
  await editor.press("ControlOrMeta+Home");
  await page.keyboard.insertText("nothing ");
  await editor.press("ControlOrMeta+Enter");
  await expect(message).toContainText("Unknown declaration");
  await expect(fault).toHaveAttribute("aria-description", /^Fault: Unknown/);
  await expect(
    page.getByRole("heading", { name: "Findings", exact: true }),
  ).toBeVisible();
  await expect(editor).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(message).toHaveCount(0);
  await page.keyboard.press("z");
  await expect(fault).toHaveCount(0);
  // The bottom line keeps what was found while one types, and leads to it.
  const count = page.locator(".line-found");
  await expect(count).toContainText(/faults.*before your last edit/);
  // In a line that was not touched it is still where it was.
  await count.click();
  await expect(message).toBeVisible();
  await expect(message).not.toContainText("nothing");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+Home");
  for (let i = 0; i < "nothing ".length; i++)
    await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Delete");
  await expect(fault).toHaveCount(1);
  await expect(message).toHaveCount(0);
  await editor.press("ControlOrMeta+Home");
  await count.click();
  await expect(message).toContainText("Unknown declaration");
  // The message holds on to its own fault: it stays under that line, and is
  // struck through once it is mended, though another line has the same one.
  const above = page.locator(".cm-line:has(+ .fault-room)");
  await editor.press("ControlOrMeta+a");
  await page.keyboard.insertText(
    ["one", "two"]
      .map((name) => `flow ${name}() -> Bool {\n  return 3;\n}\n`)
      .join(""),
  );
  await editor.press("ControlOrMeta+Enter");
  await expect(above).toHaveText("  return 3;");
  await above.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("// next");
  await expect(above).toHaveText("  return 3;");
  await page.getByLabel("Check as I edit").check();
  await above.click();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("true");
  await expect(message).toHaveClass(/mended/);
  await expect(page.locator(".fault-mark.fault")).toHaveText("3");
  await expect(above).toHaveText("  return true;");
  await page.getByLabel("Check as I edit").uncheck();
  await editor.press("ControlOrMeta+a");
  await page.keyboard.insertText(edited);
  await editor.press("ControlOrMeta+Enter");
  await expect(message).toHaveCount(0);
  await expect(fault).toHaveCount(0);
  if (
    (await readFile(join(root, "examples/mvp/checkout.pym"), "utf8")) !==
    original
  )
    throw Error("Unsaved edit changed disk");
  await page.getByRole("button", { name: "Work", exact: true }).click();
  const workSearch = page.getByLabel(
    "Search work by file, component or metric",
  );
  await workSearch.fill("quote");
  await page.getByRole("button", { name: "Evidence", exact: true }).click();
  await page.getByRole("button", { name: "Work", exact: true }).click();
  await expect(workSearch).toHaveValue("quote");
  await workSearch.fill("checkout.pym#quote");
  await expect(
    page.locator(".formula").filter({ hasText: "3 * N" }),
  ).toBeVisible();
  await page.locator(".cost-card summary").press("Enter");
  await expect(page.locator(".cost-card")).toContainText(
    "Budget ≤ 600 · Covered",
  );
  await page
    .getByRole("button", { name: /Open declaration: .*checkout\.pym#quote\// })
    .press("Enter");
  await expect(
    page.locator(".source-finding").filter({ hasText: "quote" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /task-buggy.pym/ }).click();
  await expect(page.getByLabel("Behaviour entry point")).toHaveValue(
    "TaskRunner",
  );
  // Its scopes are asked for before the first run, by the question itself.
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await page
    .getByRole("menuitemradio", { name: "Scope: task retry", exact: true })
    .click();
  await askBehaviour(page, "Simulate");
  await page.getByRole("button", { name: "Findings", exact: true }).click();
  await expect
    .poll(() =>
      app.service.runs.some(
        (run) => run.request.kind === "simulate" && run.status !== "running",
      ),
    )
    .toBe(true);
  const simulated = app.service.runs.find(
    (run) => run.request.kind === "simulate",
  );
  const evidence = simulated?.report?.results.filter(
    (result) => result.analysisKind === "behaviour",
  );
  const readableEvidence = JSON.stringify(evidence, (_, value) =>
    typeof value === "bigint" ? String(value) : value,
  );
  console.log("Initial simulation evidence", readableEvidence);
  assert.ok(
    evidence?.some((result) => result.outcome === "counterexample"),
    "Expected real counterexample evidence, received " + readableEvidence,
  );
  await page.locator(".finding-rows [data-row*=singleDelivery]").click();
  await page
    .locator(".finding-detail")
    .getByRole("button", { name: /Open trace for TaskRunner · singleDelivery/ })
    .press("Enter");
  await expect(page.locator(".trace-controls")).toBeVisible();
  await expect(page.getByLabel("Trace property").locator("option")).toHaveText([
    /singleDelivery/,
  ]);
  await page.getByRole("button", { name: "Show where it fails" }).click();
  await expect(
    page.getByRole("button", {
      name: /task-buggy\.pym:11:3 · Open event source/,
    }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "deliveries" })
      .getByRole("cell")
      .last(),
  ).toHaveText("2");
  const changes = page.getByRole("checkbox", { name: /Show changes only/ });
  await changes.check();
  await page.getByRole("button", { name: "Evidence", exact: true }).click();
  await page.getByRole("button", { name: "Trace", exact: true }).click();
  await expect(changes).toBeChecked();
  await askBehaviour(page, "Scenario…");
  await page.getByLabel("Seed", { exact: true }).fill("73");
  await page.getByLabel("Maximum steps", { exact: true }).fill("20");
  await page.getByRole("button", { name: "Use source domains" }).click();
  await expect(page.getByLabel("Finite scope JSON")).toHaveValue(
    /"deliveries": "0\.\.2"/,
  );
  await page
    .getByRole("button", { name: "Apply scenario", exact: true })
    .click();
  await page
    .getByRole("button", { name: "More to ask of its behaviour", exact: true })
    .click();
  await expect(
    page.getByRole("menuitemradio", { name: "Scope: custom", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await askBehaviour(page, "Simulate");
  await expect(page.locator(".trace-controls")).toContainText("Step 0 of");
  await askBehaviour(page, "Scenario…");
  await expect(page.getByLabel("Seed", { exact: true })).toHaveValue("73");
  const steps = page.getByLabel("Maximum steps", { exact: true });
  await steps.clear();
  await expect(steps).toHaveValue("");
  await page.getByRole("button", { name: "Apply scenario" }).click();
  await expect(page.locator(".settings-error")).toBeVisible();
  await steps.fill("12.0000000000000001");
  await page.getByRole("button", { name: "Apply scenario" }).click();
  await expect(page.getByRole("alert")).toContainText("Maximum steps");
  await page.keyboard.press("Escape");
  await askBehaviour(page, "Scenario…");
  await expect(steps).toHaveValue("20");
  await expect(page.locator(".settings-error")).toHaveCount(0);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await mkdir(browserEvidence("studio"), { recursive: true });
  await page.screenshot({
    path: browserEvidence("studio/trace.png"),
    fullPage: true,
  });
  const guide = page.getByRole("button", { name: /Guide/ });
  await guide.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(guide).toBeFocused();
  // Its one action, "Got it", is in view at 1440×900 without scrolling;
  // scrolled to the end, what stands last ends above it. It closes the guide
  // the same way, and so do the keys that one goes on to from there.
  await page.setViewportSize({ width: 1440, height: 900 });
  await guide.click();
  const guideDialog = page.getByRole("dialog");
  const gotIt = guideDialog.getByRole("button", { name: "Got it" });
  await expect(gotIt).toBeInViewport({ ratio: 1 });
  const hidden = await guideDialog.evaluate((dialog) => {
    const body = dialog.querySelector(".modal-body");
    body.scrollTop = body.scrollHeight;
    const last = body.querySelector(".text-link");
    const bar = dialog.querySelector(".modal-actions");
    return (
      last.getBoundingClientRect().bottom - bar.getBoundingClientRect().top
    );
  });
  if (hidden > 0)
    throw Error(`The guide's last line is ${hidden}px under its actions`);
  await guideDialog.getByRole("button", { name: "All keys" }).click();
  await expect(page.getByRole("dialog", { name: "Keys" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(guide).toBeFocused();
  await guide.click();
  await gotIt.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(guide).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page
    .getByRole("button", { name: /checkout.pym/, exact: false })
    .first()
    .click();
  await expect(page.getByLabel("Behaviour entry point")).toHaveValue("quote");
  await page.getByRole("button", { name: "Findings", exact: true }).click();
  await page.screenshot({
    path: browserEvidence("studio/workspace.png"),
    fullPage: true,
  });
  // With findings the line under the code is at its longest.
  await expect(page.locator(".statusbar")).toContainText("worth a look");
  for (const width of [980, 701]) {
    await page.setViewportSize({ width, height: 850 });
    if (
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      )
    )
      throw Error(`Layout overflows viewport at ${width}`);
  }
  if (errors.length) throw Error(errors.join("\n"));
  console.log(
    "GUI: real source navigation, unsaved recheck, work estimates, replay trace, keyboard dialog and responsive layout passed.",
  );
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
