// SPDX-License-Identifier: MIT
// What one says of a design, with photos: about nothing, about a record and
// about a line of a design. How one comes to have these: studio-first-use.
import { execFileSync } from "node:child_process";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect as baseExpect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { startStudio } from "../dist/studio/server.js";
import { savePlanItem } from "../dist/studio/service.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import {
  sayFeedback,
  writeToFeedback,
} from "../dist/architecture/feedback-change.js";
import { removePhoto } from "../dist/architecture/photos.js";
import { generateRecipe } from "../dist/editing/generate.js";
import { defaultRecipeOptions } from "../dist/editing/recipes.js";
import { browserExecutable, browserType } from "./browser-launch.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-said-journey-")),
  design = "work-budget.pym";
let app, browser;
try {
  // As after the first journey: a design in Git, one record, and a name.
  const source = generateRecipe("work", defaultRecipeOptions);
  await writeFile(join(root, design), source);
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("add", design);
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "Begin");
  app = await startStudio({ path: root });
  await savePlanItem(
    app.service,
    "",
    { ...newPlanItem(""), kind: "module", title: "Pricing rules" },
    "Add: Pricing rules",
    new AbortController().signal,
    undefined,
    "Set up in the test",
  );
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  await context.addInitScript(() => {
    localStorage.setItem("pymtheg-your-name", "Ivy");
  });
  const page = await context.newPage();
  await page.goto(app.url + "&view=home");
  // One says what one notices from where one is, also while typing, and goes on
  // there. What is not sent is kept.
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: "List", exact: true }).click();
  const filter = page.locator("[data-filter]:visible"),
    say = page.getByRole("region", { name: "Say something" }),
    seen = say.getByLabel("What did you see?");
  await filter.fill("pric");
  await filter.press("ControlOrMeta+.");
  await expect(seen).toBeFocused();
  await seen.fill("The price is 0.00\nThe total is right.");
  await page.keyboard.press("Escape");
  await expect(filter).toBeFocused();
  await expect(filter).toHaveValue("pric");
  await filter.press("ControlOrMeta+.");
  await expect(seen).toHaveValue("The price is 0.00\nThe total is right.");
  await page.route("**/api/questions/say", (route) =>
    route.fulfill({ status: 503, json: { error: "Busy." } }),
  );
  await seen.press("ControlOrMeta+Enter");
  await expect(say.getByRole("alert")).toHaveText("Not sent: Busy.");
  await page.unroute("**/api/questions/say");
  await seen.press("ControlOrMeta+Enter");
  await expect(say).toHaveCount(0);
  await expect(filter).toBeFocused();
  const justDone = page.getByRole("region", { name: "Just done" });
  await expect(justDone).toContainText("Said: The price is 0.00");
  // Taken back, the words are there to be sent anew.
  await justDone.getByRole("button", { name: /^Undo/ }).click();
  await expect(seen).toHaveValue("The price is 0.00\nThe total is right.");
  // Said as a question after all, the words go along; where one is begun it
  // stays, and so do they.
  const kind = say.getByRole("group", { name: "What it is" }),
    asks = kind.getByRole("button", { name: "A question" }),
    tells = kind.getByRole("button", { name: "Feedback" }),
    asked = say.getByLabel("Your question");
  await asks.click();
  await expect(asked).toHaveValue("The price is 0.00");
  await tells.click();
  await expect(seen).toHaveValue("The price is 0.00\nThe total is right.");
  await asks.click();
  await say.getByLabel("For").selectOption("person");
  await tells.click();
  await expect(seen).toHaveValue("");
  await seen.fill("Something else");
  await asks.click();
  await expect(asked).toHaveValue("The price is 0.00");
  await say.getByLabel("For").selectOption("agent");
  await tells.click();
  await expect(seen).toHaveValue("Something else");
  await seen.fill("");
  await asks.click();
  await tells.click();
  await expect(seen).toHaveValue("The price is 0.00\nThe total is right.");
  await seen.press("ControlOrMeta+Enter");
  await expect(say).toHaveCount(0);
  // Said twice it is one, and what was said first cannot be undone by it.
  await filter.press("ControlOrMeta+.");
  await seen.fill("The price is 0.00\nThe total is right.");
  await seen.press("ControlOrMeta+Enter");
  await expect(justDone).toContainText("Said before: The price is 0.00");
  await expect(justDone.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
  // It waits for an agent, who says that it is resolved; a person agrees.
  const talk = page.getByRole("button", { name: "Talk", exact: true }),
    list = page.getByRole("navigation", { name: "Talk" }),
    price = list.getByRole("button", { name: /The price is 0\.00/ });
  await talk.click();
  await expect(
    list.getByRole("region", { name: "Wait for others" }),
  ).toContainText("You said it · waits for an agent");
  await price.click();
  const { hash } = new URL(page.url());
  await writeToFeedback({
    root,
    question: new URLSearchParams(hash.slice(1)).get("question"),
    by: { name: "Claude", is: "agent" },
    words: "The price is read too late. Mended.",
    does: "resolves",
  });
  const thread = page.locator(".question-page");
  await expect(thread).toContainText("waits for you: is it resolved?");
  await expect(talk).toHaveAccessibleDescription("1 wait for you");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await thread.getByRole("button", { name: "Yes, resolved" }).click();
  await expect(thread).toContainText("You resolved it");
  await expect(list.getByRole("region", { name: "Resolved" })).toContainText(
    "You resolved it",
  );
  // Photos go with the words. What is no picture is refused, and one can be
  // taken out again; the others are there after a reload, as the words are.
  const pictures = [];
  for (const width of [300, 200, 100])
    pictures.push({
      name: `${width}.png`,
      mimeType: "image/png",
      buffer: await page.screenshot({
        clip: { x: 0, y: 0, width, height: 90 },
      }),
    });
  const chosen = say.getByRole("list", { name: "Photos that go along" });
  await page.keyboard.press("f");
  await seen.fill("The list jumps");
  await say.locator("input[type=file]").setInputFiles([
    ...pictures,
    {
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("No picture"),
    },
  ]);
  await expect(say.getByRole("alert")).toHaveText(
    "“notes.txt” is no picture that this browser can read.",
  );
  await expect(chosen.getByRole("img")).toHaveCount(3);
  await chosen.getByRole("button", { name: "Take photo 2 out" }).click();
  await page.reload();
  await expect(thread).toBeVisible();
  await page.keyboard.press("f");
  await expect(seen).toHaveValue("The list jumps");
  await expect(chosen.getByRole("img")).toHaveCount(2);
  // What is written while that is on its way is not sent, and stays, words and
  // photos. Undo writes nothing over it.
  const arrives = Promise.withResolvers();
  await page.route("**/api/questions/say", async (route) => {
    await arrives.promise;
    await route.continue();
  });
  await seen.press("ControlOrMeta+Enter");
  await page.keyboard.press("Escape");
  await page.keyboard.press("f");
  await seen.fill("");
  await say.locator("input[type=file]").setInputFiles(pictures[1]);
  await expect(chosen.getByRole("img")).toHaveCount(3);
  arrives.resolve();
  await expect(justDone).toContainText("Said: The list jumps");
  await page.unroute("**/api/questions/say");
  await expect(chosen.getByRole("img")).toHaveCount(3);
  await justDone.getByRole("button", { name: /^Undo/ }).click();
  await expect(justDone).toContainText("you have begun something else");
  for (let left = 3; left; left--)
    await chosen.getByRole("button", { name: "Take photo 1 out" }).click();
  await page.keyboard.press("Escape");
  await list.getByRole("button", { name: /The list jumps/ }).click();
  const small = thread.getByRole("button", { name: /^Photo .*The list jumps/ }),
    large = page.getByRole("dialog", { name: /^Photo/ });
  await expect(small).toHaveCount(2);
  await expect(small.locator("img")).toHaveCount(2);
  // One is seen large, the other a step from it. Escape and Back close it, and
  // one is where one was.
  const jumps = page.url();
  await small.first().click();
  await expect(large).toContainText("1 of 2");
  await expect(large.getByRole("img")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(large).toContainText("2 of 2");
  await page.keyboard.press("Escape");
  await expect(large).toHaveCount(0);
  await expect(small.last()).toBeFocused();
  await small.first().press("Enter");
  await expect(large).toBeVisible();
  await page.goBack();
  await expect(large).toHaveCount(0);
  await expect(small.first()).toBeFocused();
  expect(page.url()).toBe(jumps);
  // A reply can be a photo alone.
  await thread.locator("input[type=file]").setInputFiles(pictures[1]);
  await thread.getByRole("button", { name: "Reply" }).click();
  await expect(
    thread.getByRole("button", { name: /^Photo\. You/ }),
  ).toBeVisible();
  await expect(small).toHaveCount(2);
  // A person takes one into the design, or removes it: what comes of that is
  // said before. It is asked of that photo alone: removed elsewhere, no other
  // takes its place.
  const takes = large.getByRole("button", { name: "Take it into the design" }),
    removes = large.getByRole("button", { name: "Remove", exact: true });
  await small.first().click();
  await takes.click();
  await expect(large).toContainText("Git keeps it for good");
  const by = { name: "Ivy", is: "person" },
    jumping = new URLSearchParams(new URL(jumps).hash.slice(1)).get("question"),
    photo = await small.first().getAttribute("data-photo");
  await removePhoto({ root, question: jumping, photo, by });
  // The page hears of this at once, and of a file on this machine each minute.
  await writeToFeedback({
    root,
    question: jumping,
    by,
    words: "Took one out.",
  });
  await expect(large).toHaveCount(0);
  await expect(thread).toContainText("That photo is not here any more.");
  await expect(small).toHaveCount(1);
  // Escape leaves what was asked, however often: the photo stays large. In a
  // page where one has done little yet, the browser closes it by itself.
  // Nobody chose this one: it is shown as the first that waits.
  await page.goto(app.url + "&view=plan&show=questions");
  await page.reload();
  await small.first().click();
  for (const press of [takes, removes, takes]) {
    await press.press("Enter");
    await expect(large.locator(".photo-asks")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(large.locator(".photo-asks")).toHaveCount(0);
  }
  await expect(large).toBeVisible();
  // Another address leads there, whatever is open; Back is the page again.
  await page.evaluate(() => {
    location.hash = "#view=home";
  });
  await expect(large).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Next to build" }),
  ).toBeVisible();
  await page.goBack();
  await expect(thread).toBeVisible();
  await expect(page).toHaveURL(/show=questions/);
  await expect(large).toHaveCount(0);
  await small.first().click();
  // A double click asks, and does nothing.
  await takes.dblclick();
  await expect(large).toContainText("the design has 1 photo with it");
  await expect(large).toContainText("only on this machine");
  await large.getByRole("button", { name: "Not now" }).click();
  await removes.dblclick();
  await expect(large).toContainText("It goes from this machine, for good");
  await large.getByRole("button", { name: "Keep it" }).click();
  await takes.click();
  await large
    .locator(".photo-asks")
    .getByRole("button", { name: "Take it into the design" })
    .click();
  await expect(large).toContainText("goes with the design");
  await removes.click();
  await expect(large).toContainText("Git still has it in its history");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await large.getByRole("button", { name: "Remove it" }).click();
  await expect(large).toHaveCount(0);
  await expect(thread).toContainText("The photo is removed.");
  await expect(small).toHaveCount(0);
  // What was done to its photo has chosen it, for the page below as well.
  await expect(page).toHaveURL(new RegExp(`question=${jumping}$`));
  await expect(page.locator(".questions")).toHaveAttribute("data-open", "");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  // Said about a record, it is seen there, and in the list where it waits for
  // whoever looks; the thread is one press away, and Back is the record.
  const about = [{ of: "record", id: "R1" }];
  for (const words of ["The name is too short", "It is slow"])
    await sayFeedback({
      root,
      by: { name: "Claude", is: "agent" },
      words,
      about,
    });
  await page.getByRole("button", { name: "List", exact: true }).click();
  const row = page.locator(".plan-row").filter({ hasText: "R1" });
  await expect(row).toContainText(/to build.*waits for you/);
  await row.click();
  const saidHere = page.getByRole("region", { name: "Said about it" });
  await expect(saidHere.getByRole("link")).toHaveText([
    "The name is too short",
    "It is slow",
  ]);
  await saidHere.getByRole("link", { name: "It is slow" }).press("Enter");
  await thread.getByRole("button", { name: "It is resolved" }).click();
  await expect(thread).toContainText("You resolved it");
  // Resolved meanwhile, it is among those; answered, it has moved down.
  await page.goBack();
  await expect(
    saidHere.getByRole("link", { name: "It is slow" }),
  ).toBeFocused();
  await expect(saidHere).toContainText("You resolved it");
  for (let n = 1; n < 6; n++)
    await sayFeedback({
      root,
      by: { name: "Claude", is: "agent" },
      words: `Remark ${n}`,
      about,
    });
  await expect(saidHere).toContainText("1 more");
  const short = saidHere.getByRole("link", { name: "The name is too short" });
  await short.press("Enter");
  await thread.getByLabel("Your word to it").fill("Which one?");
  await thread.getByRole("button", { name: "Reply" }).click();
  await expect(thread).toContainText("Which one?");
  await page.goBack();
  await expect(short).toBeFocused();
  await expect(saidHere).toContainText("waits for an agent");
  // Said about a line of a design, it has a flag there, which goes with the
  // line. The bottom line lists all that is said in the file.
  const lines = source.split("\n"),
    alone = lines.findIndex(
      (one, at) =>
        at > 0 &&
        one.trim() &&
        // Not broken into two rows.
        one.length < 40 &&
        lines.filter((other) => other.trim() === one.trim()).length === 1,
    );
  for (const [words, line] of [
    ["This line is hard to read", alone + 1],
    ["This file is long", undefined],
  ])
    await sayFeedback({
      root,
      by: { name: "Claude", is: "agent" },
      words,
      about: [{ of: "file", path: design, ...(line ? { line } : {}) }],
    });
  // One that is not there is said, and no other opens in its place.
  await page.goto(new URL("/#view=designs&file=gone.pym", app.url).href);
  await expect(
    page.getByRole("heading", { name: "There is no design gone.pym here" }),
  ).toBeVisible();
  await expect(page.locator(".cm-content")).toHaveCount(0);
  await expect(page.locator(".file-row.selected")).toHaveCount(0);
  // Somebody makes it meanwhile: back at the window it opens.
  const rows = page.locator(".file-row"),
    comesBack = () =>
      page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await writeFile(join(root, "gone.pym"), "rule Late(n: Nat) -> Bool = n > 2;");
  await comesBack();
  await expect(page.locator(".cm-content")).toContainText("rule Late");
  // It is called something else elsewhere. Back leads to a name that is not
  // there any more, and the list has the new one alone.
  await page.goto(new URL(`/#view=designs&file=${design}`, app.url).href);
  await expect(page.locator(".cm-content")).not.toContainText("rule Late");
  await rename(join(root, "gone.pym"), join(root, "moved.pym"));
  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "There is no design gone.pym here" }),
  ).toBeVisible();
  await expect(rows.filter({ hasText: "moved.pym" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "gone.pym" })).toHaveCount(0);
  // It was only read: nothing of it is kept for after a reload.
  await page.goForward();
  await expect(rows.filter({ hasText: design })).toHaveClass(/selected/);
  await expect(page.locator(".statusbar")).toContainText("No unsaved draft");
  await page.reload();
  await expect(rows.filter({ hasText: "moved.pym" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "gone.pym" })).toHaveCount(0);
  await expect(page.getByText(/Recovered \d+ unsaved/)).toHaveCount(0);
  await page.goto(
    new URL(`/#view=designs&file=${design}&side=text`, app.url).href,
  );
  const flags = page.locator(".said-signs svg"),
    inFile = page.getByRole("button", { name: /2 said here/ }),
    ofFile = page.getByRole("group", { name: "Said in this file" });
  await expect(flags).toHaveCount(1);
  await inFile.press("Enter");
  await expect(ofFile).toContainText(`line ${alone + 1}`);
  await expect(ofFile).toContainText("of the whole file");
  await page.keyboard.press("Escape");
  await expect(inFile).toBeFocused();
  const text = page.getByRole("textbox", { name: "Specification source" });
  await text.press("ControlOrMeta+Home");
  await page.keyboard.press("Enter");
  await expect(flags).toHaveCount(1);
  await inFile.press("Enter");
  await expect(ofFile).toContainText(`line ${alone + 2}`);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.keyboard.press("Escape");
  await flags.click();
  await expect(thread).toContainText("This line is hard to read");
  await page.goBack();
  await expect(flags).toHaveCount(1);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  // Whatever is done to the line, the flag and the list say the same of it.
  const flagged = () =>
    page.evaluate(() => {
      const top = (one) => Math.round(one.getBoundingClientRect().top);
      const numbers = new Map(
        [...document.querySelectorAll(".cm-lineNumbers .cm-gutterElement")]
          .filter((one) => one.style.visibility !== "hidden")
          .map((one) => [top(one), Number(one.textContent)]),
      );
      return [...document.querySelectorAll(".said-signs svg")].map((flag) =>
        numbers.get(top(flag.closest(".cm-gutterElement"))),
      );
    });
  const at = alone + 2,
    mod = "ControlOrMeta+",
    found = [],
    meant = [];
  for (const [edit, keys, line, orElse] of [
    ["duplicated", ["Shift+Alt+ArrowDown"], null, "2 lines have these words"],
    ["one of the two deleted", [`${mod}Shift+K`], at],
    ["cut", ["Home", "Shift+ArrowDown", `${mod}x`], null, "its line is gone"],
    ["pasted at the top", [`${mod}Home`, `${mod}v`], 1],
    ["edited", ["ArrowUp", "End", "x"], 1],
    ["the edited one moved down", ["Alt+ArrowDown"], 2],
    ["a line above the edited one", ["Home", "Enter"], 3],
    [
      "the edited one deleted, beside another with its words",
      ["End", "Shift+Alt+ArrowDown", `${mod}Shift+K`],
      null,
      "its line is gone",
    ],
    ["pasted again", [`${mod}Home`, `${mod}v`], 1],
    ["edited again", ["ArrowUp", "End", "x"], 1],
  ]) {
    await text.focus();
    for (const key of keys) await page.keyboard.press(key);
    const flagsNow = await flagged();
    await inFile.press("Enter");
    const list = await ofFile.innerText();
    await page.keyboard.press("Escape");
    const says = orElse ?? `line ${line} ·`;
    found.push([edit, flagsNow, list.includes(says) ? says : list]);
    meant.push([edit, line ? [line] : [], says]);
  }
  expect(found).toEqual(meant);
  // Back leads to the line, however far down it is.
  await text.press(`${mod}Home`);
  await page.keyboard.insertText("\n".repeat(300));
  await inFile.press("Enter");
  await ofFile.getByRole("link", { name: "This line is hard to read" }).click();
  await expect(thread).toContainText("This line is hard to read");
  await page.goBack();
  await expect(flags).toBeInViewport();
  console.log(
    "What one says: kept, sent, taken back, resolved, with photos, about a record and about a line, accessibility passed.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
