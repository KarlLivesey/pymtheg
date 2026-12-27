// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
// Browser readiness and intercepted request completion determine ordering; no startup sleeps.
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { architectureHead } from "../dist/architecture/access.js";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  answerQuestion,
  askQuestion,
  writeToQuestion,
} from "../dist/architecture/questions-change.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import {
  discardDrafts,
  draftOf,
} from "../dist/architecture/questions-drafts.js";
import { askSchema } from "../dist/architecture/question.js";
import { readQuestion } from "../dist/architecture/questions-read.js";
import { lookedAt } from "../dist/architecture/questions-seen.js";
import { openHistory } from "./studio-places.ts";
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
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: "New record", exact: true }).click();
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
  // Editing is the record's main action: the view's one primary button.
  await expect(
    page.locator(".architecture-workspace .button.primary:visible"),
  ).toHaveAccessibleName("Edit planning record");
  await expect(page.locator(".architecture-detail")).toContainText(
    /Not said yet: [^.]*evidence/,
  );
  await mkdir(browserEvidence("product-audit"), { recursive: true });
  await page.screenshot({
    path: browserEvidence("product-audit/planning-overview.png"),
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Edit planning record", exact: true })
    .click();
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
  await openHistory(page);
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
  await page.getByRole("link", { name: "Documents", exact: true }).click();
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
    page.getByRole("heading", { level: 1, name: "Documents", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(
    page.locator(".plan-row").filter({ hasText: "Keep accepted writes" }),
  ).toBeVisible();
  // A record's place in the design: part of another, a planned location and
  // a code connection kind; the stored record shows them and its parent lists it.
  await page.getByRole("button", { name: "New record", exact: true }).click();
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
  // Save is pressed before the server has said which record is meant: it waits
  // for the link and saves the record with it.
  const lookup = /architecture\/resolve/;
  let answer;
  const pressed = new Promise((resolve) => (answer = resolve));
  await page.route(lookup, async (route) => {
    await pressed;
    await route.continue();
  });
  await form.getByRole("button", { name: "Add link", exact: true }).click();
  await form
    .getByRole("button", { name: "Save planning record", exact: true })
    .click();
  await expect(
    form.getByRole("button", { name: "Saving record…", exact: true }),
  ).toBeDisabled();
  answer();
  await expect(form).toHaveCount(0);
  const openCartStore = async () => {
    await page.getByLabel("Search architecture").fill("Cart store");
    await page.locator(".plan-row").filter({ hasText: "Cart store" }).click();
  };
  await openCartStore();
  const placed = page.locator(".inspector-facts");
  await expect(placed).toContainText(/Part of.*Keep accepted writes/);
  await expect(placed).toContainText("src/cart.ts");
  await expect(page.locator(".architecture-detail")).toContainText("calls");
  // Saved and read back: the form shows it still requires its parts.
  const editRecord = () =>
      page
        .getByRole("button", { name: "Edit planning record", exact: true })
        .click(),
    requiresParts = form.getByLabel("Built only when all its parts are"),
    addRecord = page.getByRole("button", {
      name: "New record",
      exact: true,
    }),
    restore = page.getByRole("button", {
      name: "Restore architecture draft",
      exact: true,
    });
  await editRecord();
  await expect(requiresParts).toBeChecked();
  // A change that leaves the record as saved is no edit: a refresh with no
  // source links leaves nothing to save and no draft after a reload, and
  // nothing blocks starting another record or naming a version.
  await expect(save).toBeDisabled();
  await form
    .getByRole("button", { name: "Refresh checked components", exact: true })
    .click();
  await expect(form.getByText("Checking saved source…")).toHaveCount(0);
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(addRecord).toBeEnabled();
  await expect(restore).toHaveCount(0);
  // A real change (a field cleared) is saved for recovery across a reload,
  // and the recovered record saves.
  await openCartStore();
  await editRecord();
  await requiresParts.uncheck();
  await expect(save).toBeEnabled();
  await expect(page.getByText("Draft saved for recovery")).toBeVisible();
  await page.reload();
  await restore.click();
  await expect(requiresParts).not.toBeChecked();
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
    page.getByRole("button", { name: "Edit planning record", exact: true }),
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
  // Changed and changed back is clean again: no draft is kept on Cancel.
  await editRecord();
  assert.deepEqual(
    [...versions],
    [await architectureHead(app.service.architecture)],
  );
  await expect(requiresParts).not.toBeChecked();
  await form.getByLabel("Short title").fill("Cart stores");
  await expect(save).toBeEnabled();
  await form.getByLabel("Short title").fill("Cart store");
  await expect(save).toBeDisabled();
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(restore).toHaveCount(0);
  await expect(addRecord).toBeEnabled();
  // A checked component linked and its link removed again is no change:
  // what the link was chosen from goes with it, as a save drops it.
  await editRecord();
  await form.getByRole("button", { name: "Link charge", exact: true }).click();
  await expect(form).toContainText("depends-on · charge · pay.pym");
  await expect(save).toBeEnabled();
  await form
    .getByRole("button", { name: "Remove link 2", exact: true })
    .click();
  await expect(save).toBeDisabled();
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(restore).toHaveCount(0);
  // A resolved conflict compares with the stored version it continues from:
  // back to the starting title is a change against another editor's title,
  // and taking the stored version is none.
  await editRecord();
  const recordId = await form.getByLabel("Record ID").inputValue(),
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
  // A question that waits for a person is answered where it is read: by one of
  // its choices, with what was written, or in one's own words.
  const claude = { name: "Claude", is: "agent" },
    sam = { name: "Sam", is: "person" },
    source = "Asked in the test",
    asked = (title, more = {}) =>
      askQuestion({
        root,
        source,
        by: claude,
        ask: { title, situation: "", ...more },
      });
  const { question: refund } = await asked("Where does a refund go?", {
    choices: [
      { title: "To the card", means: "Takes days." },
      { title: "To the account" },
    ],
    pick: { choice: "a", why: "simplest" },
  });
  const { question: store } = await asked("How do I store the baskets?");
  await page.getByRole("button", { name: "Talk", exact: true }).click();
  const list = page.getByRole("navigation", { name: "Talk" });
  await list.getByRole("button", { name: /Where does a refund go/ }).click();
  await expect(page).toHaveURL(new RegExp(`question=${refund}$`));
  const words = page.getByRole("textbox", {
    name: /Something else|Your answer/,
  });
  // Nobody is known by name here: they say it before there is anything to press.
  const card = page.getByRole("button", { name: /^To the card/ }),
    isMe = async (name) => {
      await page.getByLabel("Who are you?").fill(name);
      await page.getByRole("button", { name: "That’s me" }).press("Enter");
    };
  await isMe("Robin");
  await expect(words).toBeFocused();
  await words.fill("phone support does it");
  await card.press("ArrowDown");
  await expect(card).toBeFocused();
  const questionAudit = await new AxeBuilder({ page }).analyze();
  assert.deepEqual(questionAudit.violations, []);
  await card.press("Enter");
  const settled = page.getByRole("heading", { name: "To the card" });
  await expect(settled).toBeFocused();
  await expect(page.locator(".question-page")).toContainText(
    "phone support does it",
  );
  // What the page says of a save, and what it asks, goes when somebody else
  // answers or the words are others.
  const saysSam = (reply) =>
    answerQuestion({ root, source, by: sam, question: refund, reply });
  const said = page.locator(".question-said [role=status]"),
    anyway = page.getByRole("button", { name: "Change it all the same" });
  await expect(said).toHaveText("Decided: To the card");
  await saysSam({ choice: "b" });
  await expect(
    page.getByRole("heading", { name: "To the account" }),
  ).toBeVisible();
  await expect(said).toHaveText("");
  await page.route("**/api/questions/answer", (route) =>
    route.fulfill({
      json: { refused: "answer-is-built", message: "R1 is built already." },
    }),
  );
  await page.getByRole("button", { name: "Change the answer" }).click();
  await words.fill("receipt required");
  await card.click();
  await expect(anyway).toBeVisible();
  await words.fill("NO receipt required");
  await expect(anyway).toHaveCount(0);
  await card.click();
  await expect(anyway).toBeVisible();
  await saysSam({ words: "As a gift card" });
  await expect(
    page.getByRole("heading", { name: "As a gift card" }),
  ).toBeVisible();
  await expect(anyway).toHaveCount(0);
  await expect(words).toHaveValue("NO receipt required");
  await page.unroute("**/api/questions/answer");
  await card.click();
  await expect(settled).toBeFocused();
  // What is written stays over another question, a refused save and somebody
  // else's answer.
  await list.getByRole("button", { name: /store the baskets/ }).click();
  await words.fill("in the database");
  await list.getByRole("button", { name: /Where does a refund go/ }).click();
  await expect(settled).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`question=${store}$`));
  await expect(words).toHaveValue("in the database");
  await page.route("**/api/questions/answer", (route) =>
    route.fulfill({ status: 503, json: { error: "The store is busy." } }),
  );
  await words.press("ControlOrMeta+Enter");
  await expect(page.getByRole("alert")).toContainText("The store is busy.");
  await page.unroute("**/api/questions/answer");
  await answerQuestion({
    root,
    source,
    by: sam,
    question: store,
    reply: { words: "In files" },
  });
  await expect(page.locator(".answer-news")).toContainText("Sam answered");
  await expect(words).toHaveValue("in the database");
  await words.press("ControlOrMeta+Enter");
  await expect(
    page.getByRole("heading", { name: "in the database" }),
  ).toBeFocused();
  // A wrong press is undone, and its words are there again; then it asks back,
  // and hears the reply, which is no change of the plan.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(said).toHaveText("Taken back. “In files” stands again.");
  await expect(words).toHaveValue("in the database");
  await expect(page.getByRole("heading", { name: "In files" })).toBeVisible();
  await expect(page.locator(".answer-news")).toHaveCount(0);
  await page.getByRole("button", { name: "Keep the answer" }).click();
  await page.getByRole("button", { name: "Add something" }).click();
  const more = page.getByRole("textbox", { name: "What you want to add" });
  await more.fill("What would a file cost?");
  await page.getByRole("button", { name: "Ask Claude back" }).click();
  await expect(said).toHaveText("Asked back. Now it waits for an agent.");
  await writeToQuestion({
    root,
    question: store,
    by: claude,
    words: "Nothing, but only one can write.",
  });
  await expect(page.getByRole("region", { name: "What was said" })).toHaveText(
    /in the database.*took the answer back.*What would a file cost.*only one can write/s,
  );
  const shown = [];
  await readQuestion({
    root,
    question: store,
    onShown: (one) => shown.push(one),
  });
  await lookedAt({ root }, "Claude", shown);
  await page.getByRole("button", { name: "Change the answer" }).click();
  await words.fill("then the database");
  await words.press("ControlOrMeta+Enter");
  await expect(said).toHaveText(
    "Decided: then the database. Claude had seen the old answer and will be told.",
  );
  // An agent's word that it is resolved waits for a person.
  await writeToQuestion({
    root,
    question: store,
    by: claude,
    does: "resolves",
  });
  await page.getByRole("button", { name: "Yes, resolved" }).click();
  await expect(said).toHaveText("Resolved.");
  await page.getByRole("button", { name: "Add something" }).click();
  await more.fill("Baskets of guests too.");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(said).toHaveText("Added.");
  await expect(page.locator(".question-before")).toContainText(
    "Baskets of guests too.",
  );
  // The decision changed in the plan stands over the answer, and says so.
  for (const { change, ...fields } of [
    {
      change: { action: "start", id: "v1" },
      title: "A queue",
      note: "A queue",
    },
    { change: { action: "plan" }, status: "accepted" },
  ])
    await changePlanVersion({
      root,
      ...change,
      items: [{ item: `${store}-answer`, ...fields }],
    });
  await expect(page.locator(".question-page > header")).toContainText(
    "You answered “then the database” before the decision was changed in the plan. “A queue” stands",
  );
  // Thought over only here, with an agent; made public, the words go through
  // the field that all read, and both notes are gone.
  const onlyHere = page.getByRole("region", { name: /^Only here/ }),
    note = onlyHere.getByRole("textbox", { name: "A note, only here" }),
    notes = async () =>
      (await readQuestion({ root, question: store, withDrafts: true })).onlyHere
        ?.length;
  await page.getByRole("button", { name: "Think it over, only here" }).click();
  await note.fill("A queue loses nothing.");
  await note.press("ControlOrMeta+Enter");
  await expect(onlyHere.getByRole("status")).toHaveText("Kept, only here.");
  await draftOf({ root, question: store, by: claude, words: "It costs more." });
  await page.reload();
  for (const count of [2, 1]) {
    await expect(
      onlyHere.getByRole("button", { name: "Make public…" }),
    ).toHaveCount(count);
    await onlyHere
      .getByRole("button", { name: "Make public…" })
      .first()
      .click();
  }
  await expect(more).toHaveValue("A queue loses nothing.\nIt costs more.");
  assert.equal(await notes(), 2);
  await more.fill("A queue: it costs more and loses nothing.");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(said).toHaveText("Added.");
  await expect(page.locator(".question-before")).toContainText(
    "A queue: it costs more and loses nothing.",
  );
  assert.equal(await notes(), undefined);
  await expect(onlyHere).toHaveCount(0);
  // Begun as another answer it stays one. What is asked about it is about the
  // words that stood there, and one note that is gone keeps no other.
  const drafts = [];
  for (const text of ["Two queues.", "One for each shop."])
    drafts.push(
      (await draftOf({ root, question: store, by: claude, words: text })).draft,
    );
  await page.reload();
  await page.getByRole("button", { name: "Change the answer" }).click();
  const makePublic = onlyHere.getByRole("button", { name: "Make public…" });
  await words.fill("Three queues.");
  await makePublic.first().click();
  await words.fill("Three queues.");
  await page.route("**/api/questions/share", (route) =>
    route.fulfill({
      json: { refused: "answer-is-built", message: "R1 is built already." },
    }),
  );
  const replace = page.getByRole("button", { name: "Put mine in its place" });
  await replace.click();
  await expect(anyway).toBeVisible();
  // Without the note it would be another request, though in the same words.
  await page.getByRole("button", { name: "Leave it only here" }).click();
  await expect(words).toHaveValue("Three queues.");
  await expect(anyway).toHaveCount(0);
  await words.fill("");
  await makePublic.first().click();
  await replace.click();
  await expect(anyway).toBeVisible();
  await makePublic.click();
  await expect(anyway).toHaveCount(0);
  await page.unroute("**/api/questions/share");
  await discardDrafts({
    root,
    question: store,
    by: claude,
    drafts: [drafts[0]],
  });
  await replace.click();
  await expect(page.getByRole("alert")).toContainText("There is no draft");
  // Read again, the page knows which note is gone.
  await expect(onlyHere.getByRole("listitem")).toHaveCount(1);
  await replace.click();
  await expect(said).toContainText("Decided: Two queues.");
  assert.equal(await notes(), undefined);
  // Asked back, one has the word, and still nothing of theirs would decide it.
  const pip = { name: "Pip", is: "agent" };
  const { question: road } = await askQuestion({
    root,
    source,
    by: { name: "Robin", is: "person" },
    ask: { title: "Which road is it?", situation: "", for: pip.name },
  });
  await list.getByRole("button", { name: /Which road/ }).click();
  await words.fill("Take the coast road");
  const answers = page.getByRole("button", { name: "Answer", exact: true });
  await answers.click();
  await expect(said).toHaveText(
    "Added as a suggestion. It still waits for Pip.",
  );
  await writeToQuestion({
    root,
    question: road,
    by: pip,
    words: "What is the forecast?",
    does: "asks-back",
  });
  await expect(
    page.locator(".question-page .question-sign.yours"),
  ).toBeVisible();
  await expect(said).toHaveText("");
  await expect(answers).toHaveCount(0);
  // What is begun as a reply decides nothing, though it would by now.
  await words.fill("Rain, from noon");
  await expect(
    page.getByRole("button", { name: "Reply", exact: true }),
  ).toBeVisible();
  await answerQuestion({
    root,
    source,
    by: pip,
    question: road,
    reply: { choices: [{ title: "Inner" }, { title: "Coast" }] },
  });
  await expect(page.locator(".answer-news")).toContainText("Pip answered");
  await expect(
    page.getByRole("button", { name: "Decide", exact: true }),
  ).toBeVisible();
  await words.press("ControlOrMeta+Enter");
  await expect(said).toHaveText("Added.");
  // Another name is said the same way, and it waits for them, who decide it.
  await askQuestion({
    root,
    source,
    by: claude,
    ask: { title: "Which harbour is it?", situation: "", for: "Ivy" },
  });
  await list.getByRole("button", { name: /Which harbour/ }).click();
  await expect(answers).toBeVisible();
  await page.getByRole("button", { name: "Change who you are" }).click();
  await expect(answers).toHaveCount(0);
  await isMe("Ivy");
  await words.fill("The old one");
  await page.getByRole("button", { name: "Decide", exact: true }).click();
  await expect(said).toHaveText("Decided: The old one");
  // Home asks the first that waits, with its number there and in the plan; it
  // is answered in place, stays to be undone, and the next comes by a press.
  await answerQuestion({
    root,
    source,
    by: { name: "Robin", is: "person" },
    question: road,
    reply: { choice: "a" },
  });
  await asked("Which sail is it?", { choices: [{ title: "The red one" }] });
  await asked("Which knot is it?");
  const homeLink = page.getByRole("link", { name: "Home", exact: true });
  await expect(homeLink).toHaveAccessibleDescription("2 wait for you");
  await expect(
    page.getByRole("button", { name: "Talk", exact: true }),
  ).toHaveAccessibleDescription("2 wait for you");
  await homeLink.click();
  const waits = page.getByRole("region", { name: "Waits for you" });
  const saidThere = waits.getByRole("status");
  await expect(
    waits.getByRole("button", { name: /^The red one/ }),
  ).toBeVisible();
  // A more urgent one does not take its place under somebody's hands.
  await askQuestion({
    root,
    source,
    by: claude,
    ask: {
      title: "Which flag is it?",
      situation: "",
      about: [{ of: "record", id: "R1" }],
      meanwhile: "waits",
    },
  });
  await expect(waits.getByRole("link", { name: /Which flag/ })).toBeVisible();
  await waits.getByRole("button", { name: /^The red one/ }).click();
  await expect(saidThere).toHaveText("Decided: The red one");
  await expect(waits.getByRole("button", { name: "Undo" })).toBeVisible();
  await waits.getByRole("button", { name: "Next question" }).click();
  await expect(
    waits.getByRole("heading", { name: "Which flag is it?" }),
  ).toBeVisible();
  await words.fill("The old flag");
  await words.press("ControlOrMeta+Enter");
  await expect(saidThere).toHaveText("Decided: The old flag");
  await expect(homeLink).toHaveAccessibleDescription("1 waits for you");
  // Something new for them is said where they are, once, and not what they did
  // themselves; the number stays when it goes.
  const fresh = page.getByRole("region", { name: "New for you" }),
    code = page.getByRole("link", { name: "Code", exact: true });
  await code.click();
  await page.clock.install();
  const { question: rope } = await asked("Which rope is it?");
  await expect(fresh.getByRole("status")).toHaveText(
    "Claude asks: Which rope is it?",
  );
  // It has twenty seconds in which the page is seen, whatever is drawn.
  const isSeen = (seen) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        value: hidden,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }, !seen);
  // Another worktree's questions are read for once a minute, but not while the
  // page is hidden, and at once when it is seen again.
  let lists = 0;
  const isList = (request) =>
    new URL(request.url()).pathname === "/api/questions";
  page.on("request", (request) => (lists += isList(request) ? 1 : 0));
  await isSeen(false);
  await page.clock.runFor(300_000);
  assert.equal(lists, 0);
  const again = page.waitForRequest(isList);
  await isSeen(true);
  await again;
  await page.clock.runFor(12_000);
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await expect(fresh.getByRole("button", { name: "Later" })).toBeVisible();
  await page.clock.runFor(12_000);
  await expect(fresh.getByRole("button")).toHaveCount(0);
  const inAMinute = page.waitForRequest(isList);
  await page.clock.runFor(60_000);
  await inAMinute;
  const later = fresh.getByRole("button", { name: "Later" }),
    ofRope = (by, words) =>
      writeToQuestion({ root, question: rope, by, words }),
    writes = () =>
      expect(fresh.getByRole("status")).toHaveText(
        "Claude writes: Which rope is it?",
      );
  await ofRope(claude, "Any will do for now.");
  await writes();
  // What they reply themselves, wherever, they have seen.
  await ofRope({ name: "Ivy", is: "person" }, "Hemp, I think.");
  await expect(fresh.getByRole("button")).toHaveCount(0);
  await ofRope(claude, "Hemp it is, then?");
  await writes();
  await later.click();
  await expect(fresh.getByRole("button")).toHaveCount(0);
  await expect(homeLink).toHaveAccessibleDescription("2 wait for you");
  // Nothing points at it any more.
  await page.mouse.move(0, 0);
  // The time of one runs out while the next is read: that is still told.
  await ofRope(claude, "Or wire?");
  await expect(later).toBeVisible();
  let readOn;
  const isHeldBack = new Promise((done) => (readOn = done)),
    next = page.waitForRequest(/questions\/one\?/);
  await page.route(/questions\/one\?/, async (route) => {
    await isHeldBack;
    await route.continue();
  });
  await ofRope(claude, "Or chain?");
  await next;
  await page.clock.runFor(21_000);
  await expect(later).toHaveCount(0);
  readOn();
  await writes();
  await expect(later).toBeVisible();
  await page.unroute(/questions\/one\?/);
  // It stays under the focus while the next is read; gone with the focus in
  // it, it holds nothing.
  await later.focus();
  const isRead = page.waitForResponse(/questions\/one\?/);
  await ofRope(claude, "Wire lasts longer.");
  await isRead;
  await expect(later).toBeFocused();
  await answerQuestion({
    root,
    source,
    by: sam,
    question: rope,
    reply: { words: "Hemp" },
  });
  await expect(page.locator("main")).toBeFocused();
  const { question: anchor } = await asked("Which anchor is it?");
  await expect(later).toBeVisible();
  await page.clock.runFor(21_000);
  await expect(fresh.getByRole("button")).toHaveCount(0);
  await writeToQuestion({
    root,
    question: anchor,
    by: claude,
    words: "The old one is lost.",
  });
  await fresh.getByRole("button", { name: "Look" }).click();
  await expect(
    page.getByRole("heading", { name: "Which anchor is it?" }),
  ).toBeVisible();
  // The list there is read with the number.
  const isOpenList = (request) =>
    isList(request) &&
    new URL(request.url()).searchParams.get("limit") === "20";
  const listAgain = page.waitForRequest(isOpenList);
  await page.clock.runFor(60_000);
  await listAgain;
  await homeLink.click();
  // So is what happened: another worktree can have answered one.
  await expect(
    page.getByRole("link", { name: "All, day by day" }),
  ).toBeVisible();
  const happenedAgain = page.waitForRequest(/\/api\/happened\?/);
  await page.clock.runFor(60_000);
  await happenedAgain;
  // One asks from where one is, about what is there, and stays; a question
  // that was only begun waits for one, and an asked one can be taken back.
  const ask = page.getByRole("region", { name: "Say something" }),
    asksWhat = ask.getByLabel("Your question"),
    done = page.getByRole("region", { name: "Just done" }),
    startAsking = async () => {
      await page
        .getByRole("button", { name: "Say something", exact: true })
        .last()
        .click();
      await ask.getByRole("button", { name: "A question" }).click();
    };
  await changePlanVersion({
    root,
    action: "plan",
    items: [
      // Longer than what is shown of an ID.
      {
        item: "count-accepted-writes",
        title: "Count the writes",
        kind: "requirement",
      },
    ],
  });
  await page.keyboard.press("a");
  await expect(asksWhat).toBeFocused();
  await expect(ask.getByText("about")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page
    .locator(".plan-row")
    .filter({ hasText: "Count the writes" })
    .click();
  // Where nothing says why, one asks it there, of anyone, and can take it back.
  const why = page.getByRole("region", { name: "Why", exact: true });
  await expect(why).toContainText("Nothing says why.");
  await why.getByRole("button", { name: "Ask why" }).click();
  const asksWhy = why.getByLabel("Your question");
  await expect(asksWhy).toBeFocused();
  await expect(asksWhy).toHaveValue("Why is “Count the writes” as it is?");
  await why.getByRole("button", { name: "Cancel" }).click();
  // A record that could not be opened is not come back to: one has gone on.
  await page.route("**/api/architecture/record?*R2", (route) =>
    route.fulfill({ status: 404, json: { error: "No such record." } }),
  );
  await page.locator(".plan-row").filter({ hasText: "Cart store" }).click();
  await expect(page.getByText(/Couldn’t open/)).toBeVisible();
  // It stays said when the plan is read again.
  await changePlanVersion({
    root,
    action: "plan",
    items: [{ item: "LATER", title: "Read them later", kind: "requirement" }],
  });
  await expect(
    page.locator(".plan-row").filter({ hasText: "Read them later" }),
  ).toBeVisible();
  await expect(page.getByText(/Couldn’t open/)).toBeVisible();
  await page.unroute("**/api/architecture/record?*R2");
  const fact = page.locator(".architecture-detail [data-field=title]");
  await fact.getByRole("button", { name: /title/ }).click();
  await fact.getByRole("textbox").fill("Count every write");
  await fact.getByRole("textbox").press("Enter");
  await expect(
    page.locator(".plan-row").filter({ hasText: "Count every write" }),
  ).toBeVisible();
  await expect(fact.getByRole("heading")).toHaveText("Count every write");
  await expect(page).toHaveURL(/record=plan:count-accepted-writes/);
  // It is asked by the name it has now; and what one writes stays while
  // somebody else asks, and when it is refused.
  await why.getByRole("button", { name: "Ask why" }).click();
  await expect(asksWhy).toHaveValue("Why is “Count every write” as it is?");
  await asksWhy.fill("Why every single one?");
  const { question: counted } = await asked("Which writes are counted?", {
    about: [{ of: "record", id: "count-accepted-writes" }],
    choices: [{ title: "All of them" }, { title: "Every tenth" }],
    pick: { choice: "a", why: "nothing is lost" },
  });
  await page.clock.runFor(60_000);
  await expect(why).toContainText("Which writes are counted?");
  await expect(asksWhy).toHaveValue("Why every single one?");
  await page.route("**/api/questions/ask", (route) =>
    route.fulfill({ status: 503, json: { error: "Busy." } }),
  );
  await asksWhy.press("Control+Enter");
  await expect(why.getByRole("alert")).toContainText("Not asked");
  await expect(asksWhy).toHaveValue("Why every single one?");
  await page.unroute("**/api/questions/ask");
  await expect(why.getByLabel("To")).toHaveValue("anyone");
  await asksWhy.press("Control+Enter");
  await expect(why).toContainText("Why every single one?");
  await expect(why).toContainText("waits for anyone");
  await expect(why).toBeFocused();
  // The question stands there, and not once more in the lists below.
  await expect(
    page.locator(".architecture-detail").getByText("Why every single one?"),
  ).toHaveCount(1);
  await done.getByRole("button", { name: /^Undo/ }).click();
  await expect(why).toContainText("Why every single one? withdrawn");
  // Why it was recommended stands with what was taken.
  await answerQuestion({
    root,
    source,
    by: sam,
    question: counted,
    reply: { choice: "a" },
  });
  await page.clock.runFor(60_000);
  await expect(why).toContainText("Claude recommended it: nothing is lost");
  // Offered again it still stands, and says that something waits.
  const saysOf = (by, reply) =>
    answerQuestion({ root, source, by, question: counted, reply });
  await saysOf(claude, {
    words: "The disk is small.",
    choices: [{ title: "Those of a day" }, { title: "Only the last" }],
  });
  await page.clock.runFor(60_000);
  await expect(why).toContainText("All of them");
  await expect(why).toContainText("Other choices were offered since");
  await expect(why.getByRole("link", { name: "look at them" })).toHaveAttribute(
    "href",
    new RegExp(`question=${counted}$`),
  );
  await saysOf(sam, { choice: "d" });
  await page.clock.runFor(60_000);
  await expect(why).toContainText("Only the last");
  await expect(why).not.toContainText("offered since");
  await page
    .locator(".plan-row")
    .filter({ hasText: "Keep accepted writes" })
    .click();
  await expect(page).toHaveURL(/record=plan:R1/);
  await startAsking();
  await ask.getByText("Say more, or offer choices").click();
  await ask.getByRole("button", { name: "Add choices" }).click();
  await ask.getByLabel("R1 waits until this is answered").check();
  await page.keyboard.press("Escape");
  await expect(ask).toHaveCount(0);
  await homeLink.click();
  await page.keyboard.press("a");
  await expect(ask.getByText("about R1")).toBeVisible();
  await expect(ask.getByLabel("R1 waits until this is answered")).toBeChecked();
  await asksWhat.fill("How long is a write kept?");
  await ask.getByLabel("Choice 1", { exact: true }).fill("A year");
  await expect(
    ask.getByRole("button", { name: "Ask", exact: true }),
  ).toHaveAccessibleDescription(/One choice is none/);
  await ask.getByLabel("Choice 2", { exact: true }).fill("For ever");
  await asksWhat.press("Enter");
  await expect(done).toContainText(
    "It waits for an agent, and 1 record waits for it.",
  );
  await expect(page).toHaveURL(/#view=home$/);
  await done.getByRole("button", { name: "Look" }).click();
  await expect(
    page.getByRole("heading", { name: "How long is a write kept?" }),
  ).toBeVisible();
  await startAsking();
  await asksWhat.fill("Asked by mistake?");
  // One that is still being sent takes nothing from the next.
  let sendIt;
  const isSent = new Promise((resolve) => (sendIt = resolve));
  await page.route("**/api/questions/ask", async (route) => {
    await isSent;
    await route.continue();
  });
  await asksWhat.press("Enter");
  await expect(ask.getByLabel("For", { exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await startAsking();
  await asksWhat.fill("And the next?");
  sendIt();
  await expect(done).toContainText("It waits for an agent.");
  await expect(asksWhat).toHaveValue("And the next?");
  await page.unroute("**/api/questions/ask");
  await page.keyboard.press("Escape");
  await done.getByRole("button", { name: /^Undo/ }).click();
  await expect(list).toContainText("Set aside 2");
  await expect(list).toBeVisible();
  // Its record leads to the question, and says what was decided once it is.
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page
    .locator(".plan-row")
    .filter({ hasText: "Keep accepted writes" })
    .click();
  const toQuestion = page.getByRole("link", {
    name: "How long is a write kept?",
  });
  await expect(why).toContainText("Not decided yet");
  await toQuestion.click();
  await expect(
    page.getByRole("heading", { name: "How long is a write kept?" }),
  ).toBeVisible();
  await answerQuestion({
    root,
    source,
    by: sam,
    question: new URL(page.url()).hash.match(/question=([^&]+)/)[1],
    reply: { choice: "a", words: "The law asks for it." },
  });
  await page.goBack();
  await expect(why).toContainText("A year");
  await expect(why).toContainText("Sam decided");
  await expect(why).toContainText("The law asks for it.");
  assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations, []);
  // The search says it of words too. Where they fit several one chooses, and
  // Escape goes back a step at a time.
  const everything = page.getByRole("combobox", { name: "Search everything" }),
    found = page.getByRole("search", { name: "Search everything" }),
    flag = found.getByRole("button", { name: "Which flag is it?" });
  await page.keyboard.press("Control+k");
  await everything.fill("which is it");
  const whyRow = found.getByRole("option", { name: "Why “which is it”?" });
  await expect(whyRow).toBeVisible();
  await everything.press("ArrowUp");
  await expect(whyRow).toHaveAttribute("aria-selected", "true");
  await everything.press("Enter");
  await expect(found).toContainText("have these words. Which one?");
  await flag.click();
  await expect(found).toContainText("The old flag");
  assert.deepEqual((await new AxeBuilder({ page }).analyze()).violations, []);
  await page.keyboard.press("Escape");
  await expect(flag).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(everything).toBeFocused();
  await expect(whyRow).toHaveAttribute("aria-selected", "true");
  await everything.press("Enter");
  await flag.click();
  await found.getByRole("link", { name: "Which flag is it?" }).click();
  await expect(found).toHaveCount(0);
  await expect(page).toHaveURL(/question=Q7$/);
  // What one writes there is still there after a press beside the search and
  // after a reload, and gone once it is asked.
  const asksOfWords = found.getByLabel("Your question"),
    askWords = async (button, about = "harbour lights") => {
      await page.getByRole("button", { name: /^Search everything/ }).click();
      await everything.fill(about);
      await found.getByRole("option", { name: `Why “${about}”?` }).click();
      await found.getByRole("button", { name: button }).click();
    };
  // Two lines of the same words are two places.
  await writeFile(
    join(root, "door.ts"),
    "function a() {\n  return false;\n}\nfunction b() {\n  return false;\n}\n",
  );
  for (const line of [2, 5]) {
    await askWords("Ask why", `door.ts:${line}`);
    await asksOfWords.fill(`Why on ${line}?`);
    await page.getByRole("heading", { name: "Plan" }).click();
  }
  await askWords("Go on with your question", "door.ts:2");
  await expect(asksOfWords).toHaveValue("Why on 2?");
  await page.getByRole("heading", { name: "Plan" }).click();
  await askWords("Ask why");
  await expect(asksOfWords).toHaveValue("Why “harbour lights”?");
  await asksOfWords.fill("Who pays?");
  await found.getByLabel("To").selectOption("person");
  await page.getByRole("heading", { name: "Plan" }).click();
  await expect(found).toHaveCount(0);
  await askWords("Go on with your question");
  await expect(asksOfWords).toHaveValue("Who pays?");
  // Refused once one has closed the search, it is said all the same.
  let refuse;
  const isRefused = new Promise((resolve) => (refuse = resolve));
  await page.route("**/api/questions/ask", async (route) => {
    await isRefused;
    await route.fulfill({ status: 503, json: { error: "Busy." } });
  });
  await asksOfWords.press("Control+Enter");
  await page.getByRole("heading", { name: "Plan" }).click();
  await expect(found).toHaveCount(0);
  refuse();
  await expect(done).toContainText(/Not asked: .*It is kept/);
  await page.unroute("**/api/questions/ask");
  await page.reload();
  await askWords("Go on with your question");
  await expect(asksOfWords).toHaveValue("Who pays?");
  await expect(found.getByLabel("To")).toHaveValue("person");
  await asksOfWords.press("Control+Enter");
  // It leads to what was asked, though the search does not find it.
  await expect(found.getByRole("link", { name: "Who pays?" })).toHaveAttribute(
    "href",
    /question=Q\d+$/,
  );
  await expect(found.getByRole("button", { name: /question|Ask/ })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(found).toHaveCount(0);
  await page.goBack();
  await toQuestion.click();
  await expect(waits).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "‹ All talk" }).click();
  await expect(list).toContainText("Answered 9");
  await expect(page.locator(".question-page")).toHaveCount(0);
  // On a phone what sends an answer stands above the bar, also when a whole
  // text is put in at once and more is said below the field.
  await page.setViewportSize({ width: 360, height: 800 });
  await askQuestion({
    root,
    source,
    by: claude,
    ask: askSchema.parse({
      title: "Where do copies go?",
      situation: "A copy needs room.\n\n".repeat(6),
      choices: ["Here", "Beside it", "Nowhere"].map((title) => ({
        title,
        means: "It can be changed later.",
      })),
    }),
  });
  await page.clock.runFor(60_000);
  await list.getByText("Where do copies go?").click();
  const inWords = page.getByPlaceholder("Or say it in your own words…"),
    decide = page.getByRole("button", { name: "Decide" });
  await inWords.focus();
  await inWords.fill("Into the cellar.\n".repeat(5));
  await expect(decide).toBeEnabled();
  assert.ok(
    await decide.evaluate((button) => {
      const { left, bottom } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(left + 9, bottom - 3));
    }),
  );
  console.log(
    "Architecture GUI: create/edit a requirement, retain revisions, compare a status change, search document contents and reload persisted data, a part-of record with a location, a code connection and requires parts; a value-equal change is no edit; accessibility passed.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
