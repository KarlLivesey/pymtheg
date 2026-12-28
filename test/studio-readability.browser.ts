// SPDX-License-Identifier: MIT
import { browserExecutable, browserType, resize } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
// Run only through pc-tools headless. Assertions inspect layout, never elapsed time.
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import AxeBuilder from "@axe-core/playwright";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import * as imports from "../dist/architecture/imports.js";
import { openHistory } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-readable-"));
let app, browser;
try {
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await expect(
    page.getByRole("button", {
      name: "Open the plan",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Start with a recipe", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: browserEvidence("product-audit/architecture-first-landing.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Open the plan", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "No records yet" }),
  ).toBeVisible();
  // Every empty place offers one thing to do, and the bar the rest.
  const offers = page.locator(".empty-state button").filter({ visible: true });
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await expect(offers).toHaveText(["Import documents"]);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "Add document" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(offers).toHaveText(["Write the first record"]);
  await offers.press("Enter");
  await expect(offers).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(offers).toBeFocused();
  await page.getByRole("button", { name: "Versions", exact: true }).click();
  await expect(offers).toHaveText(["Start a version"]);
  await offers.press("Enter");
  await expect(page.getByLabel("New version name")).toBeFocused();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(offers).toBeFocused();
  await page.getByRole("button", { name: "List", exact: true }).click();
  const theme = page.getByRole("combobox", { name: "Colour theme" });
  // The theme is one of Studio's settings; the page behind them shows it.
  const settings = async (act: () => Promise<unknown>) => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await act();
    await page.keyboard.press("Escape");
    await expect(theme).toHaveCount(0);
  };
  const workspace = page.locator("body");
  await settings(() => expect(theme).toHaveValue("system"));
  await page.emulateMedia({ colorScheme: "light" });
  const light = await workspace.evaluate(
    (body) => getComputedStyle(body).color,
  );
  await page.emulateMedia({ colorScheme: "dark" });
  const dark = await workspace.evaluate((body) => getComputedStyle(body).color);
  assert.notEqual(light, dark);
  await settings(() => theme.selectOption("light"));
  await expect(workspace).toHaveCSS("color", light);
  await page.emulateMedia({ colorScheme: "light" });
  for (const choice of ["light", "dark"]) {
    await settings(() => theme.selectOption(choice));
    const emptyAudit = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    assert.deepEqual(
      emptyAudit.violations.map((v) => ({
        id: v.id,
        nodes: v.nodes.map((n) => n.failureSummary),
      })),
      [],
    );
  }
  await expect(workspace).toHaveCSS("color", dark);
  await resize(page, { width: 390, height: 844 });
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  const actions = page.locator(".tools");
  await actions.getByRole("button", { name: "More", exact: true }).click();
  await expect(
    actions.getByRole("menuitem", { name: "Add document", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.screenshot({
    path: browserEvidence(
      "product-audit/post-sixth/seventh-narrow-architecture.png",
    ),
    fullPage: true,
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
    "Architecture should not force a wider page at 390px",
  );
  await resize(page, { width: 1440, height: 1000 });
  const version = "Decision: retain acknowledgements until durable commit";
  await imports.importArchitecture(
    app.service.architecture,
    version,
    [
      {
        path: "notes.md",
        text: "# Recovery\nRetain acknowledgements until durable commit.",
      },
    ],
    new AbortController().signal,
  );
  await page.reload();
  await expect(workspace).toHaveCSS("color", dark);
  await settings(async () => {
    await expect(theme).toHaveValue("dark");
    await theme.selectOption("system");
  });
  await expect(workspace).toHaveCSS("color", light);
  await openHistory(page);
  const selector = page.getByLabel("Stored revision");
  await expect(selector).toBeVisible();
  await expect(page.locator(".architecture-revision-context")).toContainText(
    version,
  );
  await expect(page.locator(".architecture-revision-context")).toContainText(
    "Current saved version",
  );
  // On a phone the actions of the documents and of the plan each keep one
  // row, and the menu is reachable from the keyboard.
  await resize(page, { width: 320, height: 844 });
  const more = actions.getByRole("button", { name: "More", exact: true });
  const sameRow = async (name: string) => {
    // Both of one moment: what stands above them can come in between.
    const [action, menu] = await actions.evaluate((tools, name) => {
      const top = (words: string) =>
        [...tools.querySelectorAll("button")]
          .find((b) => b.textContent.trim().startsWith(words))!
          .getBoundingClientRect().top;
      return [top(name), top("More")];
    }, name);
    assert.equal(action, menu, name);
  };
  await sameRow("New record");
  await more.press("Enter");
  await expect(
    actions.getByRole("menuitem", { name: "History", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await more.press("Enter");
  await expect(
    actions.getByRole("menuitem", { name: "Import documents" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(
    actions.getByRole("menuitem", { name: "Add document" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  for (const width of [1440, 1100]) {
    await resize(page, { width, height: 1000 });
    await expect(selector).toBeVisible();
    const layout = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth > innerWidth,
      fonts: [
        ...document.querySelectorAll(
          ".architecture-workspace p,.architecture-workspace button,.architecture-workspace input,.architecture-workspace select",
        ),
      ]
        .filter((e) => e.getClientRects().length)
        .map((e) => parseFloat(getComputedStyle(e).fontSize)),
      selector: document
        .querySelector('[aria-label="Stored revision"]')!
        .getBoundingClientRect()
        .toJSON(),
    }));
    assert.equal(layout.overflow, false, JSON.stringify(layout));
    assert.ok(layout.fonts.every((size) => size >= 14));
    assert.ok(layout.selector.width >= 400);
  }
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page.getByLabel("Search architecture").fill("Recovery");
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await expect(page.getByLabel("Search architecture")).toHaveValue("");
  await page.getByLabel("Search architecture").fill("durable");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(page.getByLabel("Search architecture")).toHaveValue("Recovery");
  await page.screenshot({
    path: browserEvidence("product-audit/architecture-readable-revision.png"),
    fullPage: true,
  });
  console.log(
    "Readable first-use and architecture controls: both entry points visible, >=14px text, full revision context, no page overflow at 1100/1440px.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
