// SPDX-License-Identifier: MIT
import { browserExecutable, browserType, resize } from "./browser-launch.ts";
import {
  chromium,
  firefox,
  webkit,
  expect as baseExpect,
} from "@playwright/test";
import type { ProjectView } from "../dist/studio/protocol.js";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { interceptFirst } from "./browser-intercept.ts";
import { addAndGoOn, connectWith } from "./browser-new-record.ts";
import assert from "node:assert/strict";
import { startStudio } from "../dist/studio/server.js";
import { browserEvidence } from "./browser-evidence.ts";
import { openView, showSide } from "./studio-places.ts";
const engine = process.env.PYM_BROWSER_ENGINE ?? "chromium",
  engines = { chromium, firefox, webkit },
  expect = baseExpect.configure({ timeout: 0 });
assert.ok(Object.hasOwn(engines, engine));
const root = await mkdtemp(join(tmpdir(), "pym-header-"));
let app, browser;
try {
  await writeFile(
    join(root, "design.pym"),
    "flow main() -> Bool { return true; }",
  );
  // A long file and flow name, for the toolbar's narrow-width check below.
  const longFile =
    "ReconcileUnknownPaymentsBeforeAnotherCaptureAttemptAndRefund.pym";
  await writeFile(
    join(root, longFile),
    "flow reconcileUnknownPaymentsBeforeAnotherCaptureAttempt() -> Bool { return true; }",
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
    }),
    page = await context.newPage();
  page.setDefaultTimeout(0);
  /** Between the caret's row and what stands lowest over or under it. */
  const roomBelowCaret = () => {
    const top = (what: string) =>
      document.querySelector(what)!.getBoundingClientRect().top;
    const row = document
      .querySelector(".cm-activeLine")!
      .getBoundingClientRect();
    const line = top(".statusbar");
    return (
      Math.min(line < row.top ? Infinity : line, top(".rail"), innerHeight) -
      row.bottom
    );
  };
  const visibleEditor = () =>
    page.locator(".cm-scroller").evaluate((el) => {
      const bounds = el.getBoundingClientRect();
      let top = Math.max(bounds.top, 0),
        bottom = Math.min(bounds.bottom, innerHeight);
      for (
        let parent = el.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        if (
          /(auto|scroll|hidden|clip)/.test(getComputedStyle(parent).overflowY)
        ) {
          const b = parent.getBoundingClientRect();
          top = Math.max(top, b.top);
          bottom = Math.min(bottom, b.bottom);
        }
      }
      return {
        height: bounds.height,
        visible: Math.max(0, bottom - top),
        line: parseFloat(
          getComputedStyle(el.querySelector(".cm-line")!).lineHeight,
        ),
      };
    });

  page.on("pageerror", (error) => console.error("Page error:", String(error)));
  await page.goto(app.url + "&view=editor");
  await expect(page.locator(".app-shell")).toHaveAttribute(
    "data-connected",
    "true",
  );
  // Edited, as Save and its words have to find room beside the name.
  await page.locator(".cm-content").press("ControlOrMeta+End");
  await page.keyboard.type(" // edited");
  await expect(
    page.getByRole("button", { name: "Save", exact: true }),
  ).toBeVisible();
  for (let width = 320; width <= 1440; width += 20) {
    await resize(page, { width, height: 844 });
    const row = await page.evaluate(() => {
      const at = (what: string) =>
        document.querySelector(what)!.getBoundingClientRect();
      const [slot, name, save] = [
        at(".where-slot"),
        at(".current-file-name"),
        at(".save-by-name"),
      ];
      return {
        name: name.width >= 48,
        save: save.left >= name.right && save.right <= slot.right,
        oneRow: at(".where").height < 60,
      };
    });
    assert.deepEqual(
      row,
      { name: true, save: true, oneRow: true },
      `The name and Save of an edited design at ${width}px`,
    );
    assert.equal(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
      0,
      `Connected workspace overflows at ${width}px`,
    );
  }
  for (const [width, height] of [
    [1366, 657],
    [1280, 650],
    [1280, 600],
    [1024, 600],
    [1024, 768],
    [921, 844],
    [920, 844],
    [800, 600],
    [768, 600],
    [720, 500],
    [800, 1000],
    [768, 1024],
    [768, 844],
    [640, 844],
    [390, 844],
  ] as const) {
    await resize(page, { width, height });
    if (width <= 920) await showSide(page, "Text");
    await page.locator(".cm-content").focus();
    await page.keyboard.press("ControlOrMeta+Home");
    // Clipping ancestors and the viewport matter; a tall off-screen editor
    // does not supply usable visible lines. Do not let focus hide the defect.
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      for (const el of document.querySelectorAll("*"))
        if (el.scrollTop) el.scrollTop = 0;
    });
    // On stacked layouts the page/work area scrolls by design. Reach the text
    // editing surface before measuring it; desktop checks retain the default top.
    if (width <= 920)
      await page
        .locator(".text-editor-container")
        .evaluate((el) => el.scrollIntoView({ block: "start" }));
    const measure = await visibleEditor();
    console.log(JSON.stringify({ width, viewportHeight: height, ...measure }));
    assert.ok(
      measure.visible >= 10 * measure.line,
      JSON.stringify({ width, viewportHeight: height, ...measure }),
    );
    await page.locator(".cm-content").focus();
    // Where the page scrolls, nothing at its lower edge covers a row one goes
    // to, also with the keyboard of a phone open and at the ends of the text.
    if (width === 390) {
      const text = await page.locator(".cm-content").innerText();
      await resize(page, { width, height: 560 });
      for (const rows of [21, 60]) {
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.insertText("// a row\n".repeat(rows));
        await page.keyboard.press("ControlOrMeta+Home");
        await page.evaluate(() => {
          scrollTo(0, 0);
        });
        for (const key of ["ArrowDown", "ArrowUp"])
          for (let row = 0; row < rows; row++) {
            await page.keyboard.press(key);
            // The editor scrolls in the frames after the key.
            await expect
              .poll(() => page.evaluate(roomBelowCaret), {
                message: `room below the caret, ${key} ${row + 1} of ${rows}`,
              })
              .toBeGreaterThanOrEqual(0);
          }
      }
      // The line one reads stays when the window gets narrow, wherever the
      // caret is, and a caret at the end stays in sight.
      await resize(page, { width: 1440, height });
      await page.keyboard.press("ControlOrMeta+Home");
      const scroller = page.locator(".cm-scroller");
      await scroller.hover();
      await page.mouse.wheel(0, 500);
      const read = () => scroller.evaluate((el) => el.scrollTop);
      await expect.poll(read).toBeGreaterThan(400);
      const before = await read();
      await resize(page, { width, height });
      await expect
        .poll(async () => Math.abs((await read()) - before))
        .toBeLessThan(24);
      await resize(page, { width: 1440, height });
      await page.keyboard.press("ControlOrMeta+End");
      await expect(page.locator(".cm-activeLine")).toBeInViewport({ ratio: 1 });
      await resize(page, { width, height });
      await expect(page.locator(".cm-activeLine")).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.insertText(text);
      await resize(page, { width, height });
    }
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type(`// viewport edit ${width}x${height}`);
    await expect(page.locator(".cm-content")).toContainText("// viewport edit");
    const savedResponse = page.waitForResponse(
      (r) => r.url().includes("/api/save") && r.request().method() === "POST",
    );
    await page.keyboard.press("ControlOrMeta+s");
    assert.equal((await savedResponse).status(), 200);
    await expect(
      page.getByRole("button", { name: "Save", exact: true }),
    ).toHaveCount(0);
    assert.ok(
      (await readFile(join(root, "design.pym"), "utf8")).includes(
        `// viewport edit ${width}x${height}`,
      ),
    );
    await page.evaluate(() => {
      scrollTo(0, 0);
      for (const el of document.querySelectorAll("*"))
        if (el.scrollTop) el.scrollTop = 0;
    });
    if (width <= 920)
      await page
        .locator(".text-editor-container")
        .evaluate((el) => el.scrollIntoView({ block: "start" }));
    const afterSave = await visibleEditor();
    assert.ok(
      afterSave.visible >= 10 * afterSave.line,
      JSON.stringify({
        width,
        viewportHeight: height,
        phase: "after-save",
        ...afterSave,
      }),
    );
    const analysis = page.locator("#analysis-content");
    // With little height the tools give way while one types.
    if (width <= 920 && height < 520)
      await page.getByRole("button", { name: "Done", exact: true }).click();
    if (width <= 920) await showSide(page, "Results");
    await openView(page, "Structure");
    if (width <= 920) {
      await expect(analysis).toBeFocused();
      const hit = await analysis.evaluate((el) => {
        const b = el.getBoundingClientRect();
        const target = document.elementFromPoint(b.left + 10, b.top + 10);
        return (
          b.top >= -1 &&
          b.top < innerHeight &&
          !!target &&
          (el === target || el.contains(target))
        );
      });
      assert.ok(hit, `Analysis occluded at ${width}x${height}`);
    }
  }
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
  const widths = Array.from({ length: 57 }, (_, i) => 320 + i * 20);
  /** The head's controls line by line, as they are seen, and its menus. */
  const lines = (part: string) =>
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
    assert.ok(width > 700 ? tools.length <= 2 : all.length <= 2, said);
    if (width >= 920 && !isChosen) assert.equal(tools.length, 1, said);
    assert.ok(
      tools.every((row) => row.length > 1),
      said,
    );
    const names = all.flat();
    assert.equal(names.filter((name) => /^More\b/.test(name)).length, 1, said);
    for (const name of ["All", "Next", "Attention", "Built", "New record"])
      assert.ok(names.includes(name), said);
  };
  for (const view of ["Map", "List", "List, filtered"]) {
    const [place, isChosen] = [view.split(",")[0]!, view.includes(",")];
    if (isChosen) {
      await resize(page, { width: 1440, height: 844 });
      await page.getByRole("button", { name: /^Filters/ }).click();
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
  await page.screenshot({
    path: browserEvidence("product-audit/header-" + engine + ".png"),
    fullPage: true,
  });
  // With a long file name, a long flow entry and a run in progress, the
  // toolbar wraps: every control stays inside the viewport and the source
  // pane keeps room to edit. The run is held: the next run request is
  // answered with a copy of a real run that no event ever finishes.
  await resize(page, { width: 1440, height: 900 });
  await page.getByRole("link", { name: "Designs", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Design files" })
    .getByRole("button", { name: longFile, exact: true })
    .click();
  await expect(page.locator(".where")).toContainText(longFile);
  await page.getByRole("button", { name: /Check design/ }).click();
  await expect(page.locator(".statusbar")).toContainText("completed");
  // Its head has one menu too, and no line for one button.
  for (const width of widths) {
    await resize(page, { width, height: 844 });
    const tools = await lines(".tools"),
      all = [...(await lines(".where")), ...tools],
      said = `A checked design at ${width}: ${JSON.stringify(all)}`;
    assert.ok(tools.length <= (width > 700 ? 2 : 1), said);
    assert.ok(
      tools.every((row) => row.length > 1),
      said,
    );
    assert.equal(
      all.flat().filter((name) => /^More( ▾)?$/.test(name)).length,
      1,
      said,
    );
  }
  // On a phone the results are shorter than their menu: all of it is there.
  await resize(page, { width: 320, height: 844 });
  await showSide(page, "Results");
  await page.getByRole("button", { name: /^All results/ }).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Compare" }),
  ).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await showSide(page, "Text");
  await resize(page, { width: 1440, height: 900 });
  // The long file's finished check, as the workspace lists it (with the
  // symbols the entry list is made from).
  const real = await page.evaluate(async (file) => {
    const response = await fetch("/api/project", {
      headers: {
        Authorization: "Bearer " + sessionStorage.getItem("pymtheg-session"),
      },
    });
    const project: ProjectView = await response.json();
    return project.runs.find(
      (run) => run.status === "completed" && run.request.file.endsWith(file),
    );
  }, longFile);
  assert.ok(real, "the long file's check is listed");
  // A check that cannot start is told of where one is by then.
  let started = () => {},
    answer = () => {};
  const asked = new Promise<void>((done) => (started = done)),
    answered = new Promise<void>((done) => (answer = done));
  await interceptFirst(page, "**/api/run", async (route) => {
    started();
    await answered;
    await route.fulfill({ status: 500, json: { error: "No worker left." } });
  });
  await page.getByRole("button", { name: /Check design/ }).click();
  await asked;
  await page.getByRole("link", { name: "Home", exact: true }).click();
  answer();
  await page
    .getByRole("button", { name: /could not start\. No worker left\.$/ })
    .click();
  await page.getByRole("menuitem", { name: "Go to the design" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "No worker left." }),
  ).toBeVisible();
  await page.route("**/api/run", (route) =>
    route.fulfill({
      json: { ...real, id: "held-layout-run", status: "running" },
    }),
  );
  await page.getByRole("button", { name: /Check design/ }).click();
  await expect(page.getByRole("button", { name: /Cancel/ })).toBeVisible();
  const entry = page.getByLabel("Behaviour entry point");
  await entry.selectOption(
    "reconcileUnknownPaymentsBeforeAnotherCaptureAttempt",
  );
  await expect(entry).toHaveValue(
    "reconcileUnknownPaymentsBeforeAnotherCaptureAttempt",
  );
  for (const width of [720, 970, 1440]) {
    await resize(page, { width, height: 900 });
    const toolbar = await page.locator(".tools button").evaluateAll(
      (buttons, width) =>
        buttons
          .map((b) => {
            if (!(b instanceof HTMLButtonElement))
              throw Error("Expected a toolbar button");
            return [b.innerText.trim(), b.getBoundingClientRect()] as const;
          })
          .filter(([, r]) => r.width > 0)
          .filter(([, r]) => r.left < -0.5 || r.right > width + 0.5)
          .map(
            ([name, r]) =>
              `${name} ${Math.round(r.left)}..${Math.round(r.right)}`,
          ),
      width,
    );
    assert.deepEqual(
      toolbar,
      [],
      `toolbar controls leave the viewport at ${width}px`,
    );
    if (width <= 920) await showSide(page, "Text");
    const pane = await page.locator(".source-pane").boundingBox();
    assert.ok(
      pane && pane.height >= 200,
      `source pane at ${width}px: ${JSON.stringify(pane)}`,
    );
  }
  await page.unroute("**/api/run");
  console.log(
    JSON.stringify({
      engine,
      version: browser.version(),
      result:
        "Header controls fit a 320–1440px width sweep; text editing and unoccluded analysis pass laptop/tablet sizes",
    }),
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
