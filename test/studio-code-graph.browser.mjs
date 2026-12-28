// SPDX-License-Identifier: MIT
// The code graph screen: a project's folders, a folder's files, a file's
// declarations with their source, a focus on what touches a declaration, and
// the index behind them.
import assert from "node:assert/strict";
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeGraph } from "../dist/graph/commands.js";
import { startStudio } from "../dist/studio/server.js";
import { interceptFirst } from "./browser-intercept.ts";
const root = await mkdtemp(join(tmpdir(), "pym-code-graph-ui-")),
  expect = baseExpect.configure({ timeout: 0 });
let app, browser;
try {
  await cp(
    new URL("fixtures/acceptance/sample/service", import.meta.url),
    join(root, "service"),
    { recursive: true },
  );
  await writeFile(
    join(root, "sample.ts"),
    '/// <reference types="missing-env" />\n' +
      "export function readValue() { return Math.max(1, 2) + Math.min(3, 4); }\n" +
      'export function other() { unknownCall(); return import("./missing"); }\n' +
      "export interface Shelf { find(id: string): string }\n" +
      "export class Drawer implements Shelf { find(id: string) { return id; } }\n" +
      'export function ask(shelf: Shelf) { const find = shelf.find("a"); return find; }\n' +
      'export function guess(shelf: Shelf, any: any) { return shelf.find("b") + any.find(); }\n' +
      "export function twice() {\n  readValue();\n  return readValue();\n}\n",
  );
  await writeFile(
    join(root, "sample.test.ts"),
    'import { readValue } from "./sample";\nimport { base } from "./busy";\n' +
      "export function checks() { readValue(); }\nexport function checksBase() { base(); }\n",
  );
  // One more than a list begins with; the last calls on two lines.
  await writeFile(
    join(root, "busy.ts"),
    "export function base() { return 1; }\n" +
      Array.from(
        { length: 50 },
        (_, i) => `export function user${i}() { return base(); }\n`,
      ).join("") +
      "export function last() {\n  base() + base();\n  return base();\n}\n",
  );
  // More than a page of declarations; the last calls the first.
  await writeFile(
    join(root, "steps.ts"),
    Array.from(
      { length: 121 },
      (_, i) =>
        `export function step${i}() {${i === 120 ? " step0(); " : ""}}\n`,
    ).join(""),
  );
  // Under another name, with its own inside a word beside it.
  await writeFile(
    join(root, "renamed.ts"),
    'import { readValue as get } from "./sample";\n' +
      "export function renamed(readValues: number) { return get() + readValues; }\n",
  );
  // The first calls the third past the second.
  await writeFile(
    join(root, "rules.ts"),
    "export function save() { validate(); log(); }\n" +
      "export function validate() { log(); }\nexport function log() {}\n",
  );
  // More calls of a name than are looked at.
  await writeFile(
    join(root, "loud.ts"),
    `export function loud(any: any) {\n${"  any.base();\n".repeat(1001)}}\n`,
  );
  await executeGraph({ command: "index", root });
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  for (let i = 0; i < 3 && (await page.getByRole("dialog").count()); i++)
    await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Code", exact: true }).click();
  // The view with its rows of tools.
  const graph = page.locator(".stage");
  // What is in a folder is a list; inside a planned record it is drawn.
  const node = (id) =>
    graph.locator(`[data-row="${id}"], .code-graph-node[data-node="${id}"]`);
  const open = async (id) => {
    await node(id).focus();
    await page.keyboard.press("Enter");
  };
  // The browser's own Back and Forward go through the levels.
  const back = { click: () => page.goBack(), press: () => page.goBack() };
  const forward = {
    click: () => page.goForward(),
    press: () => page.goForward(),
  };
  // Choosing one never moves a row: a second click hits the same one.
  const tops = () =>
    graph
      .locator(".file-inside [data-row]")
      .evaluateAll((rows) =>
        rows.map((row) => row.getBoundingClientRect().top),
      );
  const staysWhenChosen = async (id, neighbour) => {
    await expect(node(neighbour)).toBeVisible();
    await expect(graph).toContainText("Choose one to see more");
    const before = await tops();
    await node(id).click();
    await expect(node(neighbour)).toContainText("uses it");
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
  await staysWhenChosen(await idOf("base"), await idOf("last"));
  await page.goBack();
  // What one chooses is shown beside the list, first what it says of itself.
  await node("sample.ts").press("Space");
  const panel = page.locator(".code-graph-panel");
  await expect(panel.getByRole("heading", { level: 2 })).toHaveText(
    "sample.ts",
  );
  await open("sample.ts");
  // The file reads as a list: who uses it, what is in it, what it uses, and
  // where that is not known.
  const inFile = graph.locator(".file-inside [data-row]");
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
  const drawFound = async (words, path) => {
    await phone.goto("about:blank");
    await phone.goto(app.url + "&view=code");
    await phone
      .getByRole("combobox", { name: "Search the code graph" })
      .fill(words);
    await phone
      .getByRole("listbox", { name: "Search results" })
      .getByRole("option", { name: new RegExp(`${words}.*${path}`, "is") })
      .first()
      .click();
    await phone.getByRole("button", { name: "Draw it" }).click();
  };
  await drawFound("validate", "rules");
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
  await drawFound("items", "cart");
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
  const search = page.getByRole("combobox", { name: "Search the code graph" });
  const results = page.getByRole("listbox", { name: "Search results" });
  // A method called through its interface alone: that nobody calls it for
  // certain is not all that is known.
  await search.fill("Drawer.find");
  await page.getByRole("option", { name: /Drawer\.find/ }).click();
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
  await search.fill("readValue");
  await results.getByRole("option", { name: /^readValue/ }).click();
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
  await search.fill("base");
  await results.getByRole("option", { name: /^base/ }).click();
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
  // Search with the keyboard, keeping focus in the field while choosing.
  await search.fill("ComputeTotal");
  await expect(results).toContainText("ComputeTotal");
  await search.press("ArrowDown");
  await expect(results.getByRole("option", { selected: true })).toContainText(
    "ComputeTotal",
  );
  await search.press("Enter");
  await expect(graph.locator(".code-graph-source")).toContainText(
    "func ComputeTotal",
  );
  await expect(graph.locator(".file-inside [aria-current]")).toContainText(
    "ComputeTotal",
  );
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await back.click();
  await expect(node("service")).toBeVisible();
  await search.fill("NoSuchDeclarationAnywhere");
  await expect(page.getByText("Nothing matches")).toBeVisible();
  await search.press("Escape");
  await expect(search).toHaveValue("");
  // A file graph and its stored source are distinct choices. Changing
  // scope keeps the query and replaces the results, even for the same text.
  const scope = page.getByRole("combobox", { name: "Search in", exact: true });
  await search.fill("total.go");
  await expect(results).toContainText("File graph");
  const selectedResult = results.getByRole("option", { selected: true });
  await search.press("PageDown");
  await expect(selectedResult).toContainText("File source");
  await search.press("PageUp");
  await expect(selectedResult).toContainText("File graph");
  await scope.selectOption("files");
  await expect(results.getByRole("option")).toHaveCount(1);
  await expect(results).toContainText("File graph");
  await scope.selectOption("names");
  await expect(results).toContainText("File source");
  await scope.selectOption("notes");
  await search.fill("sums item prices");
  await expect(results).toContainText(
    "ComputeTotal sums item prices in cents and adds tax.",
  );
  await scope.selectOption("selector");
  await search.fill("old.ComputeTotal");
  await graph.getByRole("button", { name: "Show suggestions" }).click();
  await expect(
    graph.getByRole("listbox", { name: "Suggested declarations" }),
  ).toContainText("ComputeTotal");
  await search.press("Enter");
  await expect(search).toHaveValue("old.ComputeTotal");
  await search.fill("service/pricing/total.go:4:6");
  await expect(results).toContainText("ComputeTotal");
  await search.press("Enter");
  await expect(graph.locator(".code-graph-source")).toContainText(
    "func ComputeTotal",
  );
  // Clipboard access is optional. The fallback still gives the exact ID.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined });
  });
  const more = async (name) => {
    await panel.getByRole("button", { name: "More to do with it" }).click();
    await panel.getByRole("menuitem", { name }).press("Enter");
  };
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
  await search.fill(await location.inputValue());
  await expect(results).toContainText("ComputeTotal");
  await search.press("Escape");
  await back.click();
  await search.fill(selector);
  await expect(results.getByRole("option")).toContainText("ComputeTotal");
  await search.press("Escape");
  await scope.selectOption("all");
  // A field folded into its type on the canvas still has its own source.
  await search.fill("items");
  await results.getByRole("option", { name: /Cart\.items field/ }).click();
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
  // Levels: the project, a folder, a file; the path above goes back out.
  await open("service");
  // What goes with the chosen one inside the folder says so in its own line.
  await expect(graph).toContainText("Choose one to see more");
  await node("main.go").press("Space");
  await expect(node("pricing")).toContainText("it uses this");
  await open("pricing");
  await expect(
    page.getByRole("navigation", { name: "Graph level" }),
  ).toContainText("Project / service / pricing");
  await open("total.go");
  const total = inFile.filter({ hasText: "ComputeTotal" });
  // Enter remembers the file for Back. Open it again from the panel.
  await expect(total).toBeVisible();
  await expect(total).toHaveAttribute("title", /^ComputeTotal\n+Comp\w+ sums/);
  await back.click();
  await expect(node("total.go")).toHaveAttribute("aria-current", "true");
  await graph.getByRole("button", { name: "Open it" }).click();
  await total.focus();
  await page.keyboard.press(" ");
  await expect(panel.locator(".code-graph-source")).toContainText(
    "func ComputeTotal",
  );
  const users = graph.getByRole("region", { name: "Who uses ComputeTotal" });
  const caller = users.getByRole("button", { name: /^main/ });
  const level = page.locator(".code-graph-crumbs strong");
  // Who uses ComputeTotal, and on which line, one click.
  await panel.getByRole("button", { name: "Who uses this" }).click();
  await expect(level).toHaveText("who uses ComputeTotal");
  await expect(users).toContainText("1 call in 1 file.");
  await expect(users).toContainText("No uncertain call names it.");
  await expect(caller).toBeFocused();
  await expect(caller).toContainText(
    "fmt.Println(pricing.ComputeTotal(cart.Items()))",
  );
  // Back restores the selected declaration. Forward returns to its callers.
  await back.click();
  await expect(panel.locator(".code-graph-source")).toContainText(
    "func ComputeTotal",
  );
  await expect(level).toHaveText("total.go");
  await forward.click();
  await expect(level).toHaveText("who uses ComputeTotal");
  await expect(caller).toBeVisible();
  await page.screenshot({
    path: browserEvidence("product-audit/code-graph-focus.png"),
    fullPage: true,
  });
  // The caller lives in a different file from the focused declaration.
  const start = graph.getByRole("group", { name: "Call path start" });
  await more("Start a call path here");
  await expect(start).toContainText("ComputeTotal");
  // By keys alone: the call in its place, the caller's own users, and Back to
  // the very line; Escape closes the code first, then leaves.
  await caller.press("Enter");
  const code = graph.getByRole("region", { name: "Code of main" });
  await expect(
    code.locator("strong", { hasText: "ComputeTotal" }),
  ).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(level).toHaveText("who uses main");
  await expect(
    graph.getByRole("region", { name: "Who uses main" }),
  ).toContainText("Nothing uses it for certain.");
  await back.click();
  await expect(code).toBeVisible();
  await expect(caller).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(code).toHaveCount(0);
  await expect(caller).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(level).toHaveText("total.go");
  await back.click();
  await caller.press("Enter");
  await page.keyboard.press("ArrowRight");
  await panel
    .getByRole("button", { name: "Call path from ComputeTotal to here" })
    .click();
  await expect(graph.getByText(/No call path within 6 calls/)).toBeVisible();
  const maxCalls = graph.getByRole("combobox", { name: "Maximum calls" });
  const heldPath = Promise.withResolvers();
  await interceptFirst(page, "**/api/code-graph/path?*", async (route) => {
    await heldPath.promise;
    await route.continue();
  });
  const pendingPath = page.waitForRequest("**/api/code-graph/path?*");
  await maxCalls.selectOption("1");
  await pendingPath;
  await graph
    .getByRole("button", { name: "Cancel path search" })
    .press("Enter");
  heldPath.resolve();
  const retrySearch = graph.getByRole("button", { name: "Retry path search" });
  await expect(retrySearch).toBeFocused();
  await expect(maxCalls).toHaveValue("1");
  await retrySearch.press("Enter");
  await expect(graph.getByText(/No direct call from/)).toBeVisible();
  const copyPath = graph.getByRole("button", { name: "Copy call path" });
  await expect(copyPath).toHaveCount(0);
  const sites = graph.locator(".code-call-sites");
  await expect(sites).toHaveCount(0);
  await graph.getByRole("button", { name: "Trace reverse path" }).click();
  await expect(
    graph.getByText("Call path from main to ComputeTotal"),
  ).toBeVisible();
  await expect(maxCalls).toHaveValue("1");
  await copyPath.click();
  await expect(graph.getByLabel("Copy call path manually")).toHaveValue(
    "main (service/main.go:9)\nComputeTotal (service/pricing/total.go:4)",
  );
  await sites.getByText("Call sites").press("Enter");
  await expect(sites).toContainText(
    "main calls ComputeTotal at service/main.go:18",
  );
  await expect(sites.locator(".code-graph-source strong")).toHaveText(
    "fmt.Println(pricing.ComputeTotal(cart.Items()))",
  );
  await sites.getByRole("button", { name: "Copy location" }).click();
  await expect(sites.getByLabel("Copy location manually")).toHaveValue(
    "service/main.go:18",
  );
  await back.click();
  await expect(sites).toHaveCount(0);
  await expect(graph.getByText(/No direct call from/)).toBeVisible();
  await back.click();
  await expect(maxCalls).toHaveValue("6");
  await expect(graph.getByText(/No call path within 6 calls/)).toBeVisible();
  await back.click();
  await more("Start here instead");
  await expect(start).toContainText("service/main.go");
  const showInFile = panel.getByRole("button", { name: "Show in file" });
  await showInFile.click();
  await expect(level).toHaveText("main.go");
  await expect(panel.locator(".code-graph-source")).toContainText(
    "func main()",
  );
  await expect(showInFile).toHaveCount(0);
  await start.getByRole("button", { name: "Clear start" }).click();
  await expect(start).toHaveCount(0);
  await back.click();
  await expect(level).toHaveText("who uses main");
  await back.click();
  await expect(caller).toHaveAttribute("aria-current", "true");
  await back.click();
  await expect(level).toHaveText("total.go");
  await total.press("Escape");
  await expect(
    graph.getByRole("region", { name: "Level summary" }),
  ).toBeVisible();
  await expect(total).toBeFocused();
  await graph
    .getByRole("navigation", { name: "Graph level" })
    .getByRole("button", { name: "Project" })
    .click();
  await expect(node("service")).toBeVisible();
  const show = graph.getByRole("button", { name: /^Show ?▾?$/ });
  const drawIt = graph.getByRole("button", { name: "Draw it" });
  // Keep the search open as the index changes under it.
  await scope.selectOption("notes");
  await search.fill("adds tax");
  await expect(results).toContainText("ComputeTotal");
  await search.press("Enter");
  const excerpt = graph.locator(".code-graph-source");
  await expect(excerpt).toContainText("return sum + taxFor(sum)");
  await search.fill("adds tax");
  await expect(results).toContainText("ComputeTotal");
  const totalFile = join(root, "service/pricing/total.go");
  await writeFile(
    totalFile,
    (await readFile(totalFile, "utf8"))
      .replace(" and adds tax", "")
      .replace("sum + taxFor(sum)", "sum"),
  );
  await writeFile(join(root, "broken.ts"), "export function run( {");
  await writeFile(
    join(root, "bundle.js"),
    Array.from({ length: 900 }, (_, i) => `function f${i}(a){return a}`).join(
      "",
    ),
  );
  await writeFile(
    join(root, "second.ts"),
    "// Input\r\nexport function run( {",
  );
  // What a run says stays beside its progress, also of an automatic one, and
  // once it has ended without a result.
  const notices = ["Only 1.0 GB of memory is free."];
  const progress = { phase: "parse", done: 1, total: 2 };
  const replies = [
    { state: "running", progress, notices },
    {
      state: "cancelled",
      autoSync: { mode: "watching", pending: true, progress, notices },
    },
    {
      state: "none",
      autoSync: { mode: "watching", pending: false, secondRun: true },
    },
    { state: "error", error: "the graph worker ended", notices },
  ];
  let at = 0;
  await page.route("**/api/code-index", (route) =>
    route.fulfill({ json: { id: "told", ...replies[at] } }),
  );
  // Nothing follows the files in this Studio: it says so, with the way out.
  await expect(graph.locator(".reindex-code")).toContainText(
    "The code is as it was when it was last read.",
  );
  await graph.getByRole("button", { name: "Read it again" }).press("Enter");
  const told = graph.locator(".reindex-code");
  const cancel = told.getByRole("button", { name: "Cancel indexing" });
  await expect(cancel).toBeVisible();
  for (const text of ["Parsing · 1 of 2 files", ...notices])
    await expect(told).toContainText(text);
  at = 1;
  await expect(cancel).toHaveCount(0);
  for (const text of ["Parsing · 1 of 2 files", ...notices])
    await expect(told).toContainText(text);
  // A second Rust run is told of here too, where nothing else is at work.
  at = 2;
  await expect(told).toContainText("code behind features are being worked out");
  at = 3;
  for (const text of ["did not finish: the graph worker ended", ...notices])
    await expect(told).toContainText(text);
  await page.unroute("**/api/code-index");
  await graph.getByRole("button", { name: "Read it again" }).press("Enter");
  await search.focus();
  await expect(graph.getByText("Nothing matches “adds tax”.")).toBeVisible();
  await expect(search).toBeFocused();
  await expect(excerpt).toContainText(/return sum\n/);
  await expect(graph.locator(".reindex-code [role=status]")).toContainText(
    "2 files failed in the last Studio run. Check broken.ts. Syntax error at line 1",
  );
  await graph
    .getByRole("button", { name: "Show files with indexing problems (2)" })
    .press("Enter");
  await expect(search).toBeFocused();
  await expect(results.getByRole("option")).toHaveText([
    /broken\.ts Indexing failed.*Syntax error at line 1/,
    /second\.ts Indexing failed.*Syntax error at line 2/,
  ]);
  await scope.selectOption({ label: "Problem messages" });
  await search.fill("ERROR AT LINE 2");
  await expect(results.getByRole("option")).toHaveText([
    /second\.ts Indexing failed.*Syntax error at line 2/,
  ]);
  await search.clear();
  await scope.selectOption("partial");
  await expect(graph.getByText("No partially indexed files.")).toBeVisible();
  await scope.selectOption("failed");
  await search.focus();
  await expect(results.getByRole("option")).toHaveCount(2);
  await search.press("Enter");
  const problem = graph.getByRole("region", { name: "Indexing problem" });
  await expect(problem).toContainText("Syntax error at line 1");
  await expect(problem).toBeFocused();
  await expect(problem).toHaveAccessibleDescription(
    /broken\.ts.*Syntax error at line 1/,
  );
  await problem.getByRole("button", { name: "Next problem" }).press("Enter");
  await expect(problem).toContainText("Syntax error at line 2");
  await expect(problem.locator(".code-graph-source")).toHaveText(
    "1// Input\n2export function run( {\n",
  );
  await expect(
    problem.getByRole("button", { name: "Copy location (second.ts:2)" }),
  ).toBeVisible();
  await expect(problem).toBeFocused();
  await drawIt.click();
  await show.click();
  await graph
    .getByRole("button", { name: "Open first indexing problem" })
    .press("Enter");
  await expect(problem).toHaveAccessibleDescription(
    /broken\.ts.*Syntax error at line 1/,
  );
  await expect(problem).toBeFocused();
  await back.click();
  await expect(problem).toContainText("Syntax error at line 2");
  await search.fill("broken.ts");
  await expect(results).toContainText("broken.ts Indexing failed");
  await scope.selectOption("files");
  await expect(results).toContainText("broken.ts Indexing failed");
  await search.press("Enter");
  await expect(problem).toContainText("Syntax error at line 1");
  await expect(problem).toBeFocused();
  await search.fill("bundle.js");
  await expect(results).toContainText("bundle.js");
  await search.press("Enter");
  await inFile.filter({ hasText: "The file itself" }).press("Space");
  await expect(graph).toContainText("This file has functions on very long");
  await inFile.filter({ hasText: "f0" }).first().press("Space");
  await graph.getByRole("button", { name: "Who uses this" }).click();
  await expect(graph).toContainText("1 file has functions on very long");
  console.log(
    "The code graph opens folders, files and declarations with their source, says who uses them, traces calls, and follows the index and its problems.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
