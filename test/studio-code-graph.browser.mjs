// SPDX-License-Identifier: MIT
// The code graph screen: a project's folders, a folder's files, a file's
// declarations with their source, a focus on what touches a declaration,
// and planning an item from the graph.
import assert from "node:assert/strict";
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeGraph } from "../dist/graph/commands.js";
import { startStudio } from "../dist/studio/server.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { createCodeLink } from "../dist/architecture/code-links.js";
import { interceptFirst } from "./browser-intercept.ts";
import { openHistory, openMap } from "./studio-places.ts";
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
  // Under another name, with its own inside a word beside it.
  await writeFile(
    join(root, "renamed.ts"),
    'import { readValue as get } from "./sample";\n' +
      "export function renamed(readValues: number) { return get() + readValues; }\n",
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
  const node = (id) => graph.locator(`.code-graph-node[data-node="${id}"]`);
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
  // The example follows the selection, with missing globals first.
  const hint = graph.getByRole("region", { name: "Missing global types" });
  await node("sample.ts").press("Space");
  await expect(hint).toContainText("Math.max on line 2");
  const showAffected = hint.getByRole("button", {
    name: "Show affected declaration",
  });
  await showAffected.press("Enter");
  await expect(graph.locator(".code-graph-source")).toContainText("Math.max");
  await expect(showAffected).toHaveCount(0);
  await expect(hint).toContainText("pymtheg graph index");
  await graph.getByRole("button", { name: /^other,/ }).press("Space");
  await expect(graph.locator(".code-graph-source")).toContainText(
    "unknownCall",
  );
  await expect(hint).toHaveCount(0);
  await expect(
    graph.getByRole("region", { name: "Unresolved module import" }),
  ).toContainText("./missing on line 3");
  await back.click();
  await expect(showAffected).toBeVisible();
  const search = page.getByRole("combobox", { name: "Search the code graph" });
  const results = page.getByRole("listbox", { name: "Search results" });
  // A method called through its interface alone: that nobody calls it for
  // certain is not all that is known.
  const panel = page.locator(".code-graph-panel");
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
  await expect(showAffected).toBeVisible();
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
  await expect(graph.locator(".code-graph-node.selected")).toContainText(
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
  await graph.getByRole("button", { name: "Copy selector" }).click();
  const manual = graph.getByLabel("Copy manually");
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
  await graph.getByRole("button", { name: /^Copy location/ }).press("Enter");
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
  // Levels: the project, a folder, a file; the path above goes back out.
  await open("service");
  await expect(node("main.go")).toBeVisible();
  await open("pricing");
  await expect(
    page.getByRole("navigation", { name: "Graph level" }),
  ).toContainText("Project / service / pricing");
  await open("total.go");
  const total = graph.locator(".code-graph-node.type-symbol", {
    hasText: "ComputeTotal",
  });
  // Enter remembers the file for Back. Open it again from the panel.
  await expect(total).toBeVisible();
  await back.click();
  await expect(node("total.go")).toHaveAttribute("aria-pressed", "true");
  await graph.getByRole("button", { name: "Open inside" }).click();
  await total.focus();
  await page.keyboard.press(" ");
  await expect(panel.locator(".code-graph-source")).toContainText(
    "func ComputeTotal",
  );
  await expect(panel.locator(".code-graph-fan")).toContainText("calls");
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
  await panel.getByRole("button", { name: "Start a call path here" }).click();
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
  await panel.getByRole("button", { name: "Start here instead" }).click();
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
  // Plan from the graph: a planned item appears as its own node.
  await graph
    .getByRole("navigation", { name: "Graph level" })
    .getByRole("button", { name: "Project" })
    .click();
  await page.getByText("Plan something here").click();
  const form = page.locator(".code-graph-plan-form form").first();
  await form
    .getByRole("combobox", { name: "What it is" })
    .selectOption("component");
  await form.getByLabel("Name").fill("Refunds");
  await form.getByLabel("Note: what it is for").fill("Refund once, in full.");
  await form.getByLabel("Done when").fill("The balance is restored.");
  await form.getByRole("button", { name: "Add to the plan" }).click();
  await expect(
    graph.locator(".code-graph-node.type-planned", { hasText: "Refunds" }),
  ).toBeVisible();
  await expect(panel).toContainText("component · proposed");
  await expect(panel).toContainText("Refund once, in full.");
  await expect(panel).toContainText("Done when: The balance is restored.");
  await page.screenshot({
    path: browserEvidence("product-audit/code-graph-planned.png"),
    fullPage: true,
  });
  // Planned where you are: an item planned in a folder lives there.
  const crumbs = page.getByRole("navigation", { name: "Graph level" });
  const planHere = async (name) => {
    await page.getByText("Plan something here").click();
    const here = page.locator(".code-graph-plan-form form").first();
    await here.getByLabel("Name").fill(name);
    await here.getByRole("button", { name: "Add to the plan" }).click();
    await expect(
      graph.locator(".code-graph-node.type-planned", { hasText: name }),
    ).toBeVisible();
  };
  await open("service");
  await planHere("Refund handler");
  // Inside a planned item, what is planned becomes one of its parts.
  await open("plan:R2");
  await expect(crumbs).toContainText("inside planned Refund handler");
  await planHere("Check the refund");
  // At the project, both are planned work inside service, not nodes there.
  await crumbs.getByRole("button", { name: "Project" }).click();
  await expect(node("service")).toContainText("plan 0/2");
  await expect(
    graph.locator(".code-graph-node.type-planned", {
      hasText: "Refund handler",
    }),
  ).toHaveCount(0);
  // An untouched edit field follows the note saved outside Studio.
  await node("plan:R1").press("Space");
  const refundNote = panel.getByLabel("Note: what it is for");
  await expect(refundNote).toHaveValue("Refund once, in full.");
  await panel.getByText("Edit note, criteria or connection").click();
  const criteria = panel.getByLabel("Done when");
  await criteria.fill("Only one refund is issued.");
  await refundNote.focus();
  // A component built through its parts (no code of its own) stays drawn,
  // and opening it lists them.
  const writer = {
    origin: { machine: "m", actor: "a", author: "Graph Tester" },
    now: () => new Date().toISOString(),
  };
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: [
      { item: "R1", note: "Refund the full amount once." },
      { item: "PRICING", title: "Pricing", kind: "component" },
      {
        item: "TOTAL",
        title: "Compute the total",
        kind: "function",
        parent: "PRICING",
        functionDesign: { inputs: "Line amounts", outputs: "Their sum" },
        location: {
          path: "service/pricing/total.go",
          symbol: "ComputeTotal",
          signature: "func ComputeTotal(items []int) int",
        },
      },
    ],
  });
  await expect(refundNote).toHaveValue("Refund the full amount once.");
  await expect(refundNote).toBeFocused();
  await expect(criteria).toHaveValue("Only one refund is issued.");
  // R3 is a part inside the handler, outside this level's preview.
  await panel
    .getByRole("button", { name: "Search all planning records" })
    .click();
  await panel.getByLabel("Search planning records").fill("R3");
  await panel.getByRole("button", { name: /R3 Check the refund/ }).click();
  await panel.getByLabel("How it connects").selectOption("calls");
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel).toContainText("Done when: Only one refund is issued.");
  await expect(panel).toContainText("plan:R3 (calls)");
  await createCodeLink({
    root,
    writer,
    record: "TOTAL",
    selector: "ComputeTotal",
  });
  // Written outside Studio: the open graph follows without a reload.
  await expect(
    graph.locator(".code-graph-node.type-planned", { hasText: "Pricing" }),
  ).toBeVisible();
  await open("plan:PRICING");
  await expect(crumbs).toContainText("inside planned Pricing");
  // The design graph shows Pricing as a group with its part; opening the
  // group lists its records.
  await openMap(page);
  const design = page.locator(".stage");
  const designList = design.locator(".code-graph-list");
  // On arrival the panel shows the level's first node, pressed in the
  // list, and its next step, the view's one primary action.
  const pressed = designList.getByRole("button", { pressed: true });
  await expect(pressed).toHaveCount(1);
  await expect(designList.getByRole("button").first()).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(design.locator(".code-graph-selected h2")).toHaveText(
    await pressed.locator("strong").innerText(),
  );
  await expect(design.locator(".button.primary")).toHaveCount(1);
  await designList.getByRole("button", { name: /^Refund handler / }).click();
  await design
    .getByRole("region", { name: "Incoming" })
    .getByRole("button", { name: /Called by × 1/ })
    .click();
  await expect(design.getByRole("region", { name: "Outgoing" })).toContainText(
    "Refund handler",
  );
  await designList
    .getByRole("button", { name: /^Pricing\s+2 records/ })
    .click();
  await design.getByRole("button", { name: "Show its records" }).click();
  await expect(
    design.getByRole("navigation", { name: "Graph level" }),
  ).toContainText("Pricing");
  await expect(designList).toContainText("Compute the total");
  const addFunction = page.getByRole("button", {
    name: "Add function",
    disabled: false,
  });
  await expect(addFunction).toBeInViewport({ ratio: 1 });
  await designList.getByRole("button", { name: /^Compute the total / }).click();
  const record = design.getByRole("article");
  await expect(
    record.getByText("service/pricing/total.go", { exact: true }),
  ).toBeVisible();
  await expect(record.getByText("ComputeTotal", { exact: true })).toBeVisible();
  await expect(record).toContainText("func ComputeTotal(items []int) int");
  await expect(record).toContainText("Line amounts");
  await expect(record).toContainText("Their sum");
  await page.goBack();
  const designSearch = design.getByLabel("Search the design graph");
  await designSearch.fill("Check the refund");
  await designSearch.press("ArrowDown");
  await expect(
    design.getByRole("button", { name: /R3 Check the refund/ }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await design
    .getByRole("region", { name: "Incoming" })
    .getByRole("button", { name: /Refunds/ })
    .click();
  await expect(design).toContainText("Refund the full amount once.");
  await expect(record).toContainText("Only one refund is issued.");
  await expect(design.getByRole("region", { name: "Outgoing" })).toContainText(
    "Check the refund",
  );
  await record.getByRole("button", { name: "Open in the list" }).click();
  await expect(page.locator(".architecture-detail h2")).toHaveText("Refunds");
  await page.getByRole("button", { name: "Back to the map" }).click();
  await expect(record.getByRole("heading", { name: "Refunds" })).toBeFocused();
  await page.goBack();
  await expect(
    design.getByRole("heading", { name: "Check the refund" }),
  ).toBeVisible();
  // A group rename also reaches a record outside that group.
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: [{ item: "PRICING", title: "Pricing rules" }],
  });
  await design.getByRole("button", { name: "Return to Pricing rules" }).click();
  await expect(
    design.getByRole("navigation", { name: "Graph level" }),
  ).toContainText("Pricing rules");
  await page.screenshot({
    path: browserEvidence("product-audit/design-graph-group.png"),
    fullPage: true,
  });
  await page.getByRole("link", { name: "Code", exact: true }).click();
  // Once its version finishes, built code keeps its planned item and note
  // beside it under the next version.
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: [{ item: "TOTAL", note: "Sum the lines, then the tax." }],
  });
  for (const item of ["R1", "R2", "R3"])
    await changePlanVersion({ root, writer, action: "drop", item });
  await changePlanVersion({
    root,
    writer,
    action: "finish",
    next: { id: "v2", title: "Second cut" },
  });
  await page.reload();
  for (let i = 0; i < 3 && (await page.getByRole("dialog").count()); i++)
    await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Code", exact: true }).click();
  for (const id of ["service", "pricing", "total.go"]) await open(id);
  await total.focus();
  await page.keyboard.press(" ");
  const planned = panel.getByRole("region", { name: "Planned" });
  await expect(planned).toContainText("Compute the total");
  await expect(planned).toContainText("Sum the lines, then the tax.");
  // The next version is still empty, so the plan shown is the latest one
  // with items; choosing the open one says where the item was built.
  const legend = graph.locator(".code-graph-legend");
  const show = graph.getByRole("button", { name: /^Show ?▾?$/ });
  await show.click();
  await expect(legend).toContainText("Plan v1");
  await expect(
    planned.getByText("Edit note, criteria or connection"),
  ).toHaveCount(0);
  await planned.getByRole("button", { name: "Switch to open version" }).click();
  await expect(
    page.getByRole("region", { name: "Code graph", exact: true }),
  ).toBeFocused();
  await show.click();
  await expect(legend.getByLabel("As of")).toHaveValue("v2");
  await page.keyboard.press("Escape");
  await expect(show).toBeFocused();
  await expect(planned).toContainText("built in");
  await page.screenshot({
    path: browserEvidence("product-audit/code-graph-finished.png"),
    fullPage: true,
  });
  // A failed lookup on the folder must not say that no record links to it.
  await crumbs.getByRole("button", { name: "Project" }).click();
  await interceptFirst(page, "**/api/code-graph/planned-for?*", (route) =>
    route.fulfill({ status: 503, json: { error: "Lookup failed" } }),
  );
  await node("service").focus();
  await page.keyboard.press(" ");
  await expect(panel).toContainText("Lookup failed");
  await expect(panel).not.toContainText("No planned record links");
  await interceptFirst(
    page,
    "**/api/code-graph/plan-item?item=TOTAL*",
    (route) => route.fulfill({ status: 503, json: { error: "Note failed" } }),
  );
  await panel.getByRole("button", { name: "Retry linked records" }).click();
  await expect(planned).toContainText("Note failed");
  await planned
    .getByRole("button", { name: "Retry note TOTAL" })
    .press("Enter");
  await expect(planned).toContainText("Compute the total");
  await expect(planned.getByRole("heading", { name: "Planned" })).toBeFocused();
  // The planned item opens as its record in the architecture view.
  await planned.getByRole("button", { name: "Open record TOTAL" }).click();
  await expect(
    page.getByRole("heading", { level: 2, name: "Compute the total" }),
  ).toBeVisible();
  // Editing the built function shows its status from code, read-only,
  // beside the design status the form records.
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page
    .locator(".plan-row")
    .filter({ hasText: "Compute the total" })
    .first()
    .click();
  await page.getByRole("button", { name: "Edit planning record" }).click();
  const editForm = page.getByRole("region", { name: "Planning record" });
  await expect(editForm.getByLabel("Shown status")).toContainText(
    "Shown as built",
  );
  await expect(editForm.getByLabel("Status", { exact: true })).toHaveValue(
    "proposed",
  );
  await editForm.getByRole("button", { name: "Cancel" }).click();
  const revisionSelect = page.getByLabel("Stored revision");
  await openHistory(page);
  const builtAt = await revisionSelect.inputValue();
  // Drift in the planning view: a hint per item, and the offered change
  // applied only after a confirmation that lists it.
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: [{ item: "TAX", title: "Tax", kind: "function" }],
  });
  await createCodeLink({ root, writer, record: "TAX", selector: "taxFor" });
  await page.getByRole("link", { name: "Code", exact: true }).click();
  // Code comes back as it was left; pressed again it shows the project.
  await page.getByRole("link", { name: "Code", exact: true }).click();
  const drift = page.getByRole("region", { name: "Plan and code drift" });
  await expect(drift).toContainText("Compute the total → Tax");
  // The hint for an agent is behind "What to do".
  await drift.getByText("What to do").first().click();
  await expect(drift).toContainText(
    "plan the connection (calls; it is in the offered change)",
  );
  // Applying the offered change is the view's one primary action; a form
  // or confirmation the user opens takes it while open.
  const primary = page.locator(".code-graph-view .button.primary:visible");
  await expect(primary).toHaveText(["Apply to plan"]);
  const planForm = page.locator("details.code-graph-plan-form", {
    hasText: "Plan something here",
  });
  await expect(planForm).not.toHaveAttribute("open");
  await planForm.getByText("Plan something here").click();
  await planForm.getByLabel("Name").fill("Shipping");
  await expect(primary).toHaveText(["Add to the plan"]);
  await drift.getByRole("button", { name: "Apply to plan" }).click();
  await expect(primary).toHaveText(["Apply"]);
  await planForm.getByText("Plan something here").click();
  await expect(primary).toHaveText(["Apply"]);
  // Cancel hands focus back to the button that opened it.
  await drift.getByRole("button", { name: "Cancel" }).click();
  await expect(
    drift.getByRole("button", { name: "Apply to plan" }),
  ).toBeFocused();
  await expect(primary).toHaveText(["Apply to plan"]);
  await drift.getByRole("button", { name: "Apply to plan" }).click();
  const confirm = drift.getByRole("group", {
    name: "Apply these plan changes?",
  });
  await expect(confirm.getByRole("list", { name: "Plan changes" })).toHaveText(
    "Connect TOTAL (Compute the total) calls TAX (Tax)",
  );
  await confirm.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(
    drift.getByRole("status").filter({ hasText: "Applied." }),
  ).toHaveText("Applied. Drift left: 0 unplanned, 0 missing, 0 unconfirmed.");
  // With nothing left to apply, focus goes to the result.
  await expect(page.locator(":focus")).toContainText("Applied.");
  // A change read at an older plan revision is refused, changing nothing.
  const stale = await fetch(new URL("/api/code-graph/drift-fix", app.url), {
    method: "POST",
    headers: {
      authorization: `Bearer ${app.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      revision: "an older revision",
      items: [{ item: "TOTAL", disconnect: [{ kind: "calls", to: "TAX" }] }],
    }),
  });
  assert.equal(stale.status, 409, await stale.text());
  // So is one whose code changed (and was indexed) since it was offered,
  // with the plan unchanged: the plan is never made to match code that is
  // gone.
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: [{ item: "TOTAL", disconnect: [{ kind: "calls", to: "TAX" }] }],
  });
  const api = async (path, data) =>
    fetch(new URL(path, app.url), {
      method: data ? "POST" : "GET",
      headers: {
        authorization: `Bearer ${app.token}`,
        "content-type": "application/json",
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
  const offered = (await (await api("/api/code-graph/drift")).json()).change;
  assert.deepEqual(offered.items, [
    { item: "TOTAL", connections: [{ kind: "calls", to: "TAX" }] },
  ]);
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
  await graph
    .locator(".code-graph-node", { hasText: "bundle.js" })
    .first()
    .press("Space");
  await expect(graph).toContainText("This file has functions on very long");
  await graph
    .locator(".code-graph-node", { hasText: "f0" })
    .first()
    .press("Space");
  await graph.getByRole("button", { name: "Who uses this" }).click();
  await expect(graph).toContainText("1 file has functions on very long");
  const codeChanged = await api("/api/code-graph/drift-fix", {
    revision: offered.revision,
    items: offered.items,
  });
  assert.equal(codeChanged.status, 409, await codeChanged.text());
  // An earlier revision shows the status it stored, in the list and the
  // record alike; the current one shows it from its linked code.
  const recordStatus = async (revision) => {
    await openHistory(page);
    await revisionSelect.selectOption(revision);
    await page.getByRole("button", { name: "List", exact: true }).click();
    const row = page
      .locator(".plan-row")
      .filter({ hasText: "Compute the total" });
    await row.first().click();
    const detail = page.locator(".architecture-detail");
    await expect(
      detail.getByRole("heading", { level: 2, name: "Compute the total" }),
    ).toBeVisible();
    return [
      await row.first().innerText(),
      await detail.locator(".eyebrow").innerText(),
      await detail.locator(".record-state").innerText(),
    ];
  };
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  const [pastRow, pastEyebrow, pastBadge] = await recordStatus(builtAt);
  assert.match(pastRow, /function[^]*\bproposed$/);
  assert.match(pastEyebrow, /as recorded/);
  assert.equal(pastBadge, "proposed");
  await openHistory(page);
  const current = await revisionSelect
    .locator("option", { hasText: "Current" })
    .getAttribute("value");
  // The row already knows the code status. Opening it must not briefly
  // show the recorded status while the revision-wide lookup is still pending.
  const lookup = Promise.withResolvers();
  await interceptFirst(
    page,
    "**/api/architecture/code-status?*",
    async (route) => {
      await lookup.promise;
      await route.continue();
    },
  );
  const [nowRow, notYet, nowBadge] = await recordStatus(current);
  assert.doesNotMatch(notYet, /as recorded/);
  lookup.resolve();
  await expect(page.locator(".architecture-detail .eyebrow")).toHaveText(
    "its linked code is there",
  );
  assert.match(nowRow, /function[^]*\bbuilt\nits code changed$/);
  assert.equal(nowBadge, "built");
  await page
    .getByRole("button", { name: "Edit planning record", exact: true })
    .click();
  const editor = page.getByRole("region", {
    name: "Planning record",
    exact: true,
  });
  await expect(editor.getByRole("textbox", { name: "Inputs" })).toHaveValue(
    "Line amounts",
  );
  await editor
    .getByRole("textbox", { name: "Recovery" })
    .fill("Ask for revised amounts.");
  await editor.getByRole("button", { name: "Save planning record" }).click();
  await expect(editor).toHaveCount(0);
  await page
    .locator(".plan-row")
    .filter({ hasText: "Compute the total" })
    .first()
    .click();
  await expect(page.locator(".architecture-detail")).toContainText(
    "Ask for revised amounts.",
  );
  // With more groups than a page holds, the design graph's other groups
  // open the next page of groups.
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: Array.from({ length: 61 }, (_, i) => {
      const n = String(i + 1).padStart(2, "0");
      return [
        {
          item: `Z${n}`,
          title: `Zone ${n}`,
          kind: "component",
          connections: [{ kind: "depends-on", to: `ZP${n}` }],
        },
        {
          item: `ZP${n}`,
          title: `Zone part ${n}`,
          parent: `Z${n}`,
          connections: [{ kind: "depends-on", to: "TOTAL" }],
        },
      ];
    }).flat(),
  });
  await openMap(page);
  const zones = page
    .getByRole("region", { name: "Design graph", exact: true })
    .locator(".code-graph-list");
  await expect(zones).toContainText("Zone 01");
  await expect(zones).not.toContainText("Zone 61");
  await page.setViewportSize({ width: 390, height: 844 });
  await zones.getByRole("button", { name: /^\d+ other groups/ }).click();
  await expect(
    design.getByRole("button", { name: "Show more", exact: true }),
  ).toBeInViewport({ ratio: 1 });
  await page
    .getByRole("region", { name: "Design graph", exact: true })
    .getByRole("button", { name: "Show more" })
    .click();
  await expect(zones).toContainText("Zone 61");
  await expect(
    zones.getByRole("button", { name: /^Zone 61 / }),
  ).toBeInViewport();
  // Internal links on the second page lead straight to their target.
  await zones.getByRole("button", { name: /^Zone 61 / }).click();
  const inside = design
    .getByRole("region", { name: "Within this group" })
    .getByRole("button", { name: /Depends on × 1.*Explore ZP61/ });
  await inside.focus();
  // Another writer saves: what has the focus stays while the map is read again.
  const mapRead = Promise.withResolvers();
  const mapAsked = page.waitForRequest("**/api/architecture/design-graph?*");
  await interceptFirst(
    page,
    "**/api/architecture/design-graph?*",
    async (route) => {
      await mapRead.promise;
      await route.fulfill({ json: { planned: true, current: false } });
    },
  );
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: [{ item: "Z01", note: "The first of them." }],
  });
  await mapAsked;
  await expect(inside).toBeFocused();
  // Nor when it is told that the plan is only being brought up to date.
  mapRead.resolve();
  await expect(design).toContainText("is being brought up to date");
  await expect(inside).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    record.getByRole("heading", { name: "Zone part 61" }),
  ).toBeFocused();
  await page.goBack();
  await expect(
    zones.getByRole("button", { name: /^Zone 61 /, pressed: true }),
  ).toBeVisible();
  const network = page.getByRole("button", { name: "Network", exact: true });
  await network.click();
  await expect(network).toBeInViewport({ ratio: 1 });
  // Regrouping outside Studio removes the last page. Keep the layout and
  // show the remaining groups without asking the user to page back.
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: Array.from({ length: 10 }, (_, i) => ({
      item: `Z${52 + i}`,
      parent: "Z01",
    })),
  });
  await expect(zones).toContainText("Zone 01");
  await expect(network).toHaveAttribute("aria-pressed", "true");
  // Paging through a function's links keeps the keyboard in the list.
  await designSearch.fill("Compute the total");
  await designSearch.press("Enter");
  const incoming = design.getByRole("region", { name: "Incoming" });
  const nextLinks = incoming.getByRole("button", { name: "Next" });
  await nextLinks.press("Enter");
  await expect(incoming.getByText("Zone part 21")).toBeInViewport();
  await expect(nextLinks).toBeFocused();
  // Reload the same function on the same page of its callers.
  await page.reload();
  await expect(
    record.getByRole("heading", { name: "Compute the total" }),
  ).toBeVisible();
  await expect(incoming.getByText("Zone part 21")).toBeVisible();
  // Edit in place without resetting the current page of links.
  await record
    .getByRole("button", { name: "Edit function", disabled: false })
    .press("Enter");
  const description = editor.getByLabel("What it does");
  await expect(description).toHaveValue("Sum the lines, then the tax.");
  await expect(description).toBeInViewport({ ratio: 1 });
  await description.fill("Sum all amounts after tax.");
  await editor.getByRole("button", { name: "Save function" }).click();
  await expect(
    record.getByRole("heading", { name: "Compute the total" }),
  ).toBeFocused();
  await expect(record).toContainText("Sum all amounts after tax.");
  await expect(record).toContainText("Ask for revised amounts.");
  await expect(incoming.getByText("Zone part 21")).toBeVisible();
  // Another writer removes the only link on the last page.
  await nextLinks.press("Enter");
  await expect(incoming.getByText("Zone part 41")).toBeVisible();
  await nextLinks.press("Enter");
  await expect(incoming.getByText("Zone part 61")).toBeVisible();
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: [
      { item: "ZP61", disconnect: [{ kind: "depends-on", to: "TOTAL" }] },
    ],
  });
  await expect(incoming.getByRole("status")).toHaveText("41–60");
  await expect(nextLinks).toBeFocused();
  // Create a part from a module without searching for its parent again.
  await record.getByRole("button", { name: "Pricing" }).click();
  await addFunction.press("Enter");
  await expect(editor.getByLabel("Kind", { exact: true })).toHaveValue(
    "function",
  );
  await expect(editor.getByLabel("Short title")).toBeFocused();
  await editor.getByLabel("Short title").fill("Round the total");
  await editor.getByLabel("Location signature").fill("round(total: number)");
  const saveFunction = editor.getByRole("button", { name: "Save function" });
  await expect(saveFunction).toBeInViewport({ ratio: 1 });
  // Hold Architecture's background read while adding the next function.
  const refresh = Promise.withResolvers();
  await interceptFirst(page, "**/api/architecture/record?*", async (route) => {
    await refresh.promise;
    await route.continue();
  });
  await saveFunction.click();
  await expect(
    record.getByRole("heading", { name: "Round the total" }),
  ).toBeFocused();
  await expect(record).toContainText("round(total: number)");
  await expect(record.getByRole("button", { name: "Pricing" })).toBeVisible();
  await page.goBack();
  await expect(record.getByRole("heading", { name: "Pricing" })).toBeFocused();
  await addFunction.click();
  await expect(
    page.getByText("Opening the function editor after the design refreshes…"),
  ).toBeVisible();
  refresh.resolve();
  await expect(editor.getByLabel("Short title")).toBeFocused();
  await expect(editor.getByLabel("Short title")).toHaveValue("");
  await editor.getByRole("button", { name: "Cancel" }).click();
  await expect(record.getByRole("heading", { name: "Pricing" })).toBeFocused();
  // Record a call on the caller and follow it to see the reverse link.
  const outgoing = design.getByRole("region", { name: "Outgoing" });
  await outgoing.getByRole("button", { name: /Round the total/ }).click();
  await record
    .getByRole("button", { name: "Add call", disabled: false })
    .press("Enter");
  const call = page.getByRole("dialog", { name: "Add call" });
  await call.getByLabel("Function or method").fill("TAX");
  await call.getByRole("button", { name: /TAX Tax/ }).click();
  await call.getByRole("button", { name: "Save call" }).click();
  await expect(outgoing).toContainText("Calls");
  // Moving the function keeps its call and returns to the same card.
  await record
    .getByRole("button", { name: "Change parent", disabled: false })
    .press("Enter");
  const parentSearch = editor.getByRole("textbox", { name: "Part of" });
  await expect(parentSearch).toBeFocused();
  await expect(parentSearch).toBeInViewport({ ratio: 1 });
  await parentSearch.fill("Z01");
  await editor.getByRole("button", { name: /Z01 Zone 01/ }).click();
  await saveFunction.click();
  await expect(record.getByRole("button", { name: "Zone 01" })).toBeVisible();
  await outgoing.getByRole("button", { name: /^Tax / }).click();
  await expect(incoming).toContainText("Called by");
  await expect(incoming).toContainText("Round the total");
  await page.goBack();
  await outgoing.getByRole("button", { name: /Remove call to Tax/ }).click();
  const removeCall = page.getByRole("dialog", { name: "Remove call" });
  await expect(
    removeCall.getByRole("button", { name: "Cancel" }),
  ).toBeFocused();
  await removeCall.getByRole("button", { name: "Remove call" }).click();
  await expect(
    record.getByRole("heading", { name: "Round the total" }),
  ).toBeFocused();
  await expect(outgoing).toContainText("No outgoing plan links");
  // At phone width neither graph view scrolls sideways, and the canvas
  // keeps a width (the side panel goes below it).
  for (const view of ["Code", "Map"]) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    if (view === "Map") {
      await openMap(page);
      await network.click();
    } else await page.getByRole("link", { name: view, exact: true }).click();
    const canvas = page.locator(".code-graph-canvas");
    await canvas.getByRole("button", { name: "Fit", exact: true }).click();
    for (const width of [360, 390, 425, 460]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(canvas).toBeVisible();
      // The canvas can fit the page while the drawing is entirely clipped.
      await expect
        .poll(() =>
          canvas.evaluate((area) => {
            const bounds = area.getBoundingClientRect();
            const nodes = [...area.querySelectorAll(".code-graph-node rect")];
            return (
              nodes.length > 0 &&
              nodes.every((node) => {
                const box = node.getBoundingClientRect();
                return (
                  box.left >= bounds.left &&
                  box.right <= bounds.right &&
                  box.top >= bounds.top &&
                  box.bottom <= bounds.bottom
                );
              })
            );
          }),
        )
        .toBe(true);
      const fit = await page.evaluate(() => {
        const main = document.querySelector("main");
        return {
          main: main.scrollWidth - main.clientWidth,
          page: document.documentElement.scrollWidth - innerWidth,
          canvas: document
            .querySelector(".code-graph-canvas")
            .getBoundingClientRect().width,
        };
      });
      assert.ok(
        fit.main <= 0 && fit.page <= 0 && fit.canvas > 0,
        `${view} at ${width}px: ${JSON.stringify(fit)}`,
      );
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  console.log(
    "The code graph opens folders, files and declarations with their source, focuses on what touches a declaration, and plans items from the graph where they will live and as parts of a planned item.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
