// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import assert from "node:assert/strict";
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-completion-ui-"));
let app, browser, context;
try {
  await writeFile(
    join(root, "main.pym"),
    "op fetch(x: Nat, ready: Bool) -> Nat;\r\nflow f(a: Nat, b: Nat, valid: Bool) -> Unit {\r\n  let n = 0;\r\n}\r\nflow g(a: Nat, other: Bool) -> Unit {\r\n  let n = 1;\r\n}\r\n",
  );
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await expect(page.locator(".statusbar")).toContainText("completed");
  await page.getByLabel("Check as I edit").uncheck();
  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText(
    "// ordinary typing shifts the cursor beyond the old end of f",
  );
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("call fet");
  await page.keyboard.press("Control+Space");
  // Control+Space can refresh an automatic list that stays visible but ignores clicks.
  await page
    .locator(".cm-tooltip-autocomplete:not(.cm-tooltip-autocomplete-disabled)")
    .getByRole("option", { name: /fetch/ })
    .first()
    .click();
  await expect(editor).toContainText(
    'call fetch(unknown "Value for x", valid) as result;',
  );
  console.log(
    "Live completion stays in f after body insertion and preserves ambiguous input as a hole.",
  );
  // A check that comes while one types can find something above: its note takes
  // room there, and the line one is at stays where it is.
  await editor.press("ControlOrMeta+a");
  await page.keyboard.insertText(
    "flow first() -> Unit {\n  call last();\n}\n" +
      "// a line between\n".repeat(80) +
      "op last() -> Unit;",
  );
  await page.getByLabel("Check as I edit").check();
  await expect(page.locator(".results-head")).toContainText("Nothing wrong");
  await editor.press("ControlOrMeta+End");
  for (let i = 0; i < 11; i++) await page.keyboard.press("ArrowLeft");
  const line = page.locator(".cm-line", { hasText: "op last" }),
    before = await line.boundingBox();
  await page.keyboard.type("er");
  await expect(page.locator(".results-head")).toContainText(
    "One thing to put right",
  );
  const after = await line.boundingBox();
  assert.ok(before && after && Math.abs(after.y - before.y) <= 1, "It moved");
  await page.keyboard.press("ControlOrMeta+Home");
  await expect(page.locator(".fault-room").first()).toBeVisible();
  console.log("The line one types in stays where it is as a check ends.");
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
