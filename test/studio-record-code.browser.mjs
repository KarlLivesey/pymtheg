// SPDX-License-Identifier: MIT
// The code of a planning record on its page: linked, looked at, suggested and
// taken off. How it follows the files on disk: studio-record-code-sync. The
// plan's versions have a journey of their own.
import assert from "node:assert/strict";
import { expect as baseExpect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { interceptFirst, switchedRoute } from "./browser-intercept.ts";
import { openRecordCode } from "./browser-record-code.ts";
import {
  createCodeLink,
  removeCodeLink,
  createRequirement,
} from "../dist/architecture/code-links.js";
import { sayFeedback } from "../dist/architecture/feedback-change.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
const expect = baseExpect.configure({ timeout: 0 }),
  { root, options, app, page, close, linked, codeOf } = await openRecordCode();
/** Holds the answers to a search of records back, from when it is told to. */
const search = {};
try {
  const held = await switchedRoute(
    page,
    /\/api\/search\?in=records/,
    async (route) => {
      const { answered, isLost } = search;
      search.heard();
      await answered;
      await (isLost ? route.abort() : route.fallback());
    },
  );
  search.hold = (isLost = false) => {
    search.isLost = isLost;
    search.asked = new Promise((heard) => (search.heard = heard));
    search.answered = new Promise((answer) => {
      search.answer = () => {
        held.off();
        answer();
      };
    });
    held.on();
  };
  await page.reload();
  const rowOf = (hasText) => page.locator(".plan-row").filter({ hasText });
  await rowOf("Total").first().click();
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
  const side = graph.locator(".file-page > aside"),
    chosen = graph.locator(".text-chosen");
  await expect(side.getByRole("heading", { level: 2 })).toHaveText("total");
  await expect(chosen.filter({ hasText: "return start(1);" })).toHaveCount(1);
  // A flag at the line leads to what was said of it, and Back to the line.
  const flag = graph.locator(".said-signs .cm-gutterElement:has(svg)");
  await expect(flag).toHaveCount(1);
  await flag.click();
  await expect(page.locator(".question-page")).toContainText(remark.name);
  await page.goBack();
  await expect(side.getByRole("heading", { level: 2 })).toHaveText("total");
  // What it was built for can be said there: a record is looked for by its
  // name and linked, and that is taken back. Escape leaves it as it is.
  const builtFor = side.getByRole("region", { name: "Built for" }),
    linkAnother = side.getByRole("button", { name: "Link another record" }),
    sought = side.getByRole("combobox", { name: "What total was built for" }),
    offered = side.getByRole("option");
  await linkAnother.press("Enter");
  await expect(sought).toBeFocused();
  await sought.press("Escape");
  await expect(linkAnother).toBeFocused();
  await linkAnother.press("Enter");
  // What other code here is linked with is offered at once, and none of it is
  // taken until one goes to it. The one it is linked with is none to choose.
  await expect(offered).toHaveText([/Start/]);
  await sought.press("Enter");
  await expect(sought).toBeFocused();
  await expect(
    side.locator('[role="option"][aria-selected="true"]'),
  ).toHaveCount(0);
  // What others plan here meanwhile stands there too, what is of another kind
  // last, and the keys go through just what is seen.
  const inApp = (item, kind, title) =>
    changePlanVersion({
      ...options,
      action: "plan",
      items: [
        { item, kind, title, location: { path: "app.ts", symbol: item } },
      ],
    });
  const taken = side.locator('[role="option"][aria-selected="true"]');
  await inApp("R20", "type", "Shape");
  await inApp("R21", "function", "Counted");
  await expect(offered).toHaveText([/Counted/, /Shape/, /Start/]);
  await sought.press("ArrowDown");
  await expect(taken).toHaveText(/Counted/);
  await sought.press("ArrowDown");
  await expect(taken).toHaveText(/Shape/);
  // The one gone to stays so while others change it or what is around it.
  await inApp("R20", "function", "Form");
  await expect(taken).toHaveText(/Form/);
  await sought.press("Enter");
  await expect(page.getByText("total is linked to Form")).toBeVisible();
  await expect(builtFor).toContainText("Form");
  await linkAnother.press("Enter");
  await expect(offered).toHaveText([/Counted/, /Start/]);
  await sought.fill("Total");
  await expect(side).toContainText("No record is called “Total”.");
  // Found ones follow the plan as well, and are called what they are now.
  await sought.fill("counted");
  await expect(taken).toHaveText(/Counted/);
  await inApp("R21", "function", "Counted twice");
  await expect(taken).toHaveText(/Counted twice/);
  const { link: elsewhere } = await createCodeLink({
    ...options,
    record: "R21",
    selector: "total",
  });
  await expect(offered).toHaveCount(0);
  await sought.press("Enter");
  await expect(sought).toBeFocused();
  await removeCodeLink({ ...options, link: elsewhere.id });
  await expect(taken).toHaveText(/Counted twice/);
  // The lines of the last answer stay until the next one comes, but none of them
  // is chosen, and Enter takes nothing, then or later.
  await inApp("R10", "function", "Tenth");
  await sought.fill("R10");
  await expect(taken).toHaveText(/Tenth/);
  search.hold();
  await sought.fill("R1");
  await search.asked;
  await expect(offered).toHaveText([/Tenth/]);
  await expect(taken).toHaveCount(0);
  await expect(sought).not.toHaveAttribute("aria-activedescendant");
  await sought.press("Enter");
  search.answer();
  await expect(taken).toHaveText(/R1.*Start/);
  await expect(sought).toBeFocused();
  await expect(builtFor).not.toContainText("Start");
  // One gone to meanwhile is one's own choice, and stays so.
  search.hold();
  await sought.fill("R10");
  await search.asked;
  await expect(taken).toHaveCount(0);
  await sought.press("ArrowDown");
  await expect(taken).toHaveText(/Tenth/);
  search.answer();
  await expect(taken).toHaveText(/Tenth/);
  // Where that is found no more, no other is chosen for it, whatever is saved.
  await sought.fill("tenth");
  await expect(taken).toHaveText(/Tenth/);
  await sought.press("ArrowDown");
  await inApp("R10", "function", "Other");
  await expect(offered).toHaveCount(0);
  await inApp("R10", "function", "Tenth");
  await expect(offered).toHaveText([/Tenth/]);
  await expect(taken).toHaveCount(0);
  // However late it comes, the best of an answer stands first and is chosen.
  await sought.fill("");
  await sought.fill("R10");
  await expect(taken).toHaveText(/Tenth/);
  search.hold();
  await sought.fill("R1");
  await expect(side).toContainText("Still looking…");
  await expect(taken).toHaveCount(0);
  search.answer();
  await expect(taken).toHaveText(/R1.*Start/);
  await expect(offered.first()).toHaveText(/R1.*Start/);
  // Of what was there before one that failed none is.
  search.hold(true);
  await sought.fill("R10");
  await search.asked;
  search.answer();
  await expect(side).toContainText("The plan did not answer.");
  await expect(offered).toHaveText([/Tenth/, /Try again/]);
  await expect(taken).toHaveCount(0);
  await sought.press("Enter");
  await expect(sought).toBeFocused();
  await sought.press("ArrowUp");
  await sought.press("Enter");
  await expect(taken).toHaveText(/Tenth/);
  await sought.fill("star");
  await expect(offered).toHaveText([/R1.*Start.*requirement/]);
  await expect(sought).toBeFocused();
  await sought.press("Enter");
  await expect(builtFor).toContainText("Start");
  await expect(linkAnother).toBeFocused();
  await expect(
    graph.locator(".cm-line").filter({ hasText: "function total" }),
  ).toContainText("and 2 more");
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(builtFor).not.toContainText("Start");
  await expect(builtFor).toContainText("Total");
  await page.goBack();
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
  // Until it is read the one before it stands there, with a menu of its own.
  await expect(detail.getByRole("heading", { name: "Placed" })).toBeVisible();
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
  const itsParent = detail.getByRole("combobox", {
    name: "What it is part of",
  });
  await itsParent.fill("In between");
  const found = detail.getByRole("option", { name: /R77.*In between/ });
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
  // What the lines round it are part of comes first, before a letter is typed.
  await rowOf("In between").click();
  await expect(
    detail.getByRole("heading", { name: "In between" }),
  ).toBeVisible();
  await add("What it is part of");
  await expect(
    detail
      .getByRole("group", { name: "Others here are part of" })
      .getByRole("option"),
  ).toHaveText([/Start/]);
  const whole = detail.getByRole("combobox", { name: "What it is part of" });
  await whole.press("Escape");
  await changePlanVersion({
    ...options,
    action: "plan",
    items: [{ item: "R77", parent: "R7" }],
  });
  // None of its own parts can be chosen; of one further down, which the page
  // does not know, it says below the field why not.
  await rowOf("Start").first().click();
  await expect(
    detail.getByRole("heading", { level: 2, name: "Start" }),
  ).toBeVisible();
  await add("What it is part of");
  await whole.fill("R7");
  await expect(
    detail.getByRole("listbox", { name: "Found" }).getByRole("option"),
  ).toHaveText([/In between/]);
  await whole.press("Enter");
  await expect(
    detail.locator("[data-field=parent]").getByRole("alert"),
  ).toContainText(
    "R1 would be part of itself: “In between” (R77) is part of it already, through R7.",
  );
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
  await expect(page).toHaveURL(new RegExp(selector));
  await expect(chosen.filter({ hasText: "return n + 1;" })).toHaveCount(1);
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
  console.log("the code of a record: ok");
} finally {
  await close();
}
