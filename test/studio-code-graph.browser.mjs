// SPDX-License-Identifier: MIT
// The code graph screen: a project's folders, a file's declarations with their
// source, who uses one, and the search. From a declaration on to its callers
// and the index behind it all: studio-code-graph-calls.
import assert from "node:assert/strict";
import { expect as baseExpect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { openCodeGraph } from "./browser-code-graph.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  {
    root,
    app,
    browser,
    page,
    close,
    graph,
    node,
    open,
    panel,
    inFile,
    search,
    find,
    found,
    more,
    withoutClipboard,
  } = await openCodeGraph();
try {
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
  await node("busy.ts").dblclick();
  await expect(page.locator(".code-graph-crumbs strong")).toHaveText("busy.ts");
  const idOf = (name) =>
    graph
      .locator(".file-inside [data-row]")
      .filter({ hasText: new RegExp(`^${name} `) })
      .getAttribute("data-row");
  // Once what goes with it is read, no line comes or goes above the rows.
  await expect(graph).toContainText("Choose one to see more");
  await staysWhenChosen(await idOf("base"), await idOf("last"));
  await page.goBack();
  // What one chooses is shown beside the list, first what it says of itself.
  await node("sample.ts").press("Space");
  await expect(
    graph
      .getByRole("complementary", { name: "About sample.ts" })
      .getByRole("heading", { level: 2 }),
  ).toHaveText("sample.ts");
  await open("sample.ts");
  // The file reads as a list: who uses it, what is in it, what it uses, and
  // where that is not known.
  const usesOfFile = graph.getByRole("region", { name: "It uses" });
  await expect(usesOfFile).toContainText(/links? not known/);
  const uses = graph.getByRole("region", { name: "Uses this" });
  await expect(uses).toContainText("In 1 test file");
  await inFile.filter({ hasText: "readValue" }).press("Space");
  await expect(
    uses.getByRole("listitem").filter({ hasText: "renamed" }),
  ).toHaveAttribute("data-goes", "true");
  await expect(inFile.filter({ hasText: "twice" })).toContainText("uses it");
  // On a phone what one chooses takes the file's place, and the focus goes
  // there and back again.
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  const readRow = inFile.filter({ hasText: "readValue" });
  await expect(uses.locator("summary")).toHaveText(/^Used from \d files$/);
  await readRow.press("Enter");
  const toFile = graph.getByRole("button", { name: "← sample.ts" });
  await expect(toFile).toBeFocused();
  await expect(readRow).toBeHidden();
  // A drawing there has only the chosen one and what goes with it.
  await graph.getByRole("button", { name: "Draw it" }).press("Enter");
  const boxes = graph.locator(".code-graph-node");
  await expect(boxes.filter({ hasText: "readValue" })).toBeVisible();
  assert.ok((await boxes.count()) <= 8);
  await page.goBack();
  await toFile.focus();
  await toFile.press("Enter");
  await expect(readRow).toBeFocused();
  await expect(graph.getByRole("button", { name: "Draw it" })).toHaveCount(0);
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
    await phone.getByRole("button", { name: "Draw it" }).click();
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
  await inFile.filter({ hasText: "other" }).press("Space");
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
  // What goes with the chosen one on another page is not left unsaid.
  await page.evaluate(() => {
    location.hash = "#view=code&graph=file&file=steps.ts";
  });
  await inFile.filter({ hasText: /^step0 / }).press("Space");
  await expect(graph).toContainText("Other pages use it, too");
  await page.goBack();
  await expect(page).toHaveURL(here);
  await expect(graph.locator(".code-graph-source")).toContainText(
    "unknownCall",
  );
  await expect(usesOfFile).toContainText(
    "What is imported here leads to no code that was read.",
  );
  await back.click();
  await expect(node("sample.ts")).toHaveAttribute("aria-current", "true");
  // A method called through its interface alone: that nobody calls it for
  // certain is not all that is known.
  await find("Drawer.find", /^Drawer\.find/);
  const may = panel.getByRole("region", { name: "Calls that may lead here" });
  await expect(may).toContainText(
    "No call leads here for certain. 2 may: calls of Shelf.find, which this answers.",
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
  await panel.getByRole("button", { name: "Who uses this" }).click();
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
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText(
    "readValue",
  );
  await back.click();
  await expect(may).toBeVisible();
  // Beyond the first page and in tests: all can be reached, and Back and a
  // reload come to the same line of the same list.
  await find("base", /^base/);
  await panel.getByRole("button", { name: "Who uses this" }).click();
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
  await expect(graph.locator(".code-graph-source")).toContainText(
    "func ComputeTotal",
  );
  await expect(graph.locator(".file-inside [aria-current]")).toContainText(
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
  await expect(graph.locator(".code-graph-source")).toContainText(
    "func ComputeTotal",
  );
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
  await graph.getByRole("button", { name: "Copy excerpt" }).press("Enter");
  const copied = graph.getByLabel("Copy excerpt manually");
  await expect(copied).toBeFocused();
  const pricing = await readFile(
    join(root, "service/pricing/total.go"),
    "utf8",
  );
  await expect(copied).toHaveValue(
    pricing.split("\n").slice(3).join("\n").trimEnd(),
  );
  // What was copied finds it again.
  for (const pasted of [await location.inputValue(), selector]) {
    await search(pasted);
    await expect(found.first()).toContainText("ComputeTotal");
    await page.keyboard.press("Escape");
  }
  await back.click();
  // A field folded into its type on the canvas still has its own source.
  await find("items", /^Cart\.items/);
  await expect(graph.locator(".code-graph-source")).toContainText(
    "items []int",
  );
  // The same as a drawing, for who asks for it.
  await graph.getByRole("button", { name: "Draw it" }).press("Enter");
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
  await expect(inFile.filter({ hasText: "Cart" }).first()).toBeVisible();
  await back.click();
  console.log(
    "The code graph opens folders, files and declarations with their source, says who uses them, and finds them.",
  );
} finally {
  await close();
}
