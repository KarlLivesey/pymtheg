// SPDX-License-Identifier: MIT
// The code graph screen: a project's folders, a file's declarations with their
// source, who uses one, and the search. From a declaration on to its callers
// and the index behind it all: studio-code-graph-calls.
import assert from "node:assert/strict";
import { expect as baseExpect } from "@playwright/test";
import { openCodeGraph } from "./browser-code-graph.ts";
import { switchedRoute } from "./browser-intercept.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  {
    app,
    browser,
    page,
    close,
    graph,
    node,
    open,
    side,
    chosen,
    line,
    ofFile,
    search,
    find,
    found,
    more,
    withoutClipboard,
  } = await openCodeGraph();
const firstSave = {};
firstSave.asked = new Promise((resolve) => (firstSave.heard = resolve));
firstSave.answered = new Promise((resolve) => (firstSave.answer = resolve));
try {
  const saves = await switchedRoute(
    page,
    "**/api/preferences",
    async (route) => {
      saves.off();
      firstSave.heard();
      await firstSave.answered;
      await route.fallback();
    },
  );
  // The browser's own Back goes through the levels.
  const back = { click: () => page.goBack(), press: () => page.goBack() };
  // Choosing one never moves a row: a second click hits the same one.
  const tops = () =>
    graph
      .locator(":is(.file-inside, .folder-rows) [data-row]")
      .evaluateAll((rows) =>
        rows.map((row) => row.getBoundingClientRect().top),
      );
  const staysWhenChosen = async (id, neighbour) => {
    await expect(node(neighbour)).toBeVisible();
    const before = await tops();
    await node(id).click();
    await expect(
      graph
        .getByRole("listitem")
        .filter({ has: page.locator(`[data-row="${neighbour}"]`) }),
    ).toContainText("uses it");
    assert.deepEqual(await tops(), before);
    await page.keyboard.press("Escape");
  };
  await staysWhenChosen("sample.ts", "renamed.ts");
  // A file is its text, with who uses it at the lines. A press tells of what is
  // declared there, and the line stays where it is.
  await node("busy.ts").dblclick();
  await expect(page.locator(".code-graph-crumbs strong")).toHaveText("busy.ts");
  const base = line("function base()");
  await expect(base).toContainText("used in 1 test file");
  const { y } = await base.boundingBox();
  await base.click({ position: { x: 40, y: 8 } });
  await expect(side).toContainText("Function, line 1");
  await expect(chosen).toContainText("export function base()");
  assert.equal((await base.boundingBox()).y, y);
  // An open side follows the keys, and the next press.
  await page.keyboard.press("ArrowDown");
  await expect(side.getByRole("heading", { level: 2 })).toHaveText("user0");
  // One's own editor opens it by an address that one sets once: until then the
  // menu leads to where that is done, and nothing else speaks of it.
  const inEditor = side.getByRole("link", { name: "Open in your editor" });
  await expect(inEditor).toHaveCount(0);
  await side.getByRole("button", { name: "More to do with it" }).click();
  await page.getByRole("menuitem", { name: "Open in your editor" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" }),
    editor = settings.getByRole("combobox", { name: "Your editor" }),
    address = settings.getByRole("textbox", { name: "Address of your editor" }),
    tryIt = settings.getByRole("link", { name: "Try it with busy.ts" });
  await expect(editor).toBeFocused();
  await expect(address).toHaveCount(0);
  await editor.selectOption("VS Code");
  await expect(tryIt).toHaveAttribute("href", /^vscode:.*\/busy\.ts:1$/);
  const status = settings.getByRole("status");
  await expect(status).toContainText("Kept");
  // Another one, and back before that is kept: the last one stays.
  saves.on();
  await editor.selectOption("Nova");
  await firstSave.asked;
  await editor.selectOption("VS Code");
  await expect(status).toHaveText("");
  // Closed and opened meanwhile it has that one, and leaving it changes nothing.
  const shut = settings.getByRole("button", { name: "Close", exact: true }),
    openSettings = page.getByRole("button", { name: "Settings", exact: true });
  await shut.click();
  await openSettings.click();
  await expect(editor).toHaveValue("VS Code");
  firstSave.answer();
  await editor.focus();
  await shut.click();
  await expect(inEditor).toHaveAttribute("href", /^vscode:/);
  const started = await (await fetch(new URL("/", app.url))).text();
  assert.match(started, /data-editor="vscode:/);
  await openSettings.click();
  // Only of another one is the address asked for, and until it is written the
  // one before stays.
  await editor.selectOption("Another editor");
  await expect(status).toHaveText("");
  await expect(settings).toContainText(
    "Until you write its address, VS Code stays your editor.",
  );
  await address.fill("javascript:{file}");
  await expect(tryIt).toHaveCount(0);
  await address.press("Enter");
  await expect(settings.getByRole("status")).toContainText("opens no editor");
  await address.fill("editor://open?at={line}&file={file}");
  await address.press("Enter");
  await expect(settings.getByRole("status")).toContainText("Kept");
  await shut.click();
  // What was written stays as it is, and is shown as what it is.
  await openSettings.click();
  await expect(editor).toHaveValue("another");
  await expect(address).toHaveValue("editor://open?at={line}&file={file}");
  await shut.click();
  await expect(inEditor).toHaveAttribute(
    "href",
    /^editor:\/\/open\?at=\d+&file=\/.*\/busy\.ts$/,
  );
  await line("function user1()").click({ position: { x: 40, y: 8 } });
  await expect(side.getByRole("heading", { level: 2 })).toHaveText("user1");
  // Words that are marked to be copied are no press.
  await page.keyboard.press("Escape");
  await expect(side).toHaveCount(0);
  await line("function user3()").dblclick({ position: { x: 40, y: 8 } });
  assert.notEqual(await page.evaluate(() => `${getSelection()}`), "");
  await expect(side).toHaveCount(0);
  await page.goBack();
  // The text that had the focus is gone: the row that led to it has it again.
  await expect(node("busy.ts")).toBeFocused();
  // What one chooses is shown beside the list, first what it says of itself.
  await node("sample.ts").press("Space");
  await expect(
    graph
      .getByRole("complementary", { name: "About sample.ts" })
      .getByRole("heading", { level: 2 }),
  ).toHaveText("sample.ts");
  await open("sample.ts");
  await expect(graph.getByRole("heading", { level: 2 })).toHaveText(
    "sample.ts has 11 lines",
  );
  await expect(graph).toContainText("Used by renamed.ts and 1 test file.");
  // What it uses, and where that is not known, is one press away; from there
  // one goes to the line.
  await ofFile("Who uses it, and what it uses");
  await expect(side).toBeFocused();
  await expect(side).toContainText(
    "What is imported here leads to no code that was read.",
  );
  await side.getByRole("button", { name: "3", exact: true }).first().click();
  await expect(graph.locator(".text-at")).toContainText("unknownCall");
  // On a phone what one chooses takes the text's place, and the focus goes
  // there and back again.
  await side.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  const reads = line("function readValue()");
  await reads.click({ position: { x: 40, y: 8 } });
  const toFile = graph.getByRole("button", { name: "← sample.ts" });
  await expect(side).toBeFocused();
  await expect(reads).toBeHidden();
  // A drawing there has only the chosen one and what goes with it.
  await more("Draw it");
  const boxes = graph.locator(".code-graph-node");
  await expect(boxes.filter({ hasText: "readValue" })).toBeVisible();
  assert.ok((await boxes.count()) <= 8);
  await page.goBack();
  await toFile.press("Enter");
  await expect(reads).toBeVisible();
  await expect(graph.getByRole("textbox")).toBeFocused();
  // A line that passes a box goes beside it.
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
  });
  phone.setDefaultTimeout(0);
  const drawFound = async (words, name) => {
    await phone.goto("about:blank");
    await phone.goto(app.url + "&view=code");
    await search(words, phone);
    await phone
      .getByRole("listbox", { name: "Found" })
      .getByRole("option", { name })
      .first()
      .click();
    await phone.getByRole("button", { name: "More to do with it" }).click();
    await phone.getByRole("menuitem", { name: "Draw it" }).click();
  };
  await drawFound("validate", /^validate.*rules/s);
  await expect(phone.locator(".code-graph-edge")).toHaveCount(3);
  const behind = () =>
    phone.getByRole("button", { name: /^validate, / }).evaluate((node) => {
      const box = node.querySelector("rect").getBoundingClientRect();
      return [...document.querySelectorAll(".code-graph-edge")].filter(
        (line) => {
          const at = line.getScreenCTM();
          return Array.from({ length: 101 }, (_, i) =>
            line
              .getPointAtLength((line.getTotalLength() * i) / 100)
              .matrixTransform(at),
          ).some(
            ({ x, y }) =>
              x > box.left &&
              x < box.right &&
              y > box.top + 2 &&
              y < box.bottom - 2,
          );
        },
      ).length;
    });
  assert.equal(await behind(), 0);
  // A field has no box: the declaration that holds it is drawn.
  await drawFound("items", /^Cart\.items/);
  await expect(phone.getByRole("button", { name: /^Cart, / })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await phone.close();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await line("function other()").click({ position: { x: 40, y: 8 } });
  await expect(chosen).toContainText("unknownCall");
  // An address can outlive its file: that is said, with the way on.
  const here = page.url();
  for (const drawn of ["", "&drawn=1"]) {
    await page.evaluate((drawn) => {
      location.hash = `#view=code&graph=file&file=service/gone.go${drawn}`;
    }, drawn);
    await expect(page).toHaveURL(new RegExp(`gone\\.go${drawn}$`));
    await expect(graph).toContainText("service/gone.go is not in the index");
  }
  await graph.getByRole("button", { name: "Go to service" }).click();
  await expect(node("main.go")).toBeVisible();
  for (let i = 0; i < 3; i++) await page.goBack();
  await expect(page).toHaveURL(here);
  // Who uses it in the same file is told with the line, and that leads there;
  // Back leads to the line one came from, and its side.
  await page.evaluate(() => {
    location.hash = "#view=code&graph=file&file=steps.ts";
  });
  await expect(line("function step0()")).toContainText("used in this file");
  await line("function step0()").click({ position: { x: 40, y: 8 } });
  await side.getByRole("link", { name: "step120" }).click();
  await expect(graph.locator(".text-at")).toContainText("step0();");
  await expect(line("function step120()")).toBeInViewport();
  await page.goBack();
  await expect(side.getByRole("heading", { level: 2 })).toHaveText("step0");
  await expect(line("function step0()")).toBeInViewport();
  // One beyond the first part of a drawing is drawn as well.
  await page.getByRole("textbox").press("End");
  await page.keyboard.press("Control+End");
  await line("function step120()").click({ position: { x: 40, y: 8 } });
  await more("Draw it");
  await expect(
    graph.locator(".code-graph-node").filter({ hasText: "step120" }),
  ).toBeVisible();
  await page.goBack();
  // A press before it is known what is declared there holds until it is, and
  // the last one counts. Of two in a line it is the one that was pressed.
  let letNames;
  const namesHeld = new Promise((resolve) => (letNames = resolve));
  const names = "**/api/code-graph/file-names?path=pair.ts";
  await page.route(names, async (route) => {
    await namesHeld;
    await route.continue();
  });
  await page.evaluate(() => {
    location.hash = "#view=code&graph=file&file=pair.ts";
  });
  const both = line("export const first");
  await expect(both).toBeVisible();
  /** On the letters of a word, or of its `nth` place in the line. */
  const pressOn = async (words, at = both, nth = 0) => {
    const { x, y } = await at.evaluate(
      (line, [words, nth]) => {
        const letters = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let from = -1;
        for (let i = 0; i <= nth; i++)
          from = line.textContent.indexOf(words, from + 1);
        for (let at = letters.nextNode(); at; at = letters.nextNode()) {
          if (from < at.data.length) {
            const range = document.createRange();
            range.setStart(at, from);
            range.setEnd(at, from + 1);
            const box = range.getBoundingClientRect();
            return { x: box.x + box.width - 1, y: box.y + box.height / 2 };
          }
          from -= at.data.length;
        }
      },
      [words, nth],
    );
    await page.mouse.click(x, y);
  };
  const called = side.getByRole("heading", { level: 2 });
  // Whatever one does after it counts, and not the press: nothing opens later.
  await pressOn("first");
  await expect(graph.locator(".text-at")).toContainText("second");
  await ofFile("Who uses it, and what it uses");
  await expect(called).toHaveText("pair.ts");
  letNames();
  await expect(both).toContainText("first: used in takes.ts");
  await expect(called).toHaveText("pair.ts");
  await side.press("Escape");
  await expect(side).toHaveCount(0);
  // The keys as well; and of two presses the last one.
  for (const [does, opens] of [
    [() => page.keyboard.press("Escape"), null],
    [() => page.keyboard.press("ArrowDown"), null],
    [() => pressOn("first"), "first"],
    [() => pressOn("second = 2"), "second"],
  ]) {
    let letAgain;
    const heldAgain = new Promise((resolve) => (letAgain = resolve));
    await page.unroute(names);
    await page.route(names, async (route) => {
      await heldAgain;
      await route.continue().catch(() => {});
    });
    await page.reload();
    await expect(both).toBeVisible();
    await pressOn("second = 2");
    await expect(graph.locator(".text-at")).toContainText("second");
    await does();
    letAgain();
    await expect(both).toContainText("first: used in takes.ts");
    if (opens) {
      await expect(called).toHaveText(opens);
      // That is where one is now: Enter is of it, and no longer of the line.
      await page.keyboard.press("Enter");
      await expect(called).toHaveText(opens);
    } else await expect(side).toHaveCount(0);
  }
  await pressOn("first");
  await expect(called).toHaveText("first");
  await page.unroute(names);
  await page.keyboard.press("ArrowDown");
  await expect(called).toHaveText("second");
  // By the keys alone it is underlined where it is declared, and not where the
  // other has the same word.
  await page.keyboard.press("Escape");
  const underlined = graph.locator(".text-here");
  await expect(underlined).toHaveText("second");
  assert.equal(
    await underlined.evaluate((one) => {
      const before = document.createRange();
      before.setStart(one.closest(".cm-line"), 0);
      before.setEndBefore(one);
      return before.toString();
    }),
    'export const first = "second", ',
  );
  await expect(graph).not.toContainText("The file has changed");
  // The letters of one name are not those of another.
  const box = line("class Box {");
  await pressOn("#open", box);
  await expect(called).toHaveText("#open");
  await pressOn("open()", box, 1);
  await expect(called).toHaveText("open");
  await page.goBack();
  await expect(called).toHaveText("step120");
  await page.goBack();
  await expect(page).toHaveURL(here);
  await expect(chosen).toContainText("unknownCall");
  // Before what one chose there is the line one had come for, before that the
  // file, and then the folder. The address has the line only as long.
  assert.doesNotMatch(page.url(), /line=/);
  await back.click();
  await expect(graph.locator(".text-at")).toContainText("unknownCall");
  await back.click();
  await expect(graph.locator(".text-at")).toHaveCount(0);
  await back.click();
  await expect(node("sample.ts")).toHaveAttribute("aria-current", "true");
  // A method called through its interface alone: that nobody calls it for
  // certain is not all that is known.
  await find("Drawer.find", /^Drawer\.find/);
  const may = graph.getByRole("region", { name: "Calls that may lead here" });
  await expect(side).toContainText("Nothing uses it for certain.");
  await expect(may).toContainText(
    "2 may: calls of Shelf.find, which this answers.",
  );
  // One that only shares the name is no reason to think so, but is told.
  await expect(may.locator(".muted")).toHaveText(
    "1 more call uses the name find; what it calls is not known.",
  );
  // They are rows as the certain ones are, those with a reason first.
  await may.getByRole("button", { name: "Show the calls" }).click();
  const finders = graph.getByRole("region", { name: "Who uses find" });
  await expect(finders).toContainText("Nothing uses it for certain.");
  await expect(finders).toContainText(
    "2 may: calls of Shelf.find, which this answers.",
  );
  const asks = finders.getByRole("button", { name: /^may: ask/ });
  await expect(asks).toContainText(
    'export function ask(shelf: Shelf) { const find = shelf.find("a"); return find; }',
  );
  // The call is marked, not the variable of its name.
  await expect(asks.locator("mark + span")).toHaveText('("a"); return find; }');
  // The first there is has the focus; from a map of two links away the button
  // leads to the list as well.
  await expect(asks).toBeFocused();
  await page.getByLabel("Links away").selectOption("2");
  await may.getByRole("button", { name: "Show the calls" }).click();
  await expect(asks).toBeFocused();
  await back.click();
  await expect(may).toBeVisible();
  await back.click();
  await expect(asks).toBeFocused();
  await finders.getByRole("button", { name: /^▸ 1 more call uses/ }).click();
  const guess = finders.getByRole("button", { name: /^not known: guess/ });
  // The same line stands under a reason too: only this one opens.
  await guess.press("Enter");
  await expect(finders.locator('[aria-current="true"]')).toHaveCount(1);
  await expect(
    graph.getByRole("region", { name: "Code of guess" }),
  ).toContainText("sample.ts:7");
  await page.keyboard.press("ArrowRight");
  await expect(
    graph.getByRole("region", { name: "Who uses guess" }),
  ).toBeVisible();
  await back.click();
  await expect(guess).toBeFocused();
  await back.click();
  await expect(may).toBeVisible();
  // Several calls of one function are one row, opened to each; tests are told
  // by their number, and by name once asked for.
  await find("readValue", /^readValue/);
  await side.getByRole("button", { name: /that use it$/ }).click();
  const readers = graph.getByRole("region", { name: "Who uses readValue" });
  await expect(readers).toContainText("3 calls in 2 files.");
  const renamed = readers.getByRole("button", { name: /^renamed/ });
  await expect(renamed.locator("mark")).toHaveText("get");
  await expect(renamed.locator("mark + span")).toHaveText("() + readValues; }");
  const twice = readers.getByRole("button", { name: /^twice/ });
  await expect(twice).toContainText("2 times");
  await twice.press("Enter");
  await page.keyboard.press("ArrowDown");
  await expect(
    graph.getByRole("region", { name: "Code of twice" }),
  ).toContainText("sample.ts:10");
  await expect(readers).not.toContainText("checks");
  // Going on keeps the way one looks, and the button says so.
  await page.keyboard.press("ArrowRight");
  await graph.getByRole("button", { name: "What it uses" }).click();
  await graph
    .getByRole("region", { name: "What twice uses" })
    .getByRole("button", { name: /^readValue/ })
    .press("Enter");
  await graph.getByRole("button", { name: /^What readValue uses/ }).click();
  await expect(
    graph.getByRole("region", { name: "What readValue uses" }),
  ).toBeVisible();
  for (let i = 0; i < 3; i++) await back.click();
  await readers.getByRole("button", { name: "1 use in tests" }).click();
  await expect(readers.getByRole("button", { name: /^checks/ })).toBeVisible();
  await back.click();
  await expect(side.getByRole("heading", { level: 2 })).toHaveText("readValue");
  await back.click();
  await expect(may).toBeVisible();
  // Beyond the first page and in tests: all can be reached, and Back and a
  // reload come to the same line of the same list.
  await find("base", /^base/);
  await side.getByRole("button", { name: /that use it$/ }).click();
  const busy = graph.getByRole("region", { name: "Who uses base" });
  const inTests = busy.getByRole("button", { name: /^checksBase/ });
  // Where counting stopped, a folder without any is not said to have none.
  await expect(busy).toContainText("1,000 calls or more use the name base");
  await page.evaluate(() => (location.hash += "&under=service"));
  await expect(busy).toContainText(
    "Only the first 1,000 uncertain calls were looked at: none of them is in service.",
  );
  await back.click();
  const tests = busy.getByRole("button", { name: "1 use in tests" });
  await tests.click();
  await expect(inTests).toBeVisible();
  await busy.getByRole("button", { name: /^Show more: 1 is not/ }).click();
  const last = busy.getByRole("button", { name: /^last/ });
  await expect(last).toBeFocused();
  await expect(last).toContainText("3 times");
  await last.press("Enter");
  const second = busy.getByRole("button", { name: /^line 54/ });
  await page.keyboard.press("ArrowDown");
  await expect(second).toHaveAttribute("aria-current", "true");
  await expect(busy.locator('[aria-current="true"]')).toHaveCount(1);
  await page.keyboard.press("ArrowRight");
  await expect(
    graph.getByRole("region", { name: "Who uses last" }),
  ).toBeVisible();
  await back.click();
  await expect(second).toBeFocused();
  await expect(inTests).toBeVisible();
  await page.reload();
  await expect(second).toBeFocused();
  await expect(inTests).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(second).toHaveCount(0);
  await expect(last).toBeFocused();
  await expect(busy.locator('[tabindex="0"]')).toHaveCount(1);
  await back.click();
  await back.click();
  await expect(may).toBeVisible();
  await back.click();
  await expect(node("sample.ts")).toHaveAttribute("aria-current", "true");
  // The search by keys alone. It begins where one is in the code, and one key
  // goes on from there to everything.
  const everything = page.getByRole("combobox", { name: "Search everything" }),
    answer = page.getByRole("search", { name: "Search everything" });
  await page.keyboard.press("/");
  await everything.fill("ComputeTotal");
  await expect(found.first()).toContainText("ComputeTotal");
  await page.keyboard.press("Enter");
  await expect(chosen.first()).toContainText("func ComputeTotal");
  await expect(side.getByRole("heading", { level: 2 })).toHaveText(
    "ComputeTotal",
  );
  await page.keyboard.press("/");
  await everything.fill("readValue");
  await expect(answer).toContainText(
    "Nothing in service/pricing/total.go matches “readValue”.",
  );
  await page.keyboard.press("Enter");
  await expect(found.first()).toContainText("readValue");
  await page.keyboard.press("Escape");
  await expect(answer).toHaveCount(0);
  await back.click();
  await expect(node("service")).toBeVisible();
  // While the next answer is awaited, and after it, nothing found for other
  // words is offered.
  await node("service").click();
  await search("sums item prices");
  await expect(found.first()).toContainText("ComputeTotal");
  let letGo;
  const held = new Promise((resolve) => (letGo = resolve));
  await page.route("**/api/search?in=code&q=nowhere*", async (route) => {
    await held;
    await route.continue();
  });
  await everything.fill("nowhere at all");
  await expect(answer).toContainText("Still searching in");
  await expect(found).toHaveCount(0);
  letGo();
  await expect(answer).toContainText("Nothing matches “nowhere at all”.");
  await expect(answer.getByRole("status")).toHaveText(/^Nothing matches/);
  await expect(answer.locator('[aria-selected="true"]')).toContainText(
    "New record",
  );
  await page.unroute("**/api/search?in=code&q=nowhere*");
  await page.keyboard.press("Escape");
  // By what a note says, by a name that is nearly so, and by a place.
  await search("sums item prices");
  await expect(found.first()).toContainText("ComputeTotal");
  await everything.fill("old.ComputeTotal");
  await expect(answer).toContainText(
    "Nothing is called old.ComputeTotal. This comes close:",
  );
  await expect(found.first()).toContainText("ComputeTotal");
  await everything.fill("service/pricing/total.go:4:6");
  await expect(found.first()).toContainText("service/pricing/total.go:4");
  await page.keyboard.press("Enter");
  await expect(chosen.first()).toContainText("func ComputeTotal");
  // Clipboard access is optional. The fallback still gives the exact ID.
  await withoutClipboard();
  await more("Copy selector");
  const manual = graph.getByLabel("Copy selector manually");
  await expect(manual).toBeFocused();
  const selector = await manual.inputValue();
  assert.deepEqual(
    await manual.evaluate((field) => [
      field.selectionStart,
      field.selectionEnd,
    ]),
    [0, selector.length],
  );
  assert.match(selector, /^symbol:[a-f0-9]{64}$/);
  await more("Copy location");
  const location = graph.getByLabel("Copy location manually");
  await expect(location).toBeFocused();
  await expect(location).toHaveValue("service/pricing/total.go:4");
  // What was copied finds it again.
  for (const pasted of [await location.inputValue(), selector]) {
    await search(pasted);
    await expect(found.first()).toContainText("ComputeTotal");
    await page.keyboard.press("Escape");
  }
  await back.click();
  // A field folded into its type on the canvas still has its own source.
  await find("items", /^Cart\.items/);
  await expect(chosen).toContainText("items []int");
  // The same as a drawing, for who asks for it.
  await ofFile("Draw it");
  await expect(graph.locator(".code-graph-source")).toContainText(
    "items []int",
  );
  await expect(
    graph.locator(".code-graph-node.dim, .code-graph-edge.dim"),
  ).toHaveCount(0);
  // Tabbing back into the zoomed graph reveals the focused node without
  // replacing the selected declaration or its source.
  const zoomIn = graph.getByRole("button", { name: "Zoom in" });
  await zoomIn.click({ clickCount: 6 });
  await zoomIn.press("Shift+Tab");
  await expect(graph.locator(".code-graph-node:focus rect")).toBeInViewport({
    ratio: 1,
  });
  await graph.getByRole("button", { name: "Fit", exact: true }).click();
  await expect(graph.locator(".code-graph-source")).toContainText(
    "items []int",
  );
  await back.click();
  await expect(line("type Cart struct")).toBeVisible();
  await back.click();
  console.log(
    "The code graph opens folders, files and declarations with their source, says who uses them, and finds them.",
  );
} finally {
  await close();
}
