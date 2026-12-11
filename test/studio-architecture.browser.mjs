// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
// Browser readiness and intercepted request completion determine ordering; no startup sleeps.
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { startStudio } from "../dist/studio/server.js";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-architecture-ui-"));
let app, browser;
try {
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
      viewport: { width: 1500, height: 1050 },
    }),
    page = await context.newPage();
  await page.goto(app.url + "&view=editor");
  await page.getByRole("button", { name: "Architecture", exact: true }).click();
  // An empty workspace can start with a design document.
  await page.getByRole("button", { name: "Add document", exact: true }).click();
  // The form takes focus, so it is in view wherever the page was scrolled.
  await expect(page.getByLabel("Document path")).toBeFocused();
  await page.getByLabel("Document path").fill("design/storage.md");
  await page
    .getByLabel("Decision or document text")
    .fill("# Storage\n\nWrites are acknowledged after fsync.\n");
  await page
    .getByRole("button", { name: "Save new architecture revision" })
    .click();
  await expect(
    page.getByText("Saved a new architecture revision."),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Add planning record", exact: true })
    .click();
  const form = page.getByRole("region", { name: "Planning record" });
  await form.getByLabel("Short title").fill("Keep accepted writes");
  await form.getByLabel("Owner or team").fill("storage");
  await form
    .getByLabel("What and why")
    .fill("A power failure must not discard an acknowledged write.");
  await form
    .getByLabel("How will we know it is done?")
    .fill("Restart and read the same value.");
  await form
    .getByRole("button", { name: "Save planning record", exact: true })
    .click();
  await expect(form).toHaveCount(0);
  const planning = page.getByRole("region", { name: "Planning overview" });
  await expect(planning).toContainText("1 planning record");
  // The records by kind sit in the views' row: one row of toggles under the
  // top bar, the kind one click away.
  const views = page.getByRole("navigation", { name: "Architecture views" });
  await expect(views.getByRole("button")).toHaveText([
    "Design records",
    "Documents and decisions",
    "Revision changes",
    "Needs attention",
    "Plan versions",
    "1 Requirement",
  ]);
  await views
    .getByRole("button", { name: "1 Requirement", exact: true })
    .click();
  await expect(
    views.getByRole("button", { name: "1 Requirement", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByLabel("Record status").selectOption("proposed");
  // The records are a list, each record one item of it.
  await page
    .getByRole("list", { name: "Design records" })
    .getByRole("listitem")
    .filter({ hasText: "Keep accepted writes" })
    .getByRole("button")
    .click();
  await expect(page.locator(".architecture-detail")).toContainText(
    "Restart and read the same value.",
  );
  // A record opens in its form, idle until edited: saving is the view's
  // one primary action, and Edit is not a separate step.
  await expect(
    page.locator(".architecture-workspace .button.primary:visible"),
  ).toHaveText(["Save planning record"]);
  await expect(
    form.getByRole("button", { name: "Save planning record", exact: true }),
  ).toBeDisabled();
  await expect(page.locator(".architecture-detail")).toContainText(
    "No supporting evidence recorded.",
  );
  await mkdir(browserEvidence("product-audit"), { recursive: true });
  await page.screenshot({
    path: browserEvidence("product-audit/planning-overview.png"),
    fullPage: true,
  });
  // A record saved without an ID got the first readable one.
  await expect(form.getByLabel("Record ID")).toHaveValue("R1");
  // Save and Cancel are with the title, in view when the form opens at
  // desktop, phone width and 200% zoom (720×450); the page never scrolls
  // sideways; and a refused save says why beside them until the input that
  // caused it changes.
  const save = form.getByRole("button", {
      name: "Save planning record",
      exact: true,
    }),
    link = form.getByLabel("Planning record or document"),
    sideways = () =>
      page.evaluate(() =>
        Math.max(
          ...[
            document.scrollingElement,
            document.querySelector(".main-workspace"),
          ].map((e) => e.scrollWidth - e.clientWidth),
        ),
      );
  for (const [width, height] of [
    [390, 844],
    [720, 450],
    [320, 700],
    [1500, 1050],
  ]) {
    await page.setViewportSize({ width, height });
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await page
      .getByRole("button", { name: "Edit planning record", exact: true })
      .click();
    if (width !== 320) await expect(save).toBeInViewport({ ratio: 1 });
    if (width <= 390) expect(await sideways()).toBeLessThanOrEqual(0);
    if (width !== 390 && width !== 1500) continue;
    await link.fill("R404");
    await save.click();
    const refused = form.locator(".plan-editor-head").getByRole("alert");
    await expect(refused).toContainText("unfinished link");
    await expect(refused).toBeInViewport({ ratio: 1 });
    await link.fill("");
    await expect(refused).toHaveCount(0);
  }
  await form.getByLabel("Status", { exact: true }).selectOption("accepted");
  await save.click();
  await expect(form).toHaveCount(0);
  await page
    .getByRole("button", { name: "Revision changes", exact: true })
    .click();
  await page.getByLabel("Compare with").selectOption({ index: 1 });
  await expect(page.locator(".architecture-changes")).toContainText(
    "1 record changed",
  );
  // The comparison says what it cannot show; the revision's ID stays
  // reachable from the keyboard, named in full on its copy button.
  await expect(
    page.getByText(
      "Shows stored contracts; it cannot show that the implementation changed.",
      { exact: true },
    ),
  ).toBeVisible();
  const copyId = page.getByRole("button", {
    name: /^Copy revision ID [0-9a-f]{12,}$/,
  });
  await copyId.focus();
  await expect(copyId).toBeFocused();
  await page
    .getByRole("button", { name: "Documents and decisions", exact: true })
    .click();
  await page.getByLabel("Search architecture").fill("power failure");
  await expect(page.locator(".architecture-row")).toContainText(
    "power failure",
  );
  const audit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  if (audit.violations.length) throw Error(JSON.stringify(audit.violations));
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Architecture workspace", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .locator(".architecture-row")
      .filter({ hasText: "Keep accepted writes" }),
  ).toBeVisible();
  // A record's place in the design: part of another, a planned location and
  // a code connection kind; the stored record shows them and its parent lists it.
  await page
    .getByRole("button", { name: "Add planning record", exact: true })
    .click();
  // A code kind keeps only design statuses; built comes from code links.
  await form.getByLabel("Kind").selectOption("function");
  await expect(
    form.getByLabel("Status", { exact: true }).locator("option"),
  ).toHaveText(["proposed", "accepted", "superseded"]);
  await form.getByLabel("Kind").selectOption("data-store");
  await form.getByLabel("Short title").fill("Cart store");
  await form.getByLabel("Owner or team").fill("storage");
  await form.getByLabel("Part of").fill("accepted writes");
  await form
    .getByRole("button", { name: /Keep accepted writes \(requirement\)/ })
    .click();
  await form.getByLabel("Location path").fill("src/cart.ts");
  await form.getByLabel("Built only when all its parts are").check();
  await form.getByLabel("Relationship").selectOption("calls");
  await form
    .getByLabel("Planning record or document")
    .fill("Keep accepted writes");
  await form.getByRole("button", { name: "Add link", exact: true }).click();
  await form
    .getByRole("button", { name: "Save planning record", exact: true })
    .click();
  await expect(form).toHaveCount(0);
  await page.getByLabel("Search architecture").fill("Cart store");
  await page
    .locator(".architecture-row")
    .filter({ hasText: "Cart store" })
    .click();
  const placed = page.getByRole("region", { name: "Place in the design" });
  await expect(placed).toContainText("Part of: Keep accepted writes");
  await expect(placed).toContainText("src/cart.ts");
  await expect(page.locator(".architecture-detail")).toContainText("calls");
  // Saved, then opened again: its form still requires its parts.
  await expect(
    form.getByLabel("Built only when all its parts are"),
  ).toBeChecked();
  // A refresh that leaves the record as saved is no edit: the form stays
  // idle, with nothing to save.
  await form
    .getByRole("button", { name: "Refresh checked components", exact: true })
    .click();
  await expect(form.getByText("Checking saved source…")).toHaveCount(0);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
  await expect(save).toBeDisabled();
  // A link added while its target is still being looked up, then another
  // record opened: the edit started the session, so the form keeps its
  // record and the link, above the views and not in the other record's pane.
  let release;
  const held = new Promise((done) => (release = done));
  await page.route(/\/api\/architecture\/resolve\?/, async (route) => {
    await held;
    await route.continue();
  });
  await form.getByLabel("Relationship").selectOption("depends-on");
  await form
    .getByLabel("Planning record or document")
    .fill("Keep accepted writes");
  await form.getByRole("button", { name: "Add link", exact: true }).click();
  await placed.getByRole("button", { name: "Keep accepted writes" }).click();
  await expect(
    page.getByRole("region", { name: "Place in the design" }),
  ).toContainText("Cart store");
  await expect(
    page.locator(".architecture-detail").getByRole("region", {
      name: "Planning record",
    }),
  ).toHaveCount(0);
  release();
  await expect(form).toContainText("depends-on · Keep accepted writes");
  await expect(form.getByLabel("Short title")).toHaveValue("Cart store");
  await expect(save).toBeEnabled();
  console.log(
    "Architecture GUI: create/edit a requirement, retain revisions, compare a status change, search document contents and reload persisted data, a part-of record with a location, a code connection and requires parts; accessibility passed.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
