// SPDX-License-Identifier: MIT
// The two head rows of Designs, and the room they leave for the text, from
// 320 to 1440 px. Those of Plan: studio-header-plan.
import { expect as baseExpect, type Route } from "@playwright/test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectView } from "../dist/studio/protocol.js";
import {
  engine,
  linesOf,
  longFile,
  openHeader,
  widths,
} from "./browser-header.ts";
import { interceptFirst } from "./browser-intercept.ts";
import { resize } from "./browser-launch.ts";
import { askBehaviour, openView, showSide } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  { root, app, browser, page, close } = await openHeader(),
  lines = linesOf(page);
try {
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
  // Gone away and come back to.
  await page.getByRole("link", { name: "Plan", exact: true }).click();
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
  // On a phone all of a menu is in sight.
  await resize(page, { width: 320, height: 844 });
  await showSide(page, "Text");
  await page.getByRole("button", { name: /^More about it/ }).click();
  await expect(
    page.getByRole("menuitem", { name: "What was checked" }),
  ).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await resize(page, { width: 1440, height: 900 });
  // A panel that is closed gives the focus back to what opened it.
  const opener = page.getByRole("button", {
    name: "What was checked",
    exact: true,
  });
  await opener.press("Enter");
  await page.getByRole("button", { name: "Close the results" }).press("Enter");
  await expect(opener).toBeFocused();
  // By the mouse one goes on in the text.
  await opener.click();
  await page.getByRole("button", { name: "Close the results" }).click();
  await expect(page.locator(".cm-content")).toBeFocused();
  // The arrow keys go through what "More" has, around at its ends.
  await page.getByRole("button", { name: "More", exact: true }).press("Enter");
  const more = page.getByRole("dialog", { name: "More" }),
    at = () => more.locator(":focus").innerText();
  const after = async (key: string) => {
    await page.keyboard.press(key);
    return at();
  };
  const first = await after("Home"),
    last = await after("End");
  assert.notEqual(first, last);
  assert.deepEqual(
    [await after("ArrowDown"), await after("ArrowUp")],
    [first, last],
  );
  await page.keyboard.press("Escape");
  // On a phone it also has whom one asks: the arrows go past that, and choose
  // nobody else on the way.
  await resize(page, { width: 390, height: 844 });
  await page.getByRole("button", { name: "More", exact: true }).press("Enter");
  const whom = more.getByRole("combobox"),
    askedOf = await whom.inputValue();
  await page.keyboard.press("Home");
  await expect(whom).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(whom).not.toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(whom).toBeFocused();
  await expect(whom).toHaveValue(askedOf);
  await page.keyboard.press("Escape");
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
  // It says that it was pressed before Studio answers.
  await expect(
    page.getByRole("button", { name: /Check design/ }),
  ).toHaveAttribute("aria-busy", "true");
  await expect(page.locator(".statusbar")).toContainText("Starting…");
  await page.getByRole("link", { name: "Home", exact: true }).click();
  answer();
  await page
    .getByRole("button", { name: /could not start\. No worker left\.$/ })
    .click();
  await page.getByRole("menuitem", { name: "Go to the design" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "No worker left." }),
  ).toBeVisible();
  // What stands there is from the check before, and says so.
  if (await page.evaluate(() => innerWidth <= 920))
    await showSide(page, "Results");
  const unstarted = page.locator(".results-head");
  await interceptFirst(page, "**/api/run", (route) =>
    route.fulfill({ status: 500, json: { error: "No worker left." } }),
  );
  await page.getByRole("button", { name: /Check design/ }).click();
  await expect(unstarted).toContainText(
    "The check could not start. Before that: ",
  );
  await expect(
    unstarted.getByRole("button", { name: "Try again" }),
  ).toBeVisible();
  // Edited before one that could not start, both are said, and no mark in the
  // text is one of now.
  const text = page.locator(".cm-content");
  if (await page.evaluate(() => innerWidth <= 920))
    await showSide(page, "Text");
  await text.press("ControlOrMeta+End");
  await page.keyboard.type("// more");
  await interceptFirst(page, "**/api/run", (route) =>
    route.fulfill({ status: 500, json: { error: "No worker left." } }),
  );
  await page.getByRole("button", { name: /Check design/ }).click();
  await expect(unstarted).toContainText(
    "The check could not start. Before your last edit ",
  );
  await expect(page.locator(".text-editor-container")).toHaveAttribute(
    "data-older",
  );
  await text.press("ControlOrMeta+z");
  // "Try again" asks for what was asked for.
  const refuse = () =>
      interceptFirst(page, "**/api/run", (route) =>
        route.fulfill({ status: 500, json: { error: "No worker left." } }),
      ),
    asksAgain = () =>
      page.waitForRequest(
        (request) =>
          request.url().endsWith("/api/run") && request.method() === "POST",
      );
  await refuse();
  await askBehaviour(page, "Go through every state");
  const tryAgain = unstarted.getByRole("button", { name: "Try again" });
  await expect(tryAgain).toBeVisible();
  await refuse();
  const second = asksAgain();
  await tryAgain.click();
  assert.equal(
    ((await second).postDataJSON() as { kind: string }).kind,
    "verify",
  );
  // A file that was never checked is given no result of another.
  await writeFile(join(root, "never.pym"), "flow never() -> Unit {}\n");
  await refuse();
  await page.evaluate(() => {
    location.hash = "view=designs&file=never.pym";
  });
  await expect(unstarted).toContainText(
    "The check could not start. No result of this file is here.",
  );
  await expect(unstarted).not.toContainText("Before that");
  // Nor one with a result of its own, though another was checked last.
  const to = (file: string) =>
    page.evaluate((file) => {
      location.hash = `view=designs&file=${file}`;
    }, file);
  await writeFile(
    join(root, "faulty.pym"),
    "flow f() -> Bool {\n return 3;\n}",
  );
  await to("faulty.pym");
  await expect(unstarted).toContainText("One thing to put right");
  await to("never.pym");
  await expect(unstarted).toContainText("Nothing wrong found");
  await refuse();
  await to("faulty.pym");
  await expect(unstarted).toContainText(
    "The check could not start. Before that: one thing to put right",
  );
  // What the check of another file found in one is said where it has no result
  // of its own, and leads there. Until its own has begun, that is said too.
  await writeFile(join(root, "lib.pym"), "flow g() -> Bool {\n return 3;\n}");
  await writeFile(
    join(root, "top.pym"),
    'import "lib.pym";\nflow t() -> Unit {}\n',
  );
  await to("top.pym");
  await expect(unstarted).toContainText("One thing to put right, in lib.pym");
  let begin = () => {};
  const begun = new Promise<void>((done) => (begin = done));
  await interceptFirst(page, "**/api/run", async (route) => {
    await begun;
    await route.fulfill({ status: 500, json: { error: "No worker left." } });
  });
  await to("lib.pym");
  await expect(page.locator(".where")).toContainText("lib.pym");
  await expect(unstarted).toHaveText("Starting the check…");
  begin();
  await expect(unstarted).toContainText(
    "The check could not start. A check of top.pym found one fault here.",
  );
  await unstarted.getByRole("button", { name: /^A check of top/ }).click();
  await expect(page.locator(".cm-activeLine")).toContainText("return 3");
  await expect(unstarted).toContainText(
    "A check of top.pym found one fault here.",
  );
  // That is of the text it had then: mended by somebody else, or here and
  // saved, it is not said of the text as it is.
  const older = "Before this file changed, a check of top.pym found one fault";
  await writeFile(
    join(root, "lib.pym"),
    "flow g() -> Bool {\n return true;\n}",
  );
  await expect(unstarted).toContainText(older);
  await writeFile(join(root, "lib.pym"), "flow g() -> Bool {\n return 3;\n}");
  await expect(unstarted).toContainText("A check of top.pym found one fault");
  await text.press("ControlOrMeta+a");
  await page.keyboard.insertText("flow g() -> Bool {\n return true;\n}");
  await expect(unstarted).toContainText(older);
  await text.press("ControlOrMeta+s");
  await expect
    .poll(() => readFile(join(root, "lib.pym"), "utf8"))
    .toContain("return true");
  await expect(page.locator(".unsaved-dot[data-on]")).toHaveCount(0);
  await expect(unstarted).toContainText(older);
  await to(longFile);
  await expect(page.locator(".where")).toContainText(longFile);
  let held = { ...real };
  const hold = (by: object) => async (route: Route) => {
    held = {
      ...real,
      report: null,
      id: "held-layout-run",
      status: "running",
      request: { ...real.request, ...route.request().postDataJSON(), ...by },
    };
    await route.fulfill({ json: held });
  };
  await page.route("**/api/run", hold({}));
  await page.getByRole("button", { name: /Check design/ }).click();
  // The way to stop it stands with the sentence that tells of it, and Check
  // stays where it is.
  const stopIt = unstarted.getByRole("button", { name: "Stop", exact: true });
  await expect(stopIt).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Check design/ }),
  ).toBeVisible();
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
  // Escape in the text stops it too, where there is nothing for it to close.
  const stopped = page.waitForRequest("**/api/cancel");
  await text.press("Escape");
  await stopped;
  // The press is answered where it was made, and what was there before stays.
  const tell = (run: typeof held) => {
    for (const listener of app.service.listeners)
      listener({ kind: "run", run });
  };
  held = { ...held, sequence: held.sequence + 1, status: "cancelled" };
  tell(held);
  await expect(unstarted).toContainText(
    /The check was stopped\.\s*Before that: nothing wrong found/,
  );
  // Escape stops nothing that another window began; "Stop" does.
  held = {
    ...held,
    id: "run-of-another-window",
    status: "running",
    request: { ...held.request, clientId: "another window" },
  };
  tell(held);
  await expect(stopIt).toBeVisible();
  await text.press("Escape");
  await expect(stopIt).toHaveText("Stop");
  // Edited while a check runs, the new text is what Check checks.
  await page.unroute("**/api/run");
  await text.press("ControlOrMeta+End");
  await page.keyboard.type("// again");
  const begunAnew = page.waitForResponse("**/api/run");
  await page.getByRole("button", { name: /Check design/ }).click();
  const { id: newest } = (await (await begunAnew).json()) as { id: string };
  await expect
    .poll(() =>
      app.service.runs
        .find(({ id }) => id === newest)
        ?.report?.snapshot.files.some(({ text }) => text.includes("// again")),
    )
    .toBe(true);
  console.log(
    JSON.stringify({
      engine,
      version: browser.version(),
      result:
        "Header controls fit a 320–1440px width sweep; text editing and unoccluded analysis pass laptop/tablet sizes",
    }),
  );
} finally {
  await close();
}
