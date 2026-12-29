// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { mkdtemp, cp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Run only through pc-tools headless.
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { startStudio } from "../dist/studio/server.js";
import { writeFile, mkdir } from "node:fs/promises";
import {
  askBehaviour,
  openDesignList,
  openSetup,
  openView,
  showSide,
} from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-a11y-"));
let browser, context, app, typedRoot;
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
  const page = await context.newPage();
  await page.addInitScript(() => {
    // The events of a check can be held back until its last one is here.
    const { read } = ReadableStreamDefaultReader.prototype,
      ahead = [];
    ReadableStreamDefaultReader.prototype.read = async function () {
      if (ahead.length) return ahead.shift();
      const next = await read.call(this);
      if (!globalThis.__pymHeld) return next;
      const text = new TextDecoder();
      let part = next,
        said = "";
      for (;;) {
        ahead.push(part);
        if (part.done) break;
        said += text.decode(part.value, { stream: true });
        // Its whole line: cut within it nothing would be read of it yet.
        if (/"status":\s*"completed".*\n/.test(said)) break;
        part = await read.call(this);
      }
      globalThis.__pymHeld.arrived = true;
      await globalThis.__pymHeld.released;
      return ahead.shift();
    };
    globalThis.__pymCspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      globalThis.__pymCspViolations.push({
        directive: event.effectiveDirective,
        blocked: event.blockedURI,
      });
    });
  });
  // While the project is still loading, the editor is named by a heading.
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route("**/api/project", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(app.url + "&view=editor");
  await expect(
    page.getByRole("heading", { level: 1, name: "Designs" }),
  ).toBeAttached();
  // Released, the route lets every later request through at once.
  release();
  await expect(page.locator(".statusbar")).toContainText("completed");
  const results = [];
  // Every main screen: the design editor and its analysis views, its
  // dialogs, the plan and the code.
  const button = (name) => page.getByRole("button", { name, exact: true });
  const dialog = async (name) => {
    await (
      typeof name === "string"
        ? button(name)
        : page.getByRole("button", { name })
    ).click();
    await page.getByRole("dialog").first().waitFor();
  };

  // A screen that loads after opening is audited in its settled state: this
  // project stores no architecture and has no code graph index.
  const screen = async (name, settled) => {
    await page.getByRole("link", { name, exact: true }).click();
    await expect(settled).toBeVisible();
  };
  const views = [
    ["workspace", async () => {}],
    ...["Work", "Trace", "Evidence"].map((tab) => [
      tab.toLowerCase(),
      () => button(tab).click(),
    ]),
    ...["Structure", "Start the code", "History", "Compare"].map((view) => [
      view.toLowerCase().replaceAll(" ", "-"),
      () => openView(page, view),
    ]),
    [
      "scenario",
      async () => {
        await askBehaviour(page, "Scenario…");
        await page.getByRole("dialog").first().waitFor();
      },
    ],
    ["guide", () => dialog(/Guide/)],
    ["agent", () => dialog("Connect agent")],
    ["settings", () => dialog("Settings")],
    ["project-setup", () => openSetup(page)],
    [
      "architecture",
      () =>
        screen("Plan", page.getByRole("heading", { name: "No records yet" })),
    ],
    [
      "code-graph",
      () =>
        screen(
          "Code",
          page.getByRole("heading", { name: "The code has not been read yet" }),
        ),
    ],
  ];
  for (const [view, open] of views) {
    await open();
    const audit = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    results.push({
      view,
      violations: audit.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        description: v.description,
        nodes: v.nodes.map((n) => ({
          html: n.html,
          summary: n.failureSummary,
        })),
      })),
    });
    for (let i = 0; i < 3 && (await page.getByRole("dialog").count()); i++)
      await page.keyboard.press("Escape");
  }
  const originalScriptPolicy = await page.evaluate(
    () => globalThis.__pymCspViolations,
  );
  // A realistic first/current line must exercise the coloured type tokens.
  typedRoot = await mkdtemp(join(tmpdir(), "pym-a11y-typed-"));
  const typed = join(typedRoot, "typed.pym");
  // Two findings in each, enough of them for the filter.
  const reads = (name) =>
    `flow ${name}(N: Nat) -> Unit effects(remote.Store) bound N <= 3 { for i in N { call read(); } }\n`;
  await writeFile(
    typed,
    "op typed(value: Int) -> Bool;\nop read() -> Unit effects(remote.Store) stable;\n" +
      ["f", "g", "h", "i", "j", "k", "l"].map(reads).join(""),
  );
  await app.close();
  app = await startStudio({ path: typed });
  await page.goto(app.url + "&view=editor");
  await expect(page.locator(".results-head .found")).toBeVisible();
  // The page's heading is the view's title; the file it edits heads the
  // editing area.
  await expect(
    page.getByRole("heading", { level: 1, name: "Designs" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { level: 2, name: "Design editor: typed.pym" }),
  ).toBeVisible();
  // One page title.
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  // At a narrow width the explorer's new-design button stays in view and
  // opens the new design dialog.
  const wide = page.viewportSize();
  await page.setViewportSize({ width: 480, height: 800 });
  await openDesignList(page);
  const newDesign = page.getByRole("button", { name: "New design file" });
  await expect(newDesign).toBeInViewport({ ratio: 1 });
  // Not clipped by any container: its own centre is what a click hits.
  expect(
    await newDesign.evaluate((button) => {
      const own = button.getBoundingClientRect();
      const hit = document.elementFromPoint(
        own.left + own.width / 2,
        own.top + own.height / 2,
      );
      return button === hit || button.contains(hit);
    }),
  ).toBe(true);
  await newDesign.click();
  const recipes = page.getByRole("dialog", {
    name: "What would you like to work out?",
  });
  await expect(recipes).toBeVisible();
  await recipes
    .locator(".modal-actions")
    .getByRole("button", { name: "Cancel" })
    .click();
  await expect(recipes).toHaveCount(0);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await showSide(page, "Results");
  // The head counts what is worth a look too, as the list has it: fourteen
  // places in eight rows, as seven of them say the same. And it leads there.
  // Five rows are shown, one of them with four of its places; the rest of the
  // rows is counted as rows.
  const counted = 8,
    places = page.locator(".finding-rows [data-code]");
  await expect(places).toHaveCount(counted);
  const looks = page
    .locator(".results-head")
    .getByRole("button", { name: "Eight things are worth a look" });
  await expect(looks).toBeVisible();
  await expect(
    page.getByRole("button", { name: "3 more worth a look", exact: true }),
  ).toBeVisible();
  const search = page.getByLabel("Search findings");
  await search.fill("no matching finding");
  const findings = page.getByRole("region", { name: "Findings analysis" });
  await expect(findings.getByRole("status")).toHaveText(
    "Matching findings · 0 of 8",
  );
  await findings
    .getByRole("button", { name: "Clear all filters" })
    .press("Enter");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await expect(places).toHaveCount(counted);
  await page.setViewportSize(wide);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    if (width === 390) await showSide(page, "Text");
    await expect(page.locator(".cm-activeLine")).toContainText("Int");
    const audit = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    results.push({
      view: `typed-current-line-${width}`,
      violations: audit.violations,
    });
  }
  // While one types with little height, what is done next is in the last line:
  // the keyboard stays, as the text keeps the focus.
  await page.setViewportSize({ width: 390, height: 500 });
  const source = page.locator(".cm-content"),
    inLine = (name) =>
      page.locator(".source-line").getByRole("button", { name });
  await source.focus();
  const tools = page.locator(".tools");
  await expect(tools).toBeHidden();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("// a wrong touch");
  await inLine("Next finding").click();
  await expect(page.locator(".fault-message")).toBeVisible();
  await expect(source).toBeFocused();
  results.push({
    view: "typing",
    violations: (
      await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
        .analyze()
    ).violations,
  });
  await inLine("Undo").click();
  await expect(source).not.toContainText("a wrong touch");
  await page.evaluate(() => {
    const held = {};
    held.released = new Promise((resolve) => (held.release = resolve));
    globalThis.__pymHeld = held;
  });
  await inLine("Check").click();
  await expect(source).toBeFocused();
  await inLine("Done").click();
  await expect(tools).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  // On a phone it opens in the results; the text is there once both fit.
  const opened = places.and(page.locator("[aria-expanded=true]"));
  await showSide(page, "Results");
  await page.getByRole("button", { name: "Trace", exact: true }).click();
  // It is pressed when the check has ended and is not drawn yet.
  await page.waitForFunction(() => globalThis.__pymHeld.arrived);
  await looks.evaluate(async (button) => {
    const { release } = globalThis.__pymHeld;
    globalThis.__pymHeld = undefined;
    release();
    // All of it is read in this turn, before anything is drawn.
    for (let i = 0; i < 200; i++) await null;
    button.click();
  });
  await expect(opened).toBeVisible();
  await expect(page.locator(".source-finding")).toBeHidden();
  await page.setViewportSize(wide);
  await expect(page.locator(".source-finding")).toBeVisible();
  // Asked for again, a row that was closed opens again.
  const first = await opened.getAttribute("data-row");
  await opened.press("Escape");
  await expect(opened).toHaveCount(0);
  await looks.press("Enter");
  await expect(opened).toHaveAttribute("data-row", first);
  // What one had looked for gives way to what is asked for from the head.
  await search.fill("W001");
  // Four of the seven, and "3 more".
  await expect(places).toHaveCount(4);
  await places.last().click();
  await looks.press("Enter");
  await expect(search).toHaveValue("");
  await expect(opened).toHaveAttribute("data-row", first);
  // The line between the sides says the width there is, and moves from it.
  const line = page.getByRole("separator", { name: "Width of the results" });
  const widths = () =>
    line.evaluate((one) => ({
      said: Number(one.ariaValueNow),
      most: Number(one.ariaValueMax),
      shown: Math.round(one.nextElementSibling.getBoundingClientRect().width),
      room: one.parentElement.clientWidth,
      window: innerWidth,
    }));
  /** Once the page has followed the window, what is said is what is shown. */
  const settled = async (width) => {
    await expect
      .poll(async () => {
        const { said, shown, most, room, window } = await widths();
        return window === width && said === shown && most === room - 320;
      })
      .toBe(true);
    return (await widths()).shown;
  };
  for (const width of [921, 1024, 1440]) {
    await page.evaluate(() => localStorage.removeItem("pymtheg.results"));
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    const before = await settled(width);
    await line.press("ArrowRight");
    await expect.poll(async () => (await widths()).shown).toBe(before - 24);
    await line.press("ArrowLeft");
    await expect.poll(async () => (await widths()).shown).toBe(before);
  }
  // As wide as there is room for, also once the window has become narrower.
  for (let i = 0; i < 20; i++) await line.press("ArrowLeft");
  const widest = await settled(1440);
  await page.setViewportSize({ width: 921, height: 900 });
  assert.ok((await settled(921)) < widest);
  await mkdir(browserEvidence("studio"), { recursive: true });
  await writeFile(
    browserEvidence("studio/accessibility.json"),
    JSON.stringify(results, null, 2) + "\n",
  );
  const scriptPolicy = [
    ...originalScriptPolicy,
    ...(await page.evaluate(() => globalThis.__pymCspViolations)),
  ];
  await writeFile(
    browserEvidence("studio/script-policy.json"),
    JSON.stringify(scriptPolicy, null, 2),
  );
  if (scriptPolicy.some((event) => event.blocked === "eval"))
    throw Error(
      "Studio attempted runtime code generation despite its no-eval CSP",
    );
  if (results.some((r) => r.violations.length))
    throw Error(JSON.stringify(results, null, 2));
  console.log(
    `WCAG 2/2.1 A/AA automated scan: ${views.map(([view]) => view).join(", ")} have no violations.`,
  );
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
  if (typedRoot) await rm(typedRoot, { recursive: true, force: true });
}
