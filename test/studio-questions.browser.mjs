// SPDX-License-Identifier: MIT
// Questions, notes and what waits: answered where they are read, thought over
// only here, and told once on the way. How one asks: studio-questions-asked.
import {
  askedIn,
  claude,
  openQuestions,
  sam,
  source,
} from "./browser-questions.ts";
// Browser readiness and intercepted request completion determine ordering; no startup sleeps.
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import assert from "node:assert/strict";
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
import { readQuestion } from "../dist/architecture/questions-read.js";
import { lookedAt } from "../dist/architecture/questions-seen.js";
const expect = baseExpect.configure({ timeout: 0 }),
  { root, app, page, close } = await openQuestions(),
  asked = askedIn(root);
try {
  await page.goto(app.url + "&view=plan&record=plan:R1");
  await expect(page.getByRole("region", { name: "Parts" })).toContainText(
    "Cart store",
  );
  // A question that waits for a person is answered where it is read: by one of
  // its choices, with what was written, or in one's own words.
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
  // The first that waits is read beside the list, and nobody went there: the
  // address says it once something is written to it, and Back leads out.
  const refundRow = list.getByRole("button", {
      name: /Where does a refund go/,
    }),
    read = page.locator(".question-page h2");
  await expect(read).toHaveText("Where does a refund go?");
  await expect(refundRow).toHaveAttribute("aria-current", "true");
  await expect(page).toHaveURL(/show=questions$/);
  const steps = await page.evaluate(() => history.length),
    wide = page.viewportSize();
  await page.setViewportSize({ ...wide, width: 1000 });
  await expect(read).toHaveCount(0);
  await page.setViewportSize(wide);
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
  await expect(page).toHaveURL(new RegExp(`question=${refund}$`));
  assert.equal(await page.evaluate(() => history.length), steps);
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
  // The one that was shown first is chosen when an answer to it is sent: who
  // opens another before it is saved stays there, with what they write.
  const { question: door } = await asked("Which door is it?", {
      choices: [{ title: "The left one" }, { title: "The right one" }],
    }),
    { question: pane } = await asked("Which pane is it?");
  await page.goto(app.url + "&view=plan&show=questions");
  await page.reload();
  await expect(read).toHaveText("Which door is it?");
  let save;
  const held = new Promise((resolve) => (save = resolve));
  await page.route("**/api/questions/answer", async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole("button", { name: /^The left one/ }).click();
  await expect(page).toHaveURL(new RegExp(`question=${door}$`));
  await list.getByRole("button", { name: /Which pane is it/ }).click();
  await words.fill("the small one");
  save();
  await expect(list.getByRole("region", { name: "Answered" })).toContainText(
    "Which door is it?",
  );
  await expect(read).toHaveText("Which pane is it?");
  await expect(page).toHaveURL(new RegExp(`question=${pane}$`));
  await expect(words).toHaveValue("the small one");
  await page.unroute("**/api/questions/answer");
  await words.press("ControlOrMeta+Enter");
  await expect(said).toHaveText("Decided: the small one");
  await page.goto(`${app.url}&view=plan&show=questions&question=${store}`);
  await page.reload();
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
  console.log(
    "Questions GUI: answered in place, taken back and asked back, notes only here, what is new said once; accessibility passed.",
  );
} finally {
  await close();
}
