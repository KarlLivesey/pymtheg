// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
// Browser readiness and intercepted request completion determine ordering; no startup sleeps.
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { wcag } from "./accessibility.ts";
import * as edits from "../dist/architecture/edits.js";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { architectureHead } from "../dist/architecture/access.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import {
  addAndGoOn,
  connectWith,
  draftInForm,
  sayOf,
} from "./browser-new-record.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openChanges } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-architecture-ui-"));
let app, browser;
try {
  // One checked component, for a source link added and removed again.
  await writeFile(
    join(root, "pay.pym"),
    "type Order = { amount: Nat };\nflow charge(order: Order) -> Bool { return order.amount > 0; }\n",
  );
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
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  // An empty workspace can start with a design document.
  await page.getByRole("button", { name: "Add documents" }).click();
  await page.getByRole("button", { name: "Write one instead" }).click();
  await page.getByLabel("What is it about?").fill("Storage");
  await page.getByLabel("What is it about?").press("Enter");
  // The form takes focus, so it is in view wherever the page was scrolled.
  await expect(page.getByLabel("Document path")).toBeFocused();
  await page.getByLabel("Document path").fill("design/storage.md");
  await page
    .getByLabel("Document text")
    .fill("# Storage\n\nWrites are acknowledged after fsync.\n");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("design/storage.md is saved.")).toBeVisible();
  // Whoever saved it reads on in it, and writes on in its place.
  const reader = page.getByRole("region", { name: "Retained document" }),
    written = page.getByLabel("Document text"),
    edit = page.getByRole("button", { name: "Edit", exact: true }),
    leave = page.getByRole("button", { name: "Cancel", exact: true }),
    recovered = page.getByRole("region", { name: "What you wrote" });
  await expect(reader).toContainText("Writes are acknowledged after fsync.");
  await edit.click();
  await expect(written).toBeFocused();
  // With nothing changed there is nothing to save, and nothing to recover.
  await written.press("Control+s");
  await leave.click();
  await expect(edit).toBeFocused();
  await expect(recovered).toHaveCount(0);
  const hold = async (url) => {
    let sent, letGo;
    const isSent = new Promise((resolve) => (sent = resolve)),
      mayAnswer = new Promise((resolve) => (letGo = resolve));
    await page.route(
      url,
      async (route) => {
        sent();
        await mayAnswer;
        await route.continue();
      },
      { times: 1 },
    );
    return { isSent, letGo };
  };
  // What was changed is kept when it is left, and saved with a key.
  await edit.click();
  await written.fill("# Storage\n\nWrites are acknowledged after sync.\n");
  await leave.click();
  await expect(recovered).toBeVisible();
  // Thrown away it can be taken back, as it was.
  await recovered.getByRole("button", { name: "Discard" }).click();
  await expect(recovered).toHaveCount(0);
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(recovered).toContainText("What you wrote is kept.");
  // What is thrown away is that, and nothing that was written since.
  const thrown = await hold("**/api/architecture/draft");
  await recovered.getByRole("button", { name: "Discard" }).click();
  await thrown.isSent;
  await edit.click();
  await written.fill("# Storage\n\nWrites are acknowledged after sync.\n");
  await leave.click();
  thrown.letGo();
  await expect(page.getByText(/^Thrown away/)).toBeVisible();
  await expect(recovered).toContainText("What you wrote is kept.");
  // In the plan it is only in the way of a new record, which says so.
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(recovered).toHaveCount(0);
  await page
    .getByRole("button", { name: /^(New record|Write the first record)$/ })
    .first()
    .click();
  await expect(page.getByRole("region", { name: "Notices" })).toContainText(
    "First go on with what you wrote on “Storage”, or discard",
  );
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await page.getByRole("button", { name: "Go on with it" }).click();
  await expect(written).toHaveValue(/after sync/);
  await written.press("Control+s");
  await expect(reader).toContainText("Writes are acknowledged after sync.");
  await expect(recovered).toHaveCount(0);
  // What is written while the answer is on its way stays to be saved.
  const keep = page.getByRole("button", { name: "Save", exact: true });
  const first = await hold("**/api/architecture/document");
  await edit.click();
  await written.press("End");
  await written.pressSequentially(" first");
  await written.press("Control+s");
  await first.isSent;
  await written.pressSequentially(" second");
  await expect(keep).toBeDisabled();
  first.letGo();
  await expect(keep).toBeEnabled();
  await expect(written).toBeFocused();
  await expect(written).toHaveValue(/ first second/);
  await written.press("Control+s");
  await expect(written).toHaveCount(0);
  await expect(reader).toContainText("first second");
  // Chosen after another's change, it is a change of what that one saved:
  // with nothing of one's own there is nothing to save.
  const changedElsewhere = async (text) => {
    const { index } = await queries.architectureOverview(
      app.service.architecture,
    );
    await edits.editArchitectureDocument(
      app.service.architecture,
      index.id,
      "design/storage.md",
      text,
      "Other editor",
      new AbortController().signal,
      false,
      undefined,
      "Test",
    );
  };
  await edit.click();
  const before = await written.inputValue();
  await written.fill("# Storage\n\nMine.\n");
  await changedElsewhere("# Storage\n\nTheirs.\n");
  await keep.click();
  // It is said in one place, with the lines that they changed.
  const asked = page.getByRole("alert", { name: "Changed by somebody else" });
  await expect(asked).toContainText("+ Theirs.");
  await expect(page.locator(".notice.danger")).toHaveCount(0);
  // On a phone every control can be reached.
  const wide = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await leave.click({ trial: true });
  await page.setViewportSize(wide);
  await asked.getByRole("button", { name: "Take theirs" }).click();
  await expect(written).toHaveValue("# Storage\n\nTheirs.\n");
  await expect(keep).toHaveAttribute("title", "Nothing is changed yet");
  const undo = page.getByRole("button", { name: /^Undo/ });
  await undo.click();
  await expect(written).toHaveValue("# Storage\n\nMine.\n");
  await expect(written).toBeFocused();
  // With the first key after it the way back goes: it would take that along.
  await changedElsewhere("# Storage\r\n\r\nTheirs\nagain.\r\nLast");
  await keep.click();
  await asked.getByRole("button", { name: "Take theirs" }).click();
  await expect(undo).toBeVisible();
  // Also when all of it was written over, and that was taken back.
  await written.press("ControlOrMeta+a");
  await written.pressSequentially("x");
  await written.press("ControlOrMeta+z");
  await expect(written).toHaveValue("# Storage\n\nTheirs\nagain.\nLast");
  // Each line keeps its own, also with two places changed.
  await written.fill("# Storage\n\nTheirs\n\nagain.\nLast!");
  await expect(undo).toHaveCount(0);
  // Its lines go on ending as they did, though a field knows one ending only.
  const kept = async () => {
    const sent = page.waitForRequest("**/api/architecture/document");
    await keep.click();
    return (await sent).postDataJSON().text;
  };
  assert.equal(await kept(), "# Storage\r\n\r\nTheirs\n\nagain.\r\nLast!");
  await expect(written).toHaveCount(0);
  // Also where one goes on with one's own after somebody saved it with others.
  await edit.click();
  await written.fill("# Storage\n\nTheirs\n\nagain.\nMine");
  await changedElsewhere("# Storage\n\nTheirs\n\nagain.\nLast?");
  await keep.click();
  await asked.getByRole("button", { name: "Go on with mine" }).click();
  await written.press("ControlOrMeta+End");
  await written.pressSequentially("!");
  assert.equal(await kept(), "# Storage\r\n\r\nTheirs\n\nagain.\r\nMine!");
  await expect(written).toHaveCount(0);
  await edit.click();
  await written.fill(before);
  await keep.click();
  await expect(reader).toContainText("first second");
  // A new one at the path of this: it stays new, and needs its own.
  await page.getByRole("button", { name: "Add documents" }).click();
  await page.getByRole("button", { name: "Write one instead" }).click();
  await page.getByLabel("What is it about?").fill("Limits");
  await page.getByLabel("What is it about?").press("Enter");
  const where = page.getByLabel("Document path");
  await where.fill("design/storage.md");
  await written.fill("# Limits\n\nTen a second.\n");
  await written.press("Control+s");
  await expect(
    page.getByText("A document already exists at this path."),
  ).toBeVisible();
  await where.fill("design/limits.md");
  // Whoever opens another while the answer is on its way stays with that.
  const second = await hold("**/api/architecture/document");
  await written.press("Control+s");
  await second.isSent;
  await expect(where).toHaveAttribute("readonly");
  const rows = page.locator(".document-row");
  await rows.filter({ hasText: "design/storage.md" }).click();
  await expect(reader).toContainText("first second");
  // Nothing else is begun or thrown away before it is known.
  await expect(edit).toHaveAttribute("title", "Saving…");
  await expect(page.getByRole("button", { name: "Discard" })).toBeDisabled();
  second.letGo();
  await expect(rows.filter({ hasText: "design/limits.md" })).toBeVisible();
  await expect(recovered).toHaveCount(0);
  await expect(reader).toContainText("first second");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await (
    await addAndGoOn(page, "Keep accepted writes")
  ).fill("A power failure must not discard an acknowledged write.");
  await page.keyboard.press("Enter");
  await sayOf(
    page,
    "Say when it is done",
    "when it is done",
    "Restart and read the same value.",
  );
  const form = page.getByRole("region", { name: "Planning record" });
  // One row holds the views of the plan and the filter by kind, with how
  // many records there are of each.
  await expect(
    page.getByRole("group", { name: "Views of the plan" }).getByRole("button"),
  ).toHaveText(["List", "Map", "Versions", "Talk"]);
  await page.getByRole("button", { name: /^Filters/ }).click();
  const kinds = page.getByLabel("Record type");
  await expect(kinds.locator('option[value="requirement"]')).toHaveText(
    "requirement (1)",
  );
  await kinds.selectOption("requirement");
  await page.getByLabel("Record status").selectOption("proposed");
  await page.keyboard.press("Escape");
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
  // Each part is edited in its place, and nothing leads to a form.
  await expect(
    page.getByRole("button", { name: "Change title", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Edit planning record" }),
  ).toHaveCount(0);
  await mkdir(browserEvidence("product-audit"), { recursive: true });
  await page.screenshot({
    path: browserEvidence("product-audit/planning-overview.png"),
    fullPage: true,
  });
  // A record saved without an ID got the first readable one.
  await expect(page).toHaveURL(/record=plan(:|%3A)R1/);
  // The form of a draft that came back: Save and Cancel are with the title, in
  // view when it opens at
  // desktop, phone width and 200% zoom (720×450); the page never scrolls
  // sideways; and a refused save says why beside them until the input that
  // caused it changes.
  const save = form.getByRole("button", {
      name: "Save planning record",
      exact: true,
    }),
    owner = form.getByLabel("Owner or team"),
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
    await draftInForm(page, app.service, "R1");
    if (width !== 320) await expect(save).toBeInViewport({ ratio: 1 });
    if (width <= 390) expect(await sideways()).toBeLessThanOrEqual(0);
    if (width !== 390 && width !== 1500) continue;
    await page.route(
      "**/api/architecture/plan",
      (route) => route.fulfill({ status: 500, json: { error: "No room." } }),
      { times: 1 },
    );
    await owner.fill("nobody");
    await save.click();
    const refused = form.locator(".plan-editor-head").getByRole("alert");
    await expect(refused).toContainText("No room.");
    await expect(refused).toBeInViewport({ ratio: 1 });
    await owner.fill("storage");
    await expect(refused).toHaveCount(0);
  }
  await form.getByLabel("Status", { exact: true }).selectOption("accepted");
  await save.click();
  await expect(form).toHaveCount(0);
  await openChanges(page);
  await page.getByRole("link", { name: /Keep accepted writes/ }).click();
  await expect(
    page.getByRole("complementary", { name: "Keep accepted writes" }),
  ).toContainText("Changed");
  // The ID of a version stays reachable from the keyboard.
  await page.getByRole("button", { name: "More", exact: true }).press("Enter");
  await page
    .getByRole("menuitem", { name: "Copy the ID of this version" })
    .press("Enter");
  await expect(page.getByText(/The ID of this version is/)).toBeVisible();
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await page.getByLabel("Search architecture").fill("power failure");
  await expect(page.locator(".architecture-row")).toContainText(
    "power failure",
  );
  const audit = await new AxeBuilder({ page }).withTags(wcag).analyze();
  if (audit.violations.length) throw Error(JSON.stringify(audit.violations));
  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: "Documents", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(
    page.locator(".plan-row").filter({ hasText: "Keep accepted writes" }),
  ).toBeVisible();
  // A record's place in the design: part of another, a planned location and
  // a code connection kind; the stored record shows them and its parent lists it.
  // All of it is said on its own page, each where it will stand.
  const onPage = page.locator(".architecture-detail"),
    addTo = async (what) => {
      await onPage.getByRole("button", { name: "Add to this record" }).click();
      await onPage.getByRole("menuitem", { name: what }).click();
    },
    kindOf = onPage.getByLabel("Kind", { exact: true });
  await (await addAndGoOn(page, "Cart store")).press("Escape");
  // A code kind keeps only design statuses; built comes from code links.
  await kindOf.selectOption("function");
  await expect(page.getByText(/^Changed the kind of /)).toBeVisible();
  const statuses = onPage.getByRole("menuitemradio");
  await onPage.getByRole("button", { name: "Change status" }).click();
  await expect(statuses).toHaveText(["proposed", "accepted", "superseded"]);
  await expect(statuses.and(page.locator("[aria-checked=true]"))).toHaveText([
    "proposed",
  ]);
  await page.keyboard.press("Escape");
  await kindOf.selectOption("data-store");
  await expect(kindOf).toHaveValue("data-store");
  await onPage.getByRole("button", { name: "Change status" }).click();
  await expect(statuses).not.toHaveCount(3);
  // Each is seen from its first letter to its end: a press on its middle goes
  // well too where the panel cuts off the words.
  const cutOff = () =>
    statuses.evaluateAll((choices) =>
      choices
        .filter((choice) => {
          const { left, right, top, bottom } = choice.getBoundingClientRect();
          return [left + 3, right - 3].some(
            (x) =>
              !choice.contains(
                document.elementFromPoint(x, (top + bottom) / 2),
              ),
          );
        })
        .map((choice) => choice.textContent),
    );
  assert.deepEqual(await cutOff(), [], "choices of status that are cut off");
  await page.keyboard.press("Escape");
  // Opened before its state is read, it grows with what that adds.
  const lists = "**/api/architecture/plan-list?*",
    listed = Promise.withResolvers();
  await page.route(lists, async (route) => {
    const response = await route.fetch(),
      json = await response.json();
    for (const row of json.items) row.status = "planned";
    await listed.promise;
    await route.fulfill({ response, json });
  });
  await page.reload();
  await onPage.getByRole("button", { name: "Change status" }).click();
  await expect(statuses.first()).toBeVisible();
  listed.resolve();
  await expect(onPage.getByRole("menu")).toContainText("Shown as planned");
  assert.deepEqual(await cutOff(), [], "cut off once it is wider");
  await page.unroute(lists);
  await page.keyboard.press("Escape");
  await expect(statuses).toHaveCount(0);
  await page.reload();
  // One near the foot opens where there is room, or scrolls: its last action
  // is seen once the keys come to it.
  const size = page.viewportSize();
  for (const height of [900, 470]) {
    await page.setViewportSize({ ...size, height });
    const adds = onPage.getByRole("button", { name: "Add to this record" });
    await adds.scrollIntoViewIfNeeded();
    await adds.click();
    const menu = onPage.getByRole("menu", { name: "Add to this record" });
    await expect(menu).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("ArrowUp");
    await expect(menu.getByRole("menuitem").last()).toBeFocused();
    await expect(menu.getByRole("menuitem").last()).toBeInViewport({
      ratio: 1,
    });
    await page.keyboard.press("Escape");
  }
  await page.setViewportSize(size);
  await addTo("What it is part of");
  const partOf = onPage.getByLabel("What it is part of", { exact: true });
  await expect(partOf).toBeFocused();
  await partOf.press("Escape");
  await expect(
    onPage.getByRole("button", { name: "Add to this record" }),
  ).toBeFocused();
  await addTo("What it is part of");
  // It is no part of itself.
  await partOf.fill("Cart store");
  await expect(onPage).toContainText("No record is called “Cart store”.");
  await expect(onPage.getByRole("option", { name: /Cart store/ })).toHaveCount(
    0,
  );
  await partOf.fill("accepted writes");
  await onPage.getByRole("option", { name: /Keep accepted writes/ }).click();
  await addTo("Where its code will be");
  await onPage.getByLabel("its file or folder").fill("src/cart.ts");
  await onPage.getByLabel("its file or folder").press("Enter");
  await addTo("Who does it");
  await onPage.getByLabel("owner", { exact: true }).fill("storage");
  await onPage.getByLabel("owner", { exact: true }).press("Enter");
  await expect(page.getByText(/^Changed the owner of /)).toBeVisible();
  await (await connectWith(page, "Keep accepted writes", "calls"))
    .getByRole("button", { name: /Keep accepted writes \(requirement\)/ })
    .click();
  await expect(page.getByText(/^Now R2 calls /)).toBeVisible();
  const openCartStore = async () => {
    await page.getByLabel("Search architecture").fill("Cart store");
    await page.locator(".plan-row").filter({ hasText: "Cart store" }).click();
  };
  await openCartStore();
  const placed = page.locator(".inspector-facts:not(.inspector-state)");
  await expect(placed).toContainText(/Part of.*Keep accepted writes/);
  await expect(
    page.getByRole("region", { name: "Code", exact: true }),
  ).toContainText("src/cart.ts");
  await expect(page.locator(".architecture-detail")).toContainText("calls");
  // How its parts count is said where they stand, and taken back there.
  await onPage
    .locator("[data-field=parent]")
    .getByRole("button", { name: /Keep accepted writes/ })
    .click();
  const countsParts = onPage.getByLabel("Built only when all its parts are");
  await countsParts.check();
  await expect(countsParts).toBeChecked();
  await expect(page.getByText(/^Changed the rule of R1/)).toBeVisible();
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(countsParts).not.toBeChecked();
  await openCartStore();
  // A change that was not saved comes back across a reload, with what the page
  // kept, and saves.
  const editRecord = () => draftInForm(page, app.service, "R2"),
    addRecord = page.getByRole("button", {
      name: "New record",
      exact: true,
    }),
    restore = page.getByRole("button", {
      name: "Go on with it",
      exact: true,
    });
  await editRecord();
  await expect(owner).toHaveValue("storage");
  await owner.fill("stock");
  await expect(save).toBeEnabled();
  await expect(page.getByText("Draft kept")).toBeVisible();
  await page.reload();
  await restore.click();
  await expect(owner).toHaveValue("stock");
  // From the save until the saved record is shown, the one before it is not
  // offered for an edit, however long its draft takes to clear and the new
  // version to be read. Chosen in the list meanwhile, it opens as saved.
  const holds = (what) => {
    let letGo;
    const held = new Promise((resolve) => (letGo = resolve));
    return page
      .route(what, async (route) => {
        await held;
        await route.continue();
      })
      .then(() => letGo);
  };
  const clear = await holds("**/api/architecture/draft"),
    read = await holds(/api\/architecture\?summary=1/);
  await save.click();
  await expect(form).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Change title", exact: true }),
  ).toHaveCount(0);
  clear();
  const versions = new Set();
  page.on("request", (request) => {
    const { pathname, searchParams } = new URL(request.url());
    if (
      pathname === "/api/architecture/record" &&
      searchParams.get("id") === "plan:R2"
    )
      versions.add(searchParams.get("revision"));
  });
  await page.locator(".plan-row").filter({ hasText: "Cart store" }).click();
  read();
  await expect(onPage.locator('[data-field="owner"]')).toContainText("stock");
  assert.deepEqual(
    [...versions],
    [await architectureHead(app.service.architecture)],
  );
  await expect(restore).toHaveCount(0);
  await expect(addRecord).toBeEnabled();
  // A part of a design is found by the same words, and can be taken back.
  await (await connectWith(page, "charge"))
    .getByRole("group", { name: "Parts of designs" })
    .getByRole("button", { name: "charge", exact: true })
    .click();
  await expect(page.getByText(/^Now R2 needs “charge”/)).toBeVisible();
  const takeOff = onPage.getByRole("button", {
    name: "Take off: needs charge",
  });
  await expect(takeOff).toBeVisible();
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(takeOff).toHaveCount(0);
  // A resolved conflict compares with the stored version it continues from:
  // back to the starting title is a change against another editor's title,
  // and taking the stored version is none.
  await editRecord();
  const recordId = new URLSearchParams(new URL(page.url()).hash.slice(1))
      .get("record")
      .replace("plan:", ""),
    signal = new AbortController().signal,
    title = form.getByLabel("Short title"),
    stored = async () => {
      const head = await architectureHead(app.service.architecture),
        { entity, data } = await queries.architectureRecord(
          app.service.architecture,
          head,
          "plan:" + recordId,
        );
      return { head, document: entity.document, data };
    },
    otherEditor = async (change) => {
      const { head, document, data } = await stored();
      await studio.savePlanItem(
        app.service,
        head,
        { ...data, ...change },
        "Other editor",
        signal,
        { document, originalId: recordId },
      );
    },
    resolveConflict = async (choice) => {
      await save.click();
      await form
        .getByRole("button", { name: "Review current version", exact: true })
        .click();
      await form.getByRole("button", { name: choice, exact: true }).click();
    };
  await title.fill("Cart B");
  await otherEditor({ title: "Cart C" });
  await resolveConflict("Continue with my draft");
  await title.fill("Cart store");
  await expect(save).toBeEnabled();
  await save.click();
  await expect(form).toHaveCount(0);
  assert.equal((await stored()).data.title, "Cart store");
  await editRecord();
  await title.fill("Cart E");
  await otherEditor({ detail: "Changed by another editor." });
  await resolveConflict("Continue with stored version");
  await expect(form.getByLabel("What and why")).toHaveValue(
    "Changed by another editor.",
  );
  await expect(save).toBeDisabled();
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(restore).toHaveCount(0);
  await placed.getByRole("button", { name: "Keep accepted writes" }).click();
  await expect(page.getByRole("region", { name: "Parts" })).toContainText(
    "Cart store",
  );
  // Refused for what it says itself: that is read, corrected and saved.
  await edits.editArchitectureDocument(
    app.service.architecture,
    await architectureHead(app.service.architecture),
    "design/small.json",
    JSON.stringify({
      schema: "pymtheg.plan/v1",
      items: ["S1", "S2"].map((id) => ({ ...newPlanItem(id), title: id })),
    }),
    "Two records in a document",
    signal,
    true,
    undefined,
    "Test",
  );
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await page.getByText(/own files \(/).click();
  await page.getByRole("button", { name: "design/small.json" }).click();
  await edit.click();
  const two = await written.inputValue();
  await written.fill(two.replace('"id":"S2"', '"id":"S1"'));
  await keep.click();
  await expect(page.locator(".notice.danger")).toContainText(
    "The ID S1 is already used",
  );
  await expect(asked).toHaveCount(0);
  await written.fill(two.replace('"id":"S2"', '"id":"S3"'));
  await keep.click();
  await expect(written).toHaveCount(0);
  console.log(
    "Architecture GUI: create/edit a requirement, retain revisions, compare a status change, search document contents and reload persisted data, a part-of record with a location, a code connection and requires parts; a value-equal change is no edit; accessibility passed.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
