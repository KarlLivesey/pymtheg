// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import { editAs, stepsOf } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-block-focus-"));
let app, browser;
try {
  await writeFile(
    join(root, "main.pym"),
    'flow main() -> Unit {\n unknown "first";\n unknown "second";\n unknown "third";\n return unit;\n}\r\nflow later(n: Nat) -> Unit { let kept = n; }\r\n',
  );
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await (
    await browser.newContext({ viewport: { width: 800, height: 1000 } })
  ).newPage();
  page.setDefaultTimeout(0);
  // A busy browser tells of `toggle` later than the next key: here always.
  await page.addInitScript(() => {
    const told = new WeakSet();
    window.addEventListener(
      "toggle",
      (event) => {
        if (told.has(event)) return;
        event.stopImmediatePropagation();
        const late = new Event("toggle"),
          at = event.target;
        told.add(late);
        setTimeout(() => at.dispatchEvent(late), 200);
      },
      true,
    );
  });
  await page.goto(app.url + "&view=editor");
  await expect(page.locator(".cm-content")).toContainText("second");
  await editAs(page, "Steps");
  const blocks = stepsOf(page);
  const second = blocks.locator(".step-row").filter({ hasText: "second" });
  await second.focus();
  await second.press("Alt+ArrowUp");
  await expect(blocks.locator(".step-row").first()).toContainText("second");
  await expect
    .poll(
      () =>
        page
          .locator(":focus")
          .evaluate((e) => e.closest("[data-block-id]")?.dataset.blockId),
      { message: "Moving a step must keep keyboard focus on that step" },
    )
    .toBe("declaration/0/body/0");
  await page.locator(":focus").press("Enter");
  // From the second place to the first, one stays on the step.
  await blocks.getByRole("button", { name: "Move down", exact: true }).click();
  await expect(blocks.locator(".step-row").nth(1)).toContainText("second");
  await blocks.getByRole("button", { name: "Move up", exact: true }).click();
  await expect(blocks.locator(".step-row").first()).toContainText("second");
  await expect(
    blocks.getByRole("button", { name: "Move down", exact: true }),
  ).toBeFocused();
  // A choice has the key for itself.
  await blocks.getByLabel("What still needs deciding?").press("Alt+ArrowDown");
  await expect(blocks.locator(".step-row").first()).toContainText("second");
  const remove = blocks.getByRole("button", { name: "Remove", exact: true });
  await remove.focus();
  await remove.press("Enter");
  const next = blocks.locator(".step-row").first();
  await expect(next).toContainText("first");
  await expect(next).toBeFocused();
  await blocks
    .getByText("Add a step at the end", { exact: true })
    .first()
    .click();
  const add = blocks.getByRole("button", {
    name: "Leave it open for now",
    exact: true,
  });
  await add.focus();
  await add.press("Enter");
  const inserted = blocks.getByLabel("What still needs deciding?", {
    exact: true,
  });
  await expect(inserted).toHaveValue("What should happen here?");
  await expect(inserted).toBeFocused();
  const saved = page.waitForResponse(
    (r) => r.url().endsWith("/api/save") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Save", exact: true }).click();
  assert.equal((await saved).status(), 200);
  const written = await readFile(join(root, "main.pym"), "utf8");
  assert.equal(
    written,
    'flow main() -> Unit {\n unknown "first";\n unknown "third";\n unknown "What should happen here?";\n return unit;\n}\r\nflow later(n: Nat) -> Unit { let kept = n; }\r\n',
    "Every edit is written as the lines around it",
  );
  await expect(
    page.locator(".block-picker"),
    "What an edit draws anew leaves no copy behind",
  ).toHaveCount(1);
  // One more edit taken back, after one was elsewhere: the text is the one on
  // disk again, also its line ends, of which it has both kinds.
  await add.click();
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeVisible();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(page.locator(".cm-content")).toHaveCount(0);
  await page.getByRole("link", { name: "Designs", exact: true }).click();
  await blocks.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(save).toHaveCount(0);
  // A name is asked of the server: what one writes meanwhile is newer.
  let release, started;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const requested = new Promise((resolve) => {
    started = resolve;
  });
  await page.route("**/api/step", async (route) => {
    started();
    await held;
    await route.continue();
  });
  const answered = page.waitForResponse((r) => r.url().endsWith("/api/step"));
  await blocks.locator(".step-row").filter({ hasText: "as kept" }).click();
  await blocks.getByLabel("Kept as", { exact: true }).fill("other");
  await blocks.getByLabel("Kept as", { exact: true }).press("Enter");
  await requested;
  await editAs(page, "Text");
  const editor = page.locator(".cm-content");
  await editor.fill(written + "// newer manual edit");
  release();
  await answered;
  await page.unroute("**/api/step");
  await expect(editor).toContainText("// newer manual edit");
  await editAs(page, "Steps");
  await expect(editor).toContainText("// newer manual edit");
  console.log(
    "Moving by keyboard stays on the moved step; removal goes to the one in its place; insertion focuses the new question. Focus never returns to the page logo.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
