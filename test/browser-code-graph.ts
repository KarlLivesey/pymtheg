// SPDX-License-Identifier: MIT
// What the journeys of the code graph begin with: a project with code in two
// languages, read and open in Studio at its first folder.
import type { Page } from "@playwright/test";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeGraph } from "../dist/graph/commands.js";
import { startStudio } from "../dist/studio/server.js";
import { browserExecutable, browserType } from "./browser-launch.ts";

/** Looks for the words in everything, from wherever one is. */
async function searchAll(page: Page, words: string) {
  await page.getByRole("button", { name: "Search everything" }).click();
  await page.getByRole("combobox", { name: "Search everything" }).fill(words);
  await page
    .getByRole("group", { name: "Look in" })
    .getByRole("button", { name: "All", exact: true })
    .click();
}

export async function openCodeGraph() {
  const root = await mkdtemp(join(tmpdir(), "pym-code-graph-ui-"));
  let app: Awaited<ReturnType<typeof startStudio>> | undefined,
    browser:
      | Awaited<ReturnType<ReturnType<typeof browserType>["launch"]>>
      | undefined;
  const close = async () => {
    await browser?.close();
    await app?.close();
    await rm(root, { recursive: true, force: true });
  };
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
    // Two in one line, of which one is used; what one is called stands in the
    // other as well. With the line ends of several systems above them.
    await writeFile(
      join(root, "pair.ts"),
      '// One\r\n// Two\r\r\n\nexport const first = "second", second = 2;\r\n' +
        "export class Box { #open() { return 4; } open() { return this.#open(); } }\r\n",
    );
    await writeFile(
      join(root, "takes.ts"),
      'import { first } from "./pair";\n' +
        "export function takes() { return first; }\n",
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
    const graph = page.locator(".stage"),
      panel = page.locator(".code-graph-panel");
    // What is in a folder is a list; inside a planned record it is drawn.
    const found = page
      .getByRole("listbox", { name: "Found" })
      .getByRole("option");
    const node = (id: string) =>
      graph.locator(`[data-row="${id}"], .code-graph-node[data-node="${id}"]`);
    return {
      root,
      app,
      browser,
      page,
      close,
      graph,
      node,
      open: async (id: string) => {
        await node(id).focus();
        await page.keyboard.press("Enter");
      },
      panel,
      /** What is told beside the text of a file. */
      side: graph.locator(".file-page > aside"),
      /** The text of the lines of what is chosen in it. */
      chosen: graph.locator(".text-chosen"),
      line: (words: string | RegExp) =>
        graph.locator(".cm-line").filter({ hasText: words }).first(),
      ofFile: async (name: string) => {
        await graph.getByRole("button", { name: "More of this file" }).click();
        await page.getByRole("menuitem", { name }).press("Enter");
      },
      found,
      search: (words: string, on = page) => searchAll(on, words),
      /** Opens what a search finds by that name. */
      find: async (words: string, name: RegExp) => {
        await searchAll(page, words);
        await found.filter({ hasText: name }).first().click();
      },
      more: async (name: string) => {
        await graph.getByRole("button", { name: "More to do with it" }).click();
        await graph.getByRole("menuitem", { name }).press("Enter");
      },
      /** Clipboard access is optional: a copy is offered to be taken by hand. */
      withoutClipboard: () =>
        page.evaluate(() => {
          Object.defineProperty(navigator, "clipboard", { value: undefined });
        }),
    };
  } catch (error) {
    await close();
    throw error;
  }
}
