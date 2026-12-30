// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as imports from "../dist/architecture/imports.js";
import { openChanges } from "./studio-places.ts";
import { createRequirement } from "../dist/architecture/code-links.js";
import {
  answerQuestion,
  askQuestion,
} from "../dist/architecture/questions-change.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import AxeBuilder from "@axe-core/playwright";
import { until } from "./until.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-name-version-ui-"));
let app, browser;
try {
  app = await startStudio({ path: root });
  const original = await imports.importArchitecture(
    app.service.architecture,
    "Initial baseline",
    [{ path: "design.md", text: "Accepted design" }],
    new AbortController().signal,
  );
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await (
    await browser.newContext({ viewport: { width: 1500, height: 1050 } })
  ).newPage();
  await page.goto(app.url + "&view=editor");
  // Cancelling the naming form returns focus to the More menu's button.
  const more = page.getByRole("button", { name: "More", exact: true });
  await more.click();
  await page
    .getByRole("menuitem", { name: "Name current version", exact: true })
    .click();
  const form = page.getByRole("form", { name: "Name current version" });
  await form
    .getByRole("button", { name: "Cancel naming", exact: true })
    .click();
  await expect(form).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.click();
  await page
    .getByRole("menuitem", { name: "Name current version", exact: true })
    .click();
  await form
    .getByLabel("Version name", { exact: true })
    .fill("Ready for API review");
  // A user who moves on while the save is pending keeps their place: the
  // save is held, a tab is chosen, and the tab keeps focus once it lands.
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route("**/api/architecture/checkpoint", async (route) => {
    await held;
    await route.continue();
  });
  await form
    .getByRole("button", { name: "Save named version", exact: true })
    .click();
  const changes = page.getByRole("button", {
    name: "Attention",
    exact: true,
  });
  await changes.click();
  await expect(changes).toBeFocused();
  release();
  await expect(form).toHaveCount(0);
  await expect(changes).toBeFocused();
  const current = (await queries.architectureOverview(app.service.architecture))
    .index;
  assert.notEqual(current.id, original.id);
  assert.equal(current.snapshotHash, original.snapshotHash);
  await openChanges(page);
  // Saves that changed no record: a line by who saved, which opens to each.
  const baseline = page.getByRole("button", { name: /^Saved: Initial/ });
  await page.getByRole("button", { name: /^Saved: Ready for/ }).click();
  await baseline.click();
  const saves = page.locator(".history-saves").getByRole("listitem");
  await expect(saves).toHaveText([/Ready for API review/, /Initial baseline/]);
  await page.screenshot({
    path: browserEvidence("product-audit/named-checkpoint.png"),
    fullPage: true,
  });
  await saves
    .first()
    .getByRole("button", { name: "What it changed in the documents" })
    .click();
  await expect(saves.first()).toContainText("Nothing is different in them.");
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "Export all history", exact: true })
    .click();
  const preview = page.getByRole("dialog", { name: "Review history export" });
  await expect(preview).toContainText("Named revisions: 2");
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.click();
  await page
    .getByRole("menuitem", { name: "Export all history", exact: true })
    .click();
  await preview.getByRole("button", { name: "Download history" }).click();
  const download = await downloaded,
    path = join(root, "history.json");
  await download.saveAs(path);
  const archive = JSON.parse(await readFile(path, "utf8"));
  assert.equal(archive.schema, "pymtheg.architecture-history/v4");
  assert.equal(archive.snapshots.length, 1);
  assert.equal(archive.revisions.length, 2);
  assert.equal(archive.revisions[0].parentId, original.id);
  assert.equal(archive.revisions[1].parentId, null);
  await page.reload();
  await baseline.click();
  await saves.getByRole("link", { name: "The plan as it was then" }).click();
  await expect(
    page.getByText(/This is the plan as it was .*, not as it is today/),
  ).toBeVisible();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "Export all history", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "Name current version", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  // Nothing is added to it, and beside the map, which is of today, it says
  // that the list is not.
  await expect(
    page.getByRole("button", { name: "New record", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect(
    page.getByText(/show an earlier version of the plan/),
  ).toBeVisible();
  // Home is of the current plan: its links open that, not the historical
  // revision on show.
  await page.getByRole("link", { name: /^Pymtheg, .*: Home$/ }).click();
  await page
    .getByRole("region", { name: "Next to build" })
    .getByRole("button", { name: "Plan records from a document" })
    .click();
  await expect(page.getByText(/This is the plan as it was/)).toHaveCount(0);
  // What changed in the plan: records and an answer that came since.
  await createRequirement({ root, id: "R1", title: "Start" });
  await createRequirement({ root, id: "R2", title: "Total" });
  const asked = await askQuestion({
    root,
    by: { name: "Claude", is: "agent" },
    ask: { title: "How often is it read?", situation: "" },
  });
  await answerQuestion({
    root,
    question: asked.question,
    by: { name: "Sam", is: "person" },
    reply: { words: "Hourly" },
  });
  // One comes back to the map one was on: from the list there is the menu.
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: "List", exact: true }).click();
  await openChanges(page);
  // Nobody was here before: then the last days, a line for each record.
  const history = page.getByRole("region", { name: /changed in the plan$/ });
  await expect(history).toContainText(/In the last 7 days, \w+ records? /);
  await expect(
    history.getByRole("link", { name: /How often is it read\?/ }),
  ).toContainText("Sam decided “Hourly”.");
  await expect(history.getByRole("link", { name: /^\S+ Hourly/ })).toHaveCount(
    0,
  );
  // The time is in its address, and one comes back from a record to it.
  await history.getByRole("button", { name: "Today", exact: true }).click();
  await expect(page).toHaveURL(/show=history&time=today$/);
  const today = page.getByRole("region", { name: /^Today, \w+ records? / });
  const scan = await new AxeBuilder({ page })
    .include(".plan-history")
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  assert.deepEqual(
    scan.violations.map((v) => v.id),
    [],
    "What changed in the plan passes the automated accessibility scan",
  );
  // Many of one save open in their place, and pressed twice the rest come once.
  await changePlanVersion({
    root,
    action: "start",
    id: "v1",
    items: Array.from({ length: 45 }, (_, i) => ({
      ...{ item: `M${i}`, title: `Many ${i}`, kind: "requirement" },
    })),
  });
  await today.getByRole("button", { name: /^45 records at once/ }).click();
  const inside = today.locator(".history-inside").getByRole("listitem");
  await expect(inside).toHaveCount(40);
  await today.getByRole("button", { name: "Show more" }).dblclick();
  await expect(inside).toHaveCount(45);
  // A line opens what it was and is beside it; from there one comes to the
  // plan as it was, which says so and offers nothing, and back to the line.
  for (const acceptance of ["It starts.", "It starts at once."])
    await changePlanVersion({
      ...{ root, action: "plan" },
      items: [{ item: "R1", acceptance }],
    });
  const start = today.getByRole("link", { name: /Start/ });
  // Where its beginning is not known, nor is how often it changed since then.
  // It is read again with every word of a save, so all answers are that one.
  const recordAnswers = "**/api/plan-changes/record?*";
  await page.route(recordAnswers, async (route) => {
    const response = await route.fetch(),
      kept = await response.json();
    const steps = kept.steps.slice(0, -1);
    await route.fulfill({ response, json: { ...kept, steps } });
  });
  await start.click();
  const known = page.getByRole("heading", { name: /^The changes of it/ });
  await expect(known).toHaveText("The changes of it that are known");
  await page.unroute(recordAnswers);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await start.click();
  await expect(page).toHaveURL(/show=history&time=today&changed=R1$/);
  const side = page.getByRole("complementary", { name: "Start" });
  await expect(side).toContainText("Changed twice since it was written down");
  await expect(
    side.getByRole("link", { name: "Open the record" }),
  ).toBeVisible();
  const then = side.getByRole("link", { name: "The plan as it was then" });
  await then.last().click();
  const band = page.locator(".past-band");
  await expect(band).toContainText("not as it is today");
  const record = page.locator(".architecture-detail");
  await expect(
    record.getByRole("heading", { level: 2, name: "Start" }),
  ).toBeVisible();
  await expect(record).not.toContainText("It starts.");
  // Its own history ends at the version one is in.
  await record.getByText("History", { exact: true }).click();
  await expect(record).toContainText("Not changed since");
  await expect(
    record.getByRole("button", { name: /^(Change|Say) / }),
  ).toHaveCount(0);
  // What the open version still plans would be gone: that is said, and no more.
  const back = band.getByRole("button", { name: /^Take the plan back/ });
  await back.click();
  const notYet = page.getByRole("dialog", {
    name: "The plan cannot go back to this yet",
  });
  await expect(notYet.getByRole("link", { name: "Many 0" })).toBeVisible();
  await expect(notYet.getByRole("button")).toHaveText(["Close"]);
  await notYet.getByRole("button", { name: "Close" }).click();
  await band.getByRole("button", { name: "Back to what changed" }).click();
  await expect(start).toBeFocused();
  await expect(side).toBeVisible();
  // Taking the plan back says first what it does, and is a save of its own.
  // The newest change has no such link: that is the plan of today.
  await expect(then).toHaveCount(2);
  await then.first().click();
  await back.click();
  const question = page.getByRole("dialog", { name: /^Take the plan back to/ });
  await expect(question).toContainText("One record will be as it was");
  const take = question.getByRole("button", { name: "Take the plan back" });
  await expect(take).toBeEnabled();
  // Saved elsewhere meanwhile: it is refused, and told anew of the plan there
  // is then, which one can confirm.
  await createRequirement({ root, id: "R9", title: "Elsewhere" });
  await take.click();
  await expect(question.getByRole("alert")).toContainText("changed since");
  await question.getByRole("button", { name: "Leave it as it is" }).click();
  await back.click();
  await expect(question).toContainText("one will be gone");
  await expect(question.getByRole("listitem")).toHaveText(["Elsewhere"]);
  await take.click();
  await expect(band).toHaveCount(0);
  await expect(page).toHaveURL(/show=history$/);
  await expect(
    page.getByRole("link", { name: /Start.*in Studio/ }),
  ).toContainText("Changed three times since");
  // Pressed twice, the older changes of a record come once.
  for (let i = 0; i < 18; i++)
    await changePlanVersion({
      ...{ root, action: "plan" },
      items: [{ item: "R1", acceptance: `It starts, ${i}.` }],
    });
  // No word of these saves is still to come, which would begin the list anew.
  await page.reload();
  await page.getByRole("link", { name: /Start/ }).click();
  await side.getByRole("button", { name: "Show older" }).dblclick();
  await expect(side).toContainText("since it was written down");
  await expect(side.locator(".change-steps li")).toHaveCount(22);
  // The button is gone: the focus is on the first of those that came.
  await expect(side.locator(".change-steps li").nth(20)).toBeFocused();
  await side.getByRole("button", { name: "Close" }).click();
  // Nobody was here before, so these are the last days. Who has read on in them
  // is told that something is newer, and it comes when asked for.
  for (let i = 0; i < 6; i++)
    await changePlanVersion({
      ...{ root, action: "plan" },
      items: Array.from({ length: 8 }, (_, j) => ({
        ...{ item: `L${i}${j}`, title: `Late ${i}${j}`, kind: "requirement" },
      })),
    });
  await expect(history.getByRole("link", { name: /Late 57/ })).toBeVisible();
  await history.getByRole("button", { name: "Show older" }).click();
  await expect(history.getByRole("link", { name: /Late 00/ })).toBeVisible();
  await createRequirement({ root, id: "R3", title: "Newest" });
  await history.getByRole("button", { name: "Show it" }).click();
  // Each change leads to the plan as it was then, also the only one of its
  // record; the newest is the plan of today.
  await history.getByRole("link", { name: /Newest/ }).click();
  const newest = page.getByRole("complementary", { name: "Newest" });
  await expect(newest).toContainText("It was written down");
  await expect(newest.getByRole("link", { name: /as it was/ })).toHaveCount(0);
  await newest.getByRole("button", { name: "Close" }).click();
  await history.getByRole("link", { name: /Late 57/ }).click();
  await page
    .getByRole("complementary", { name: "Late 57" })
    .getByRole("link", { name: "The plan as it was then" })
    .click();
  await expect(band).toContainText("not as it is today");
  await band.getByRole("button", { name: "Back to what changed" }).click();
  await page
    .getByRole("complementary", { name: "Late 57" })
    .getByRole("button", { name: "Close" })
    .click();
  // Nothing since one was here: that is said, and the last days are below it.
  const plan = (item) =>
    changePlanVersion({ ...{ root, action: "plan" }, items: [item] });
  await plan({ item: "A1", title: "Alpha", kind: "requirement" });
  // Later than Alpha was written down.
  const written = new Date().toISOString();
  let at = written;
  await until(() => (at = new Date().toISOString()) > written);
  // Alpha gets another ID since then, and a new record the one it had.
  await plan({ item: "A2", renameFrom: "A1" });
  await plan({ item: "A1", title: "Beta", kind: "requirement" });
  const sinceVisit = "**/api/plan-changes?since=visit";
  await page.route(sinceVisit, (route) =>
    route.fulfill({
      json: {
        ...{ visit: at, items: [], names: {}, upTo: 9 },
        counts: {
          ...{ new: 0, changed: 0, back: 0, gone: 0, passed: 0 },
          isMore: false,
        },
      },
    }),
  );
  await page.reload();
  const nothing = page.getByRole("region", {
    name: /^No record of the plan changed since today, /,
  });
  await expect(nothing.getByRole("link", { name: /Newest/ })).toBeVisible();
  await expect(
    nothing.getByRole("button", { name: "Since you were here" }),
  ).toHaveAttribute("aria-pressed", "true");
  // Whatever ID it had, each way there and back leads to the same record.
  const studio = page.url().replace(/#.*/, "");
  await page.unroute(sinceVisit);
  await page.route(sinceVisit, async (route) => {
    const url = route.request().url().replace("since=visit", `since=${at}`),
      response = await route.fetch({ url });
    await route.fulfill({
      response,
      json: { ...(await response.json()), visit: at },
    });
  });
  await page.goto(`${studio}#view=plan&show=history&time=visit&changed=A2`);
  await page.reload();
  const alpha = page.getByRole("complementary", { name: "Alpha" });
  await expect(alpha).toContainText("Its ID was A1 before.");
  await alpha.getByRole("link", { name: "See it as it was before" }).click();
  const isAlpha = record.getByRole("heading", { level: 2, name: "Alpha" }),
    goBack = band.getByRole("button", { name: "Back to what changed" });
  await expect(isAlpha).toBeVisible();
  await goBack.click();
  await alpha.getByRole("link", { name: "Open the record" }).click();
  await expect(isAlpha).toBeVisible();
  await record.getByText("History", { exact: true }).click();
  await expect(record).toContainText("Changed once since it was written down");
  await record
    .getByRole("link", { name: "The plan as it was then" })
    .last()
    .click();
  await expect(isAlpha).toBeVisible();
  await goBack.click();
  await expect(alpha).toContainText("Changed once since it was written down");
  console.log(
    "Named checkpoint GUI: two names, one content snapshot, no invented content diff, portable v4 history, reload and historical-view protection.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
