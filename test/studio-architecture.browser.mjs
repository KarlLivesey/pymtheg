// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.mjs";
import { browserEvidence } from "./browser-evidence.mjs";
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
  // A record is edited where it is shown: the full form is the view's one
  // primary button until a field changes, then saving is.
  const primary = page.locator(
      ".architecture-workspace .button.primary:visible",
    ),
    note = page.locator(".architecture-detail").getByLabel("What and why");
  await expect(primary).toHaveText(["All fields"]);
  await note.fill(
    "A power failure must not discard an acknowledged write, even mid-flush.",
  );
  await expect(primary).toHaveText(["Save planning record"]);
  await primary.click();
  await expect(
    page.getByText("Planning record saved in a new revision."),
  ).toBeVisible();
  await expect(note).toHaveValue(/even mid-flush\.$/);
  await expect(page.locator(".architecture-detail")).toContainText(
    "No supporting evidence recorded.",
  );
  await mkdir(browserEvidence("product-audit"), { recursive: true });
  await page.screenshot({
    path: browserEvidence("product-audit/planning-overview.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "All fields", exact: true }).click();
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
    await page.getByRole("button", { name: "All fields", exact: true }).click();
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
  // Saved and read back: the form shows it still requires its parts.
  await page.getByRole("button", { name: "All fields", exact: true }).click();
  await expect(
    form.getByLabel("Built only when all its parts are"),
  ).toBeChecked();
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await placed.getByRole("button", { name: "Keep accepted writes" }).click();
  await expect(
    page.getByRole("region", { name: "Place in the design" }),
  ).toContainText("Cart store");
  // In place, a record is as safe to edit as in the full form.
  const inPlace = page.locator(".record-quick-edit"),
    inPlaceSave = inPlace.getByRole("button", {
      name: "Save planning record",
      exact: true,
    }),
    heading = page.locator(".architecture-detail h2").first(),
    toCart = placed.getByRole("button", { name: /Cart store/ }),
    toFirst = placed.getByRole("button", { name: "Keep accepted writes" }),
    ends = (end) => (url) => new URL(url).pathname.endsWith(end),
    answered = (url) => (response) => ends(url)(response.url()),
    // Leaving a record with unsaved changes asks first.
    leaving = (accept) =>
      page
        .waitForEvent("dialog")
        .then((dialog) => (accept ? dialog.accept() : dialog.dismiss())),
    // Holds the page's requests to `end` until released.
    hold = async (end) => {
      let reached, release;
      const seen = new Promise((resolve) => (reached = resolve)),
        held = new Promise((resolve) => (release = resolve)),
        matches = (url) => ends(end)(url.href),
        handler = async (route) => {
          reached();
          await held;
          // The page may have dropped it meanwhile (a newer read).
          await route.continue().catch(() => {});
        };
      await page.route(matches, handler);
      return {
        seen,
        release: async () => {
          release();
          await page.unroute(matches, handler);
        },
      };
    };
  // A note over the limit is refused with its reason; the fields stay usable.
  await note.fill("x".repeat(100001));
  await inPlaceSave.click();
  await expect(inPlace.getByRole("alert")).toContainText("What and why:");
  // Another record: kept on this one when the user stays, discarded when
  // the user leaves (nothing is restored later).
  await note.fill("Unsaved note.");
  await Promise.all([leaving(false), toCart.click()]);
  await expect(note).toHaveValue("Unsaved note.");
  await Promise.all([leaving(true), toCart.click()]);
  await expect(heading).toHaveText("Cart store");
  await toFirst.click();
  await expect(note).toHaveValue(/even mid-flush\.$/);
  // Another tab changes the record while this edit is open: the save keeps
  // the revision the record was read at, so it is refused rather than
  // undoing that change.
  const reread = await hold("/architecture/record");
  await note.fill("Edited while another tab saves.");
  const other = await context.newPage();
  await other.goto(app.url + "&view=editor");
  await other
    .getByRole("button", { name: "Architecture", exact: true })
    .click();
  await other.getByLabel("Search architecture").fill("Keep accepted writes");
  await other
    .locator(".architecture-row")
    .filter({ hasText: "Keep accepted writes" })
    .click();
  await other.getByRole("button", { name: "All fields", exact: true }).click();
  const otherForm = other.getByRole("region", { name: "Planning record" });
  await otherForm
    .getByLabel("Status", { exact: true })
    .selectOption("reviewed");
  await otherForm
    .getByRole("button", { name: "Save planning record", exact: true })
    .click();
  await expect(otherForm).toHaveCount(0);
  await other.close();
  await Promise.race([
    reread.seen,
    page.getByText("Planning records changed elsewhere").waitFor(),
  ]);
  await inPlaceSave.click();
  await expect(inPlace.getByRole("alert")).toContainText(
    "changed since your edit began",
  );
  await reread.release();
  await inPlace
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  // Read again once nothing is changed: the other tab's status shows.
  await expect(page.locator(".architecture-detail")).toContainText("reviewed");
  // A revision before the current one is shown as it was, not edited.
  const revisionPicker = page.getByLabel("Stored revision"),
    currentRevision = await revisionPicker.inputValue();
  await page.getByLabel("Search architecture").fill("");
  await revisionPicker.selectOption({ index: 1 });
  await page
    .locator(".architecture-row")
    .filter({ hasText: "Keep accepted writes" })
    .first()
    .click();
  await expect(heading).toHaveText("Keep accepted writes");
  await expect(inPlace).toHaveCount(0);
  await revisionPicker.selectOption(currentRevision);
  await page
    .locator(".architecture-row")
    .filter({ hasText: "Keep accepted writes" })
    .first()
    .click();
  await expect(heading).toHaveText("Keep accepted writes");
  await expect(note).toBeVisible();
  // While a save runs, no other planning record can be begun; leaving and
  // coming back to edit again never loses the newer text to the first save.
  const firstSave = await hold("/architecture/plan");
  await note.fill("First save.");
  await inPlaceSave.click();
  await firstSave.seen;
  await expect(
    page.getByRole("button", { name: "Add planning record", exact: true }),
  ).toBeDisabled();
  await Promise.all([leaving(true), toCart.click()]);
  await expect(heading).toHaveText("Cart store");
  await toFirst.click();
  await expect(heading).toHaveText("Keep accepted writes");
  await note.fill("Newer text.");
  const firstSaved = page.waitForResponse(answered("/architecture/plan"));
  await firstSave.release();
  await firstSaved;
  // The newer edit began before that save: saving it is refused, its text kept.
  await inPlaceSave.click();
  await expect(inPlace.getByRole("alert")).toContainText(
    "changed since your edit began",
  );
  await expect(note).toHaveValue("Newer text.");
  await inPlace
    .getByRole("button", { name: "Discard changes", exact: true })
    .click();
  await expect(note).toHaveValue("First save.");
  // Another record opened while a save runs stays open when the save ends.
  const secondSave = await hold("/architecture/plan");
  await note.fill("Saved while another record opens.");
  await inPlaceSave.click();
  await secondSave.seen;
  const cartRead = await hold("/architecture/record");
  await Promise.all([leaving(true), toCart.click()]);
  await cartRead.seen;
  const secondSaved = page.waitForResponse(answered("/architecture/plan"));
  await secondSave.release();
  await secondSaved;
  await cartRead.release();
  await expect(heading).toHaveText("Cart store");
  await expect(inPlace.getByLabel("Short title")).toHaveValue("Cart store");
  // Two imported definitions may share an ID in different documents: each
  // is edited as itself.
  const twin = (title, detail) =>
    JSON.stringify({
      schema: "pymtheg.plan/v1",
      items: [
        {
          id: "R9",
          kind: "requirement",
          title,
          owner: "storage",
          status: "proposed",
          detail,
          acceptance: "",
          evidence: "",
          evidenceRevision: "",
          links: [],
        },
      ],
    });
  await page
    .getByRole("button", { name: "Import documents", exact: true })
    .click();
  await page.getByLabel("Architecture files", { exact: true }).setInputFiles([
    {
      name: "alpha.json",
      mimeType: "application/json",
      buffer: Buffer.from(twin("Alpha twin", "Alpha note.")),
    },
    {
      name: "beta.json",
      mimeType: "application/json",
      buffer: Buffer.from(twin("Beta twin", "Beta note.")),
    },
  ]);
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Save reviewed import", exact: true })
    .click();
  const search = page.getByLabel("Search architecture"),
    row = (title) =>
      page.locator(".architecture-row").filter({ hasText: title }).first();
  await search.fill("twin");
  await row("Alpha twin").click();
  await expect(heading).toHaveText("Alpha twin");
  await note.fill("Edited alpha.");
  await Promise.all([leaving(true), row("Beta twin").click()]);
  await expect(heading).toHaveText("Beta twin");
  await expect(note).toHaveValue("Beta note.");
  await expect(inPlaceSave).toBeDisabled();
  console.log(
    "Architecture GUI: create/edit a requirement, retain revisions, compare a status change, search document contents and reload persisted data, a part-of record with a location, a code connection and requires parts; accessibility passed.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
