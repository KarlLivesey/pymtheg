// SPDX-License-Identifier: MIT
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
    page.getByRole("heading", { level: 1, name: "Design editor" }),
  ).toBeAttached();
  // Released, the route lets every later request through at once.
  release();
  await expect(page.locator(".statusbar")).toContainText("completed");
  const results = [];
  // Every main screen: the design editor and its analysis views, its
  // dialogs, the architecture workspace and the code graph.
  const button = (name) => page.getByRole("button", { name, exact: true });
  const dialog = async (name) => {
    await (
      typeof name === "string"
        ? button(name)
        : page.getByRole("button", { name })
    ).click();
    await page.getByRole("dialog").first().waitFor();
  };
  // The project's one-off actions sit in the top bar's Project menu.
  const fromMenu = async (name) => {
    await button("Project").click();
    await page.getByRole("menuitem", { name, exact: true }).click();
    await page.getByRole("dialog").first().waitFor();
  };
  // A screen that loads after opening is audited in its settled state: this
  // project stores no architecture and has no code graph index.
  const screen = async (name, settled) => {
    await button(name).click();
    await expect(settled).toBeVisible();
  };
  const views = [
    ["workspace", async () => {}],
    ...[
      "Work",
      "Trace",
      "Structure",
      "Code",
      "Evidence",
      "History",
      "Compare",
    ].map((tab) => [tab.toLowerCase(), () => button(tab).click()]),
    ["scenario", () => dialog("Scenario")],
    ["guide", () => dialog(/Guide/)],
    ["agent", () => fromMenu("Connect agent")],
    ["project-setup", () => fromMenu("Project setup")],
    [
      "architecture",
      () =>
        screen(
          "Architecture",
          page.getByText("No records or documents yet.", { exact: true }),
        ),
    ],
    [
      "code-graph",
      () =>
        screen(
          "Code graph",
          page.getByRole("heading", { name: "No code graph yet" }),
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
  // With a repeated stable call: a warning finding.
  await writeFile(
    typed,
    "op typed(value: Int) -> Bool;\nop read() -> Unit effects(remote.Store) stable;\nflow f(N: Nat) -> Unit effects(remote.Store) bound N <= 3 { for i in N { call read(); } }\n",
  );
  await app.close();
  app = await startStudio({ path: typed });
  await page.goto(app.url + "&view=editor");
  await expect(page.locator(".summary-strip")).toBeVisible();
  // The page's heading is the view's title; the file it edits heads the
  // editing area.
  await expect(
    page.getByRole("heading", { level: 1, name: "Design editor" }),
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
  // The summary counts every finding, warnings too, and opens the list of
  // just those.
  const summaryFindings = page
    .locator(".summary-strip button")
    .filter({ hasText: "Findings" });
  const counted = Number(await summaryFindings.locator("strong").innerText());
  if (counted < 1) throw Error(`Findings counted ${counted}, with a warning`);
  const search = page.getByLabel("Search findings");
  await search.fill("no matching finding");
  const findings = page.getByRole("region", { name: "Findings analysis" });
  await expect(findings.getByRole("status")).toHaveText(
    `Matching findings · 0 of ${counted}`,
  );
  await findings
    .getByRole("button", { name: "Clear all filters" })
    .press("Enter");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await expect(page.locator(".finding-card")).toHaveCount(counted);
  await search.fill("no matching finding");
  await expect(page.locator(".finding-card")).toHaveCount(0);
  await summaryFindings.press("Enter");
  await expect(
    page.getByRole("region", { name: "Findings analysis" }),
  ).toBeFocused();
  await expect(search).toHaveValue("");
  await expect(page.locator(".finding-card")).toHaveCount(counted);
  await page.setViewportSize(wide);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator(".cm-activeLine")).toContainText("Int");
    const audit = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    results.push({
      view: `typed-current-line-${width}`,
      violations: audit.violations,
    });
  }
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
