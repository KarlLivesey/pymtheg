// SPDX-License-Identifier: MIT
// What the journeys of the two head rows begin with: a project with a short
// design and one with long names, open in Studio; the widths they go through,
// and what stands in which line.
import { chromium, firefox, webkit, type Page } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStudio } from "../dist/studio/server.js";
import { browserExecutable, browserType } from "./browser-launch.ts";

export const engine = process.env.PYM_BROWSER_ENGINE ?? "chromium";
assert.ok(Object.hasOwn({ chromium, firefox, webkit }, engine));
/** A long file and flow name, for the narrow widths. */
export const longFile =
  "ReconcileUnknownPaymentsBeforeAnotherCaptureAttemptAndRefund.pym";
export const widths = Array.from({ length: 57 }, (_, i) => 320 + i * 20);
/** The head's controls line by line, as they are seen, and its menus. */
export const linesOf = (page: Page) => (part: string) =>
  page.evaluate((of) => {
    const seen = [
      ...document.querySelectorAll<HTMLElement>(
        `${of} :is(button, select, input)`,
      ),
    ].filter((one) => one.getBoundingClientRect().width > 1);
    const rows: { middle: number; names: string[] }[] = [];
    for (const one of seen) {
      const { top, height } = one.getBoundingClientRect(),
        middle = top + height / 2,
        name = one.ariaLabel ?? one.textContent.trim();
      const row = rows.find((other) => Math.abs(other.middle - middle) < 8);
      if (row) row.names.push(name);
      else rows.push({ middle, names: [name] });
    }
    return rows.map(({ names }) => names);
  }, part);

export async function openHeader() {
  const root = await mkdtemp(join(tmpdir(), "pym-header-"));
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
    await writeFile(
      join(root, "design.pym"),
      "flow main() -> Bool { return true; }",
    );
    await writeFile(
      join(root, longFile),
      // Two, so that one is chosen; what a step costs makes work to tell of.
      "flow reconcileUnknownPaymentsBeforeAnotherCaptureAttempt() -> Bool { return true; }\nflow other() -> Bool { call ask(); return true; }\nop ask() -> Unit cost calls exact 1;",
    );
    app = await startStudio({
      path: join(root, "design.pym"),
      ...(process.env.PYM_LAYOUT_BASELINE
        ? { assets: process.env.PYM_LAYOUT_BASELINE }
        : {}),
    });
    browser = await browserType(engine).launch({
      headless: true,
      executablePath:
        process.env.PYM_BROWSER_EXECUTABLE ?? browserExecutable(engine),
    });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(0);
    return { root, app, browser, page, close };
  } catch (error) {
    await close();
    throw error;
  }
}
