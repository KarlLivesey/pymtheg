// SPDX-License-Identifier: MIT
// The code of a planning record on its page: linked, looked at, suggested and
// taken off, and followed while files change on disk. The plan's versions have
// a journey of their own.
import { browserExecutable, browserType } from "./browser-launch.ts";
import { until } from "./until.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setupProject } from "../dist/project/setup.js";
import { startStudio } from "../dist/studio/server.js";
import { storagePath } from "../dist/storage/local.js";
import { daemonSocketPath } from "../dist/graph/daemon-client.js";
import {
  createCodeLink,
  createCodeLinks,
  removeCodeLink,
  createRequirement,
} from "../dist/architecture/code-links.js";
import { sayFeedback } from "../dist/architecture/feedback-change.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { interceptFirst } from "./browser-intercept.ts";

const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-record-code-ui-"));
let app, browser, context;
try {
  const { signal } = new AbortController();
  await setupProject(root, "Code of a record UI", false, signal, {
    trust: "source-only",
  });
  await writeFile(
    join(root, "app.ts"),
    "export function start(n: number) { return n + 1; }\nexport function total() { return start(1); }\n",
  );
  const options = { root };
  await createRequirement({ ...options, id: "R1", title: "Start" });
  await createRequirement({ ...options, id: "R2", title: "Total" });
  await createCodeLinks({
    ...options,
    links: [
      { record: "R1", selector: "start" },
      { record: "R2", selector: "total" },
    ],
  });
  await changePlanVersion({
    ...options,
    action: "start",
    id: "v1",
    items: [{ item: "R1", group: "core" }, { item: "R2" }],
  });
  // Auto-sync keeps the code index current (its daemon leaves with Studio).
  process.env.PYMTHEG_AUTO_SYNC = "1";
  process.env.PYMTHEG_GRAPH_DAEMON_LINGER_MS = "0";
  app = await startStudio({ path: root, autoSync: true });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  await page.goto(app.url + "&view=plan");
  const rowOf = (hasText) => page.locator(".plan-row").filter({ hasText });
  await rowOf("Total").first().click();
  const linked = page.getByRole("region", { name: "Code", exact: true });
  /** Its line, by the name that shows its source. */
  const codeOf = (name) =>
    linked.getByRole("button", {
      name: new RegExp(`source for linked ${name} in`),
    });
  /** What else can be done with it is in the menu of its line. */
  const choose = async (name, action) => {
    await linked.getByRole("button", { name: `More for ${name}` }).click();
    await linked.getByRole("menuitem", { name: action }).click();
  };
  await expect(codeOf("total")).toBeVisible();
  // Why it is so is asked of the code beside its link, and in the code graph.
  await choose("total", "Why is it as it is?");
  await expect(linked.getByRole("region", { name: "Why total" })).toContainText(
    "Nothing says why.",
  );
  await choose("total", "Why is it as it is?");
  await expect(linked.getByRole("region", { name: "Why total" })).toHaveCount(
    0,
  );
  // Said about a line of it, that is seen below its link, and at the line where
  // its source is shown; the thread is one press away.
  await sayFeedback({
    root,
    by: { name: "Claude", is: "agent" },
    words: "One is a riddle",
    about: [{ of: "file", path: "app.ts", line: 2 }],
  });
  const remark = { name: "One is a riddle" };
  await linked.getByRole("link", remark).press("Enter");
  await expect(page.locator(".question-page")).toContainText(remark.name);
  await page.goBack();
  await expect(linked.getByRole("link", remark)).toBeFocused();
  await choose("total", "Open in code graph");
  const graph = page.getByRole("region", { name: "Code graph", exact: true });
  await expect(
    graph.getByRole("region", { name: "Why", exact: true }),
  ).toContainText("Nothing says why.");
  await expect(graph.locator(".file-inside [aria-current]")).toContainText(
    "total",
  );
  await expect(graph.getByRole("region", { name: "Source" })).toContainText(
    "return start(1);",
  );
  await expect(graph.getByRole("link", remark)).toBeVisible();
  await expect(graph.locator(".said-flag")).toHaveCount(1);
  // The flag scrolls with its line, where the code is longer than its room.
  const fromItsNumber = await graph
    .locator(".code-graph-source:has(.said-flag)")
    .evaluate((code) => {
      code.style.maxHeight = "12px";
      const flag = code.querySelector(".said-flag"),
        top = (one) => one.getBoundingClientRect().top,
        away = () => Math.round(top(flag) - top(flag.parentElement)),
        before = away();
      code.scrollTop = 12;
      return { scrolled: code.scrollTop, moved: away() - before };
    });
  expect(fromItsNumber).toEqual({ scrolled: 12, moved: 0 });
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(linked).toBeVisible();
  const { link: started } = await createCodeLink({
    ...options,
    record: "R2",
    selector: "start",
  });
  await expect(codeOf("start")).toBeVisible();
  await createRequirement({ ...options, id: "R4", title: "Report" });
  await expect(
    page.locator(".plan-row").filter({ hasText: "Report" }),
  ).toBeVisible();
  await expect(codeOf("start")).toBeVisible();
  // One removed elsewhere leaves the focus with the links, not with the page.
  await linked.getByRole("button", { name: "More for start" }).focus();
  await removeCodeLink({ ...options, link: started.id });
  await expect(codeOf("start")).toHaveCount(0);
  await expect(
    linked.getByRole("heading", { name: "Code", exact: true }),
  ).toBeFocused();
  await createCodeLink({ ...options, record: "R2", selector: "start" });
  await expect(codeOf("start")).toBeVisible();
  // So with a connection of the plan: it stays with the record.
  const needsStart = (change) =>
    changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R4", [change]: [{ kind: "depends-on", to: "R1" }] }],
    });
  // The network fails while the plan is read again: the page asks once more.
  await interceptFirst(page, "**/api/architecture?summary=1*", (route) =>
    route.abort("internetdisconnected"),
  );
  await needsStart("connections");
  await page.locator(".plan-row").filter({ hasText: "Report" }).click();
  const needed = page
    .getByRole("region", { name: "Needs", exact: true })
    .getByRole("button", { name: /Start/ });
  await needed.focus();
  await needsStart("disconnect");
  await expect(needed).toHaveCount(0);
  await expect(
    page.getByRole("heading", { level: 2, name: "Report" }),
  ).toBeFocused();
  await page.locator(".plan-row").filter({ hasText: "Total" }).first().click();
  await expect(codeOf("start")).toBeVisible();
  // Removing a link asks first; keeping it changes nothing.
  await choose("start", "Remove link to start");
  const confirm = linked.getByRole("group", { name: "Remove link to start?" });
  await confirm.getByRole("button", { name: "Keep link" }).click();
  await expect(codeOf("start")).toBeVisible();
  await expect(
    linked.getByRole("button", { name: "More for start" }),
  ).toBeFocused();
  await choose("start", "Remove link to start");
  await confirm.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(codeOf("start")).toHaveCount(0);
  await expect(codeOf("total")).toBeVisible();
  // Deleting a record asks first, and is refused while code links to it.
  const detail = page.getByRole("main");
  await detail.getByText("More about this record", { exact: true }).click();
  await detail.getByRole("button", { name: "Delete this record" }).click();
  await detail
    .getByRole("group", { name: "Delete R2?" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(detail.getByText(/^R2 has \d+ code links?\./)).toBeVisible();
  // A delete for R4 as a page showed it before a change is refused; the
  // page's own delete below names the record as it is.
  const staleDelete = await fetch(
    new URL("/api/plan-versions/remove-record", app.url),
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${app.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ item: "R4", expectedHash: "an older R4" }),
    },
  );
  assert.equal(staleDelete.status, 409, await staleDelete.text());
  await page.locator(".plan-row").filter({ hasText: "Report" }).click();
  // Nothing shares a word with it: that is said too.
  await detail.getByRole("button", { name: "Add to this record" }).click();
  await detail.getByRole("menuitem", { name: "Its code", exact: true }).click();
  await expect(linked).toContainText(
    "No code clearly fits this record. Search for it below.",
  );
  await detail.getByText("More about this record", { exact: true }).click();
  await detail.getByRole("button", { name: "Delete this record" }).click();
  await detail
    .getByRole("group", { name: "Delete R4?" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await expect(page.getByText("Deleted planning record R4")).toBeVisible();
  await expect(
    page.locator(".plan-row").filter({ hasText: "Report" }),
  ).toHaveCount(0);
  // Of two of one name only the planned one takes the place of the plan's.
  await writeFile(
    join(root, "worker.ts"),
    "export function run() {}\nexport class Worker {\n  run() {}\n}\n",
  );
  await changePlanVersion({
    ...options,
    action: "plan",
    items: [
      {
        item: "R8",
        title: "Work",
        kind: "requirement",
        location: { path: "worker.ts", symbol: "Worker.run" },
      },
    ],
  });
  const planned = linked.getByLabel("Where its code will be");
  const { link: wrong } = await createCodeLink({
    ...options,
    record: "R8",
    selector: "worker.ts:1:17",
  });
  await rowOf("Work").click();
  await expect(codeOf("run")).toBeVisible();
  await expect(planned).toContainText("Worker.run");
  await removeCodeLink({ ...options, link: wrong.id });
  await createCodeLink({ ...options, record: "R8", selector: "Worker.run" });
  await expect(planned).toHaveCount(0);
  await expect(codeOf("run")).toBeVisible();
  // What one writes there stays, and the focus in it, while others add
  // records; refused, it is there again.
  await createRequirement({ ...options, id: "R7", title: "Placed" });
  await rowOf("Placed").click();
  const add = async (what) => {
    await detail.getByRole("button", { name: "Add to this record" }).click();
    await detail.getByRole("menuitem", { name: what, exact: true }).click();
  };
  await add("Where its code will be");
  const itsFile = detail.getByLabel("its file or folder", { exact: true });
  await itsFile.fill("../else");
  await createRequirement({ ...options, id: "R77", title: "In between" });
  await expect(rowOf("In between")).toBeVisible();
  await expect(itsFile).toBeFocused();
  await itsFile.press("Enter");
  await expect(planned.getByRole("alert")).toContainText("was not kept");
  await add("Where its code will be");
  await expect(itsFile).toHaveValue("../else");
  await itsFile.press("Escape");
  await expect(
    detail.getByRole("button", { name: "Add to this record" }),
  ).toBeFocused();
  /** As a save in another tab. */
  const ask = async (path, body) => {
    const answer = await fetch(new URL(`/api/${path}`, app.url), {
      method: body ? "POST" : "GET",
      headers: {
        authorization: `Bearer ${app.token}`,
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(answer.status, 200, await answer.clone().text());
    return answer.json();
  };
  const setStatus = async (id, status) => {
    const { activeRevision: revision } = await ask("architecture?summary=1");
    const { data } = await ask(
      `architecture/record?revision=${revision}&id=plan:${id}`,
    );
    await ask("architecture/plan", {
      revision,
      target: { document: "architecture/plan.json", originalId: id },
      item: { ...data, status },
      label: "From another tab",
      answer: "saved",
    });
  };
  // An open menu keeps its focus and its keys while what is behind it is read
  // again.
  const status = detail.getByRole("button", { name: "Change status" });
  await status.press("Enter");
  const second = detail.getByRole("menuitemradio").nth(1);
  await page.keyboard.press("ArrowDown");
  await expect(second).toBeFocused();
  await changePlanVersion({
    ...options,
    action: "plan",
    items: [{ item: "R7", note: "Said by somebody else." }],
  });
  await expect(detail).toContainText("Said by somebody else.");
  await expect(second).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(status).toBeFocused();
  await expect(second).toHaveCount(0);
  // Also where the entry with the focus is what somebody else sets.
  await status.press("Enter");
  await page.keyboard.press("ArrowDown");
  await expect(second).toBeFocused();
  await setStatus("R7", "accepted");
  await expect(second).toHaveText("accepted");
  await expect(second).toHaveAttribute("aria-checked", "true");
  await expect(second).toBeFocused();
  await page.keyboard.press("Escape");
  // Nor is another kind that came while the choices were open; opened again,
  // it is what one sees.
  const kindOf = detail.getByLabel("Kind", { exact: true });
  await kindOf.dispatchEvent("pointerdown");
  await changePlanVersion({
    ...options,
    action: "plan",
    items: [{ item: "R7", kind: "risk" }],
  });
  await expect(kindOf).toHaveValue("risk");
  await kindOf.selectOption("component");
  await expect(detail.getByRole("alert")).toContainText(
    "changed elsewhere since",
  );
  await expect(kindOf).toHaveValue("risk");
  await kindOf.dispatchEvent("pointerdown");
  await kindOf.selectOption("requirement");
  await expect(page.getByText(/^Changed the kind of R7/)).toBeVisible();
  // Another parent that came while one looked for one is not written over.
  await add("What it is part of");
  const itsParent = detail.getByRole("textbox", { name: "What it is part of" });
  await itsParent.fill("In between");
  const found = detail.getByRole("button", { name: /R77 In between/ });
  await expect(found).toBeVisible();
  const readAgain = page.waitForResponse(/\/api\/architecture\/record\?.*R7/);
  await changePlanVersion({
    ...options,
    action: "plan",
    items: [{ item: "R7", parent: "R1" }],
  });
  await (await readAgain).finished();
  // Until it is drawn: only then it could be taken for what one saw.
  for (let frame = 0; frame < 3; frame++)
    await page.evaluate(() => new Promise(requestAnimationFrame));
  await found.click();
  await expect(detail.getByRole("alert")).toContainText(
    "changed elsewhere since",
  );
  await expect(detail.locator("[data-field=parent]")).toContainText("Start");
  // Candidate code is suggested with its reason, and linked only when chosen.
  await createRequirement({ ...options, id: "R5", title: "Start counting" });
  await page.locator(".plan-row").filter({ hasText: "Start counting" }).click();
  const suggested = linked.getByRole("region", { name: "Candidate code" });
  const candidate = suggested.getByRole("listitem");
  // Of three declarations none stands out: that is said, and what comes
  // nearest is shown when asked for.
  await detail.getByRole("button", { name: "Add to this record" }).click();
  await detail.getByRole("menuitem", { name: "Its code", exact: true }).click();
  await expect(suggested).toContainText("No code clearly fits this record.");
  await expect(candidate).toHaveCount(0);
  await suggested
    .getByRole("button", { name: "see what comes nearest" })
    .click();
  await expect(candidate).toContainText("start (function) in app.ts:1");
  // Retry a failed preview in place, without linking or losing focus.
  await page.setViewportSize({ width: 320, height: 640 });
  await interceptFirst(page, /\/api\/code-graph\/source\?/, (route) =>
    route.fulfill({ status: 503, json: { error: "Read failed" } }),
  );
  await candidate
    .getByRole("button", { name: "Preview source for start in app.ts" })
    .press("Enter");
  await expect(candidate.getByRole("alert")).toContainText("Read failed");
  const retry = candidate.getByRole("button", { name: "Retry preview" });
  await page.keyboard.press("Tab"); // Link start
  await page.keyboard.press("Tab");
  await expect(retry).toBeFocused();
  await expect(retry).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Enter");
  await expect(candidate.getByRole("region", { name: "Source" })).toContainText(
    "return n + 1;",
  );
  await expect(
    candidate.getByRole("button", { name: "Hide source for start in app.ts" }),
  ).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 800 });
  // Why it is suggested on a line of its own, apart from where it is.
  await expect(candidate.locator("small")).toHaveText("its name has start");
  const selector = await candidate
    .getByRole("button", { name: "Copy selector (app.ts:1)" })
    .getAttribute("title");
  assert.match(selector, /^symbol:[a-f0-9]{64}$/);
  await expect(
    candidate.getByRole("button", { name: "Copy location (app.ts:1)" }),
  ).toHaveAttribute("title", "app.ts:1");
  await candidate.getByRole("button", { name: /Open in code graph/ }).click();
  await expect(graph.locator(".file-inside [aria-current]")).toHaveAttribute(
    "data-row",
    selector,
  );
  await expect(graph.getByRole("region", { name: "Source" })).toContainText(
    "return n + 1;",
  );
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(linked).toContainText("None is linked yet.");
  await suggested.getByRole("button", { name: "Link start" }).click();
  await expect(linked).toContainText(/unchanged\s*start\s*app\.ts:1/);
  await expect(suggested).toHaveCount(0);
  // Code planned at one place and written at another is still proposed,
  // with the reason.
  await changePlanVersion({
    ...options,
    action: "plan",
    items: [
      {
        item: "R6",
        title: "Report totals",
        kind: "function",
        location: { path: "lib.ts", symbol: "total" },
      },
    ],
  });
  await page.locator(".plan-row").filter({ hasText: "Report totals" }).click();
  await expect(linked).toContainText(
    "Moved? Planned as total in lib.ts; the only total that can carry it is in app.ts.",
  );
  // How a function is meant to work is said on its page, each part in its place.
  const report = page.locator(".architecture-detail");
  await report.getByRole("button", { name: "Add to this record" }).click();
  await report.getByRole("menuitem", { name: "How it works" }).click();
  await report.getByLabel("what it is given", { exact: true }).fill("A number");
  await page.keyboard.press("Enter");
  const works = report.getByRole("region", { name: "How it works" });
  await expect(
    works.getByRole("button", { name: "Change what it is given" }),
  ).toBeFocused();
  await works.getByRole("button", { name: "Say what can go wrong" }).click();
  await works.getByLabel("what can go wrong", { exact: true }).fill("Nothing");
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("Changed the “can go wrong” of R6"),
  ).toBeVisible();
  await expect(works).toContainText(/Given\s*A number/);
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(
    works.getByRole("button", { name: "Say what can go wrong" }),
  ).toBeVisible();
  await expect(works).toContainText(/Given\s*A number/);
  // Auto-sync: an edit on disk reaches the open record's links with no click,
  // and no re-index button is offered while the index keeps itself current.
  // A machine whose watches are used up cannot show it (it syncs on demand).
  let auto;
  await until(async () => {
    auto = (
      await (
        await fetch(new URL("/api/code-index", app.url), {
          headers: { authorization: `Bearer ${app.token}` },
        })
      ).json()
    ).autoSync;
    return auto.mode !== "off";
  });
  if (/watch limit|limit on open watches/.test(auto.reason ?? ""))
    console.log(`auto-sync skipped: ${auto.reason}`);
  else {
    await page.getByRole("button", { name: "List", exact: true }).click();
    await page
      .locator(".plan-row")
      .filter({ hasText: "Total" })
      .first()
      .click();
    // The previous record can still show total as a candidate while
    // Total opens. Wait for the reader before typing in its search.
    await expect(
      page.getByRole("heading", { level: 2, name: "Total", exact: true }),
    ).toBeVisible();
    await expect(codeOf("total")).toBeVisible();
    // Nothing is said of an index that is kept current.
    await expect(linked).not.toContainText("Code index");
    await expect(
      linked.getByRole("button", { name: "Read it again" }),
    ).toHaveCount(0);
    await expect(linked).not.toContainText("code changed");
    const previewTotal = linked.getByRole("button", {
      name: "Preview source for linked total in app.ts",
    });
    // Its code is there: more of it is folded away until asked for.
    const search = linked.getByRole("textbox", { name: "Find code to link" });
    await expect(search).toBeHidden();
    await linked.getByText("Link more code", { exact: true }).click();
    await search.fill("start");
    const matches = linked.getByRole("list", { name: "Code to link" });
    await expect(matches).toContainText("start (function)");
    await matches
      .getByRole("button", { name: "Preview source for start in app.ts" })
      .click();
    const preview = matches.getByRole("region", { name: "Source" });
    await expect(preview).toContainText("return n + 1;");
    // A planning refresh replaces the hits. The same declaration stays
    // open with a fresh excerpt, but a renamed one below does not.
    const refreshed = page.waitForResponse(/\/api\/code-graph\/source\?/);
    await createRequirement({ ...options, id: "R91", title: "Another record" });
    await refreshed;
    await expect(preview).toContainText("return n + 1;");
    await previewTotal.click();
    await expect(linked.getByRole("region", { name: "Source" })).toContainText([
      "return start(1);",
      "return n + 1;",
    ]);
    // The keyboard stays where it is while the links are read again: on the
    // row's button, and below in the source itself.
    const hideTotal = linked.getByRole("button", {
      name: "Hide source for linked total in app.ts",
    });
    await expect(hideTotal).toBeFocused();
    const held = Promise.withResolvers();
    await interceptFirst(
      page,
      /\/api\/architecture\/code-links\?/,
      async (route) => {
        await held.promise;
        await route.continue();
      },
    );
    await createRequirement({ ...options, id: "R92", title: "One more" });
    await expect(linked).toContainText("Updating linked code…");
    await expect(hideTotal).toBeFocused();
    held.resolve();
    await expect(linked).not.toContainText("Updating linked code…");
    await expect(hideTotal).toBeFocused();
    const copyTotal = (line) =>
      linked.getByRole("button", { name: `Copy location (app.ts:${line})` });
    await copyTotal(2).focus();
    // The links arrive before the source: what is shown is not yet the code
    // they are about, so nothing of the row can be decided by it.
    const source = Promise.withResolvers();
    await page.route(/\/api\/code-graph\/source\?/, async (route) => {
      await source.promise;
      await route.continue();
    });
    const startFresh =
      "\nexport function startFresh(n: number) { return n + 1; }\n";
    await writeFile(
      join(root, "app.ts"),
      `${startFresh}export function total() { return startFresh(2); }\n`,
    );
    await expect(linked).toContainText("code changed");
    await expect(linked).not.toContainText("Updating linked code…");
    const stillFits = linked.getByRole("button", { name: "total still fits" });
    await expect(stillFits).toHaveAttribute("aria-disabled", "true");
    source.resolve();
    await expect(stillFits).toHaveAttribute("aria-disabled", "false");
    await expect(matches).toContainText("startFresh (function)");
    await expect(preview).toHaveCount(0);
    // The linked one stays open over every read, with the code of now.
    await expect(linked.getByRole("region", { name: "Source" })).toContainText(
      "return startFresh(2);",
    );
    await expect(copyTotal(3)).toBeFocused();
    await expect(linked).toContainText("code changed");
    // That it still fits counts also while the links are read once more, and
    // is taken back like any other change.
    const links = Promise.withResolvers();
    await page.route(/\/api\/architecture\/code-links\?/, async (route) => {
      await links.promise;
      await route.continue();
    });
    await writeFile(
      join(root, "app.ts"),
      `${startFresh}export function total() { return startFresh(2); }\n// More.\n`,
    );
    await expect(linked).toContainText("Updating linked code…");
    await stillFits.click();
    links.resolve();
    await expect(linked).not.toContainText("code changed");
    await page.getByRole("button", { name: /^Undo/ }).click();
    await expect(linked).toContainText("code changed");
    await copyTotal(3).focus();
    await expect(
      matches.getByRole("button", { name: "Link start", exact: true }),
    ).toHaveCount(0);
    // The linked code is gone, and its preview with the focus in it: first
    // the source, which leaves the focus on the row's button, then the row.
    await page.unroute(/\/api\/code-graph\/source\?/);
    await page.route(/\/api\/code-graph\/source\?/, (route) =>
      route.fulfill({ json: null }),
    );
    await createRequirement({ ...options, id: "R93", title: "And another" });
    await expect(linked).toContainText("No source is available");
    await expect(hideTotal).toBeFocused();
    await writeFile(join(root, "app.ts"), startFresh);
    await expect(linked).toContainText("not found");
    await expect(
      linked.getByRole("heading", { name: "Code", exact: true }),
    ).toBeFocused();
    // An exact selector can locate the renamed declaration from the new index.
    await linked
      .getByRole("checkbox", { name: "Use a graph selector" })
      .check();
    await search.fill("app.ts:2:18");
    await expect(matches).toContainText("startFresh (function) in app.ts:2:1");
    // It takes the place of the one that is gone, and gives it back.
    await linked.getByLabel("Link action").selectOption({ index: 1 });
    await matches
      .getByRole("button", { name: /^Replace total with startFresh/ })
      .click();
    await expect(linked).not.toContainText("not found");
    await page.getByRole("button", { name: /^Undo/ }).click();
    await expect(linked).toContainText("not found");
    // Closing Studio leaves nothing writing: the daemon it was the last
    // client of (no linger here) has released its lease and its socket.
    await app.close();
    app = undefined;
    assert.equal(existsSync(storagePath(root, "graphSync")), false);
    assert.equal(existsSync(daemonSocketPath(root)), false);
  }
  console.log("the code of a record: ok");
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
