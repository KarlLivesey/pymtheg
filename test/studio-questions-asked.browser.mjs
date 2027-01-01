// SPDX-License-Identifier: MIT
// A question asked from where one is, from a record and from the search, and
// found again there. How it is answered: studio-questions.
// Browser readiness and intercepted request completion determine ordering; no startup sleeps.
import {
  askedIn,
  claude,
  openQuestions,
  sam,
  source,
} from "./browser-questions.ts";
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { designLeftOut } from "../dist/architecture/left-out.js";
import {
  answerQuestion,
  askQuestion,
} from "../dist/architecture/questions-change.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { askSchema } from "../dist/architecture/question.js";
const expect = baseExpect.configure({ timeout: 0 }),
  { root, app, page, close } = await openQuestions(),
  asked = askedIn(root);
try {
  await page.clock.install();
  // Two that are decided already, one of them on the page: whoever is here has
  // said who they are.
  const { question: flagAsked } = await asked("Which flag is it?", {
      about: [{ of: "record", id: "R1" }],
    }),
    { question: sail } = await asked("Which sail is it?", {
      choices: [{ title: "The red one" }],
    });
  await answerQuestion({
    root,
    source,
    by: sam,
    question: sail,
    reply: { choice: "a" },
  });
  await page.goto(`${app.url}&view=plan&show=questions&question=${flagAsked}`);
  await page.getByLabel("Who are you?").fill("Ivy");
  await page.getByRole("button", { name: "That’s me" }).press("Enter");
  await page.getByRole("textbox", { name: "Your answer" }).fill("The old flag");
  await page.getByRole("button", { name: "Decide", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "The old flag" }),
  ).toBeVisible();
  const list = page.getByRole("navigation", { name: "Talk" }),
    homeLink = page.getByRole("link", { name: "Home", exact: true }),
    waits = page.getByRole("region", { name: "Waits for you" });
  await homeLink.click();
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
    action: "start",
    id: "v1",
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
  await expect(why).toHaveCount(0);
  const askWhy = async () => {
    await page.getByRole("button", { name: "Add to this record" }).click();
    await page.getByRole("menuitem", { name: "Why it is so" }).click();
  };
  await askWhy();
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
  // Of one that waits for one's answer the question is told on top alone: why
  // it is so can be asked all the same.
  const { question: howLate } = await asked("How late is later?", {
    about: [{ of: "record", id: "LATER" }],
    meanwhile: "waits",
  });
  const lineOf = (hasText) => page.locator(".plan-row").filter({ hasText });
  await lineOf("Read them later").click();
  await expect(
    page.getByRole("group", { name: "What to do next" }),
  ).toContainText("Waits for your answer");
  await expect(why).toHaveCount(0);
  await askWhy();
  await expect(asksWhy).toBeFocused();
  await why.getByRole("button", { name: "Cancel" }).click();
  // That it waits can be taken off like any other connection.
  const toDo = page.getByRole("group", { name: "What to do next" });
  await page.getByRole("button", { name: /^Take off: needs / }).click();
  await expect(toDo).not.toContainText("Waits for your answer");
  await done.getByRole("button", { name: /^Undo/ }).click();
  await expect(toDo).toContainText("Waits for your answer");
  await answerQuestion({
    root,
    source,
    by: sam,
    question: howLate,
    reply: { words: "In a year" },
  });
  await lineOf("Count every write").click();
  await expect(fact.getByRole("heading")).toHaveText("Count every write");
  // It is asked by the name it has now; and what one writes stays while
  // somebody else asks, and when it is refused.
  await askWhy();
  await expect(asksWhy).toHaveValue("Why is “Count every write” as it is?");
  await asksWhy.fill("Why every single one?");
  const { question: counted } = await asked("Which writes are counted?", {
    about: [{ of: "record", id: "count-accepted-writes" }],
    choices: [{ title: "All of them" }, { title: "Every tenth" }],
    pick: { choice: "a", why: "nothing is lost" },
  });
  await page.clock.runFor(60_000);
  await expect(toDo).toContainText("Which writes are counted?");
  await expect(asksWhy).toHaveValue("Why every single one?");
  const keyOf = (request) => request.postDataJSON().key;
  let key;
  await page.route("**/api/questions/ask", (route) => {
    key = keyOf(route.request());
    return route.fulfill({ status: 503, json: { error: "Busy." } });
  });
  await asksWhy.press("Control+Enter");
  await expect(why.getByRole("alert")).toContainText("Not asked");
  await expect(asksWhy).toHaveValue("Why every single one?");
  await page.unroute("**/api/questions/ask");
  await expect(why.getByLabel("To")).toHaveValue("anyone");
  // Sent again it is the same question.
  const sentAgain = page.waitForRequest("**/api/questions/ask");
  await asksWhy.press("Control+Enter");
  expect([!!key, keyOf(await sentAgain)]).toEqual([true, key]);
  await expect(why).toContainText("Why every single one?");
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
  // It is accepted: nothing is to be done with it, and why it is so is open.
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
  await expect(page).toHaveURL(new RegExp(`question=${flagAsked}$`));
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
  // Where it came and only its answer is lost, nobody says that it was not
  // asked; sent again it is the same question.
  await page.route(
    "**/api/questions/ask",
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await asksOfWords.press("Control+Enter");
  await expect(found.getByRole("alert")).toHaveText(
    /^It is not known whether that was kept: .* it is not asked twice\.$/,
  );
  await expect(asksOfWords).toHaveValue("Who pays?");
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
  await page.getByRole("button", { name: "← All talk" }).click();
  await expect(list).toContainText("Answered 5");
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
  // The focus goes along, onto the way back, and to its row again.
  const allTalk = page.getByRole("button", { name: "← All talk" });
  await expect(allTalk).toBeFocused();
  await allTalk.press("Enter");
  const copies = list.getByRole("button", { name: /^Where do copies go/ });
  await expect(copies).toBeFocused();
  await copies.press("Enter");
  const inWords = page.getByPlaceholder("Or say it in your own words…"),
    decide = page.getByRole("button", { name: "Decide", exact: true });
  // A finger has no tooltip: a press says why it does nothing yet.
  await decide.click({ force: true });
  const reason = page.getByRole("status").filter({ hasText: "Write first" });
  await expect(reason).toBeInViewport({ ratio: 1 });
  await inWords.focus();
  await inWords.fill("Into the cellar.\n".repeat(5));
  await expect(reason).toHaveCount(0);
  await expect(decide).toBeEnabled();
  assert.ok(
    await decide.evaluate((button) => {
      const { left, bottom } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(left + 9, bottom - 3));
    }),
  );
  // Where Git leaves out what is written, nobody is told that others read it;
  // once the rule is gone, that is said again.
  const rules = join(root, ".gitignore"),
    whoReads = page.locator(".answer-actions").first();
  await expect(whoReads).toContainText("All who have the project");
  await mkdir(join(root, ".git"));
  await writeFile(rules, ".pymtheg/\n");
  await page.reload();
  await expect(whoReads).toContainText(
    "It stays on this machine: Git leaves out .pymtheg here",
  );
  // The rules can change while the page is open: it is asked again when
  // somebody writes. A question is written in the plan too: where only its talk
  // is left out, it is not said to stay.
  const writesAgain = async () => {
    await inWords.blur();
    await inWords.focus();
  };
  await writeFile(rules, ".pymtheg/design/talk/\n");
  await writesAgain();
  await expect(whoReads).toContainText(
    "Git leaves out a part of what is written here: .pymtheg/design/talk.",
  );
  await expect(whoReads).not.toContainText("stays on this machine");
  await writeFile(rules, "");
  await writesAgain();
  await expect(whoReads).toContainText("All who have the project");
  // Of a project that lies itself in a folder Git leaves out, all stays.
  const outer = await mkdtemp(join(tmpdir(), "pym-left-out-")),
    inner = join(outer, "app");
  try {
    await mkdir(join(outer, ".git"));
    await mkdir(inner);
    await writeFile(join(outer, ".gitignore"), "/app/\n");
    assert.deepEqual(designLeftOut(inner), { all: "app" });
    await writeFile(join(outer, ".gitignore"), "*.json\n!talk/**\n");
    assert.ok(designLeftOut(inner).parts.length > 2);
  } finally {
    await rm(outer, { recursive: true, force: true });
  }
  await writeFile(rules, ".pymtheg/\n");
  // Home says it with what one can do, until one has said that it is to be so.
  const asking = page.url(),
    onHome = page.locator(".home-left-out");
  await page.goto(`${app.url}&view=home`);
  await expect(onHome).toContainText("Git leaves out .pymtheg here");
  await onHome.getByRole("button", { name: "Keep it this way" }).press("Enter");
  await expect(onHome).toHaveCount(0);
  await page.reload();
  await expect(waits).toBeVisible();
  await expect(onHome).toHaveCount(0);
  await page.goto(asking);
  await writeFile(rules, "");
  await page.reload();
  await expect(whoReads).toContainText("All who have the project");
  // An answer decides nothing in the plan, and can say the opposite of it: what
  // is accepted right there is what the plan says, which stands before the press.
  await changePlanVersion({
    root,
    action: "plan",
    items: [
      {
        item: "JARS",
        title: "Jars go in straw",
        note: "It is cheap.",
        kind: "decision",
      },
    ],
  });
  const { question: packed } = await asked("Do jars go in straw?", {
    about: [{ of: "record", id: "JARS" }],
  });
  await page.goto(`${app.url}&view=plan&show=questions&question=${packed}`);
  const open = page.getByRole("region", { name: "Still to decide" });
  await expect(open).toHaveCount(0);
  await page.getByRole("textbox", { name: "Your answer" }).fill("No, in paper");
  await decide.click();
  const acceptIt = { name: "Accept what the plan says" };
  await expect(open).toContainText(
    /You decided: No, in paper\.\s*The plan says: “Jars go in straw”\.\s*It is cheap\.\s*Accept what the plan says\s*Change it/,
  );
  // By the keyboard, and twice: it is saved once, the focus stays with what
  // was answered, and the one Undo there takes that back.
  const undo = page.getByRole("button", { name: /^Undo/ });
  await open.getByRole("button", acceptIt).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(open).toHaveCount(0);
  const answerShown = page.getByRole("heading", { name: "No, in paper" });
  await expect(answerShown).toBeFocused();
  await expect(undo).toHaveCount(1);
  await undo.press("Enter");
  await expect(open).toContainText("The plan says: “Jars go in straw”.");
  await expect(answerShown).toBeFocused();
  // The record says the same, with the same press.
  await page.goto(`${app.url}&view=plan&record=plan:JARS`);
  await expect(toDo).toContainText(
    /Asked “Do jars go in straw\?”, you decided: No, in paper\.\s*The plan says: “Jars go in straw”\./,
  );
  await toDo.getByRole("button", acceptIt).focus();
  await page.keyboard.press("Enter");
  await expect(toDo).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Change status" }),
  ).toBeFocused();
  await expect(page.locator(".inspector-state")).toContainText(
    /decided[^]*accepted in Studio, today/,
  );
  console.log(
    "Asking GUI: asked from a record and from the search, taken back, refused and sent again, and found again; accessibility passed.",
  );
} finally {
  await close();
}
