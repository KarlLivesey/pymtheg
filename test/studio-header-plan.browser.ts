// SPDX-License-Identifier: MIT
// The two head rows of Plan from 320 to 1440 px: with nothing in it, with a
// record open, and with a filter chosen. Those of Designs: studio-header-layout.
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { browserEvidence } from "./browser-evidence.ts";
import {
  engine,
  linesOf,
  longFile,
  openHeader,
  widths,
} from "./browser-header.ts";
import { resize } from "./browser-launch.ts";
import { addAndGoOn, connectWith } from "./browser-new-record.ts";
import { planFilter } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  { app, page, close } = await openHeader(),
  lines = linesOf(page);
try {
  page.on("pageerror", (error) => console.error("Page error:", String(error)));
  await page.goto(app.url + "&view=editor");
  await expect(page.locator(".app-shell")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page
    .getByRole("button", { name: /^(New record|Write the first record)$/ })
    .click();
  // No control of the two rows lies under another: a press on its middle or
  // either quarter reaches it.
  const covered = () =>
    page
      .locator(".where button, .tools :is(button, select, input)")
      .evaluateAll((controls) =>
        controls.flatMap((control) => {
          const r = control.getBoundingClientRect();
          return [0.25, 0.5, 0.75].flatMap((part) => {
            const hit = document.elementFromPoint(
              r.left + r.width * part,
              r.top + r.height / 2,
            );
            const own =
              r.width < 2 ||
              control.contains(hit) ||
              hit?.closest("label")?.contains(control);
            return own
              ? []
              : [`${control.textContent || control.ariaLabel} at ${part}`];
          });
        }),
      );
  /** With records in the plan the tools may take a second line. */
  const holds = async (width: number, hasRecords = false) => {
    await resize(page, { width, height: 844 });
    const layout = await page.evaluate(() => {
      const box = (name: string) =>
        document.querySelector(name)!.getBoundingClientRect();
      const where = box(".where"),
        tools = box(".tools"),
        within = (row: DOMRect, name: string) =>
          [
            ...document.querySelectorAll(
              `${name} :is(button, select, input, h1)`,
            ),
          ]
            .map((el) => el.getBoundingClientRect())
            .filter((r) => r.width > 1)
            .every(
              (r) =>
                r.bottom <= row.bottom + 1 &&
                r.top >= row.top - 1 &&
                r.right <= innerWidth + 1,
            );
      return {
        whereHolds: within(where, ".where"),
        toolsHold: within(tools, ".tools"),
        // An empty plan has none on a phone: no row for one menu.
        inOrder: !tools.height || tools.top >= where.bottom - 1,
        rows: where.height + tools.height,
        railBottom: box(".rail").bottom,
        places: [...document.querySelectorAll(".rail-places a")].every((el) => {
          const r = el.getBoundingClientRect();
          return r.width >= 24 && r.height >= 24 && r.right <= innerWidth;
        }),
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    const said = JSON.stringify({ width, ...layout });
    assert.equal(layout.overflow, false, said);
    assert.ok(layout.whereHolds && layout.toolsHold && layout.inOrder, said);
    // All five places can be pressed at every width.
    assert.ok(layout.places, said);
    if (width > 900 && !hasRecords) assert.ok(layout.rows <= 96, said);
    if (width <= 700) assert.ok(layout.railBottom <= 844 + 1, said);
    assert.deepEqual(await covered(), [], said);
  };
  for (const width of widths) await holds(width);
  // The page of a record has room at every width too.
  await resize(page, { width: 1440, height: 844 });
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await (await addAndGoOn(page, "Keep one customer record")).press("Escape");
  for (const width of widths) await holds(width, true);
  // It finds parts of designs, long names of files and flows included.
  const adding = await connectWith(page, "reconcile");
  await expect(
    adding.getByRole("group", { name: "Parts of designs" }),
  ).toContainText(longFile);
  for (const width of widths) {
    await resize(page, { width, height: 844 });
    assert.deepEqual(
      await adding.evaluate((el) => {
        const right = el
          .closest(".architecture-detail")!
          .getBoundingClientRect().right;
        const range = document.createRange();
        range.selectNodeContents(el);
        return {
          overflow: document.documentElement.scrollWidth > innerWidth,
          fits: [...range.getClientRects()].every((r) => r.right <= right + 1),
        };
      }),
      { overflow: false, fits: true },
      `Parts of designs at ${width}px`,
    );
  }
  await adding.getByRole("button", { name: "Add nothing" }).click();
  // The list with nothing open: an open record lies over it on a narrow page.
  await page.evaluate(() => {
    location.hash = "#view=plan";
  });
  await expect(page.locator(".architecture-detail")).toHaveCount(0);
  /** Widths where the row of tools goes to and fro. */
  const toAndFro: number[] = [];
  /** Few lines, none of them for one button, and one menu. */
  const isTidy = async (width: number, isChosen: boolean) => {
    // It has decided: where each answer changes what is measured, the row is
    // another one in every frame.
    const looks = await page.evaluate(async () => {
      const seen = new Set<string>();
      for (let i = 0; i < 4; i++) {
        await new Promise(requestAnimationFrame);
        const { inTwo, short } =
          document.querySelector<HTMLElement>(".tools")!.dataset;
        seen.add(`${inTwo} ${short}`);
      }
      return seen.size;
    });
    if (looks > 1) toAndFro.push(width);
    const tools = await lines(".tools"),
      all = [...(await lines(".where")), ...tools],
      said = `${width}${isChosen ? ", filtered" : ""}: ${JSON.stringify(all)}`;
    // What is filtered by has a line of its own on a phone.
    assert.ok(
      width > 700 ? tools.length <= 2 : all.length <= (isChosen ? 3 : 2),
      said,
    );
    if (width >= 920 && !isChosen) assert.equal(tools.length, 1, said);
    assert.ok(
      tools.every(
        (row) => row.length > 1 || /^Take the filter off/.test(row[0]!),
      ),
      said,
    );
    const names = all.flat();
    assert.equal(names.filter((name) => /^More\b/.test(name)).length, 1, said);
    for (const name of width > 700
      ? ["All records", "Next to build", "Needs attention", "Done"]
      : ["Which records: All records"])
      assert.ok(names.includes(name), said);
    assert.ok(names.includes("New record"), said);
  };
  for (const view of ["Map", "List", "List, filtered"]) {
    const [place, isChosen] = [view.split(",")[0]!, view.includes(",")];
    if (isChosen) {
      await resize(page, { width: 1440, height: 844 });
      await planFilter(page).click();
      await page.getByLabel("Record type").selectOption("requirement");
      await page.keyboard.press("Escape");
    } else await page.getByRole("button", { name: place, exact: true }).click();
    for (const width of widths) {
      await resize(page, { width, height: 844 });
      assert.deepEqual(await covered(), [], `${view} at ${width}`);
      if (place === "List") await isTidy(width, isChosen);
    }
    assert.deepEqual(toAndFro, [], `${view}: the tools go to and fro`);
  }
  await resize(page, { width: 390, height: 844 });
  // There the question is one button, and its menu says what the others mean.
  const asks = page.getByRole("button", { name: /^Which records: / });
  await asks.click();
  const next = page.getByRole("menuitemradio", { name: /^Next to build/ });
  await expect(next).toContainText("what you can begin with");
  await next.click();
  await expect(asks).toHaveAccessibleName("Which records: Next to build");
  // Nothing of a row sticks out of the page.
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  );
  await expect(page).toHaveURL(/show=next/);
  await page.screenshot({
    path: browserEvidence("product-audit/header-" + engine + ".png"),
    fullPage: true,
  });
  console.log(
    `The head of Plan fits a 320–1440px width sweep in ${engine}, also with a record open and a filter chosen.`,
  );
} finally {
  await close();
}
