// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
// Run through the bounded headless helper once independent review releases browser use.
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { startStudio } from "../dist/studio/server.js";
import { proposeContractChange } from "../dist/architecture/planning.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as edits from "../dist/architecture/edits.js";
import * as imports from "../dist/architecture/imports.js";
import { interceptFirst } from "./browser-intercept.ts";
import { causeOf, planQuestion } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-retitle-ui-"));
let app, browser;
try {
  app = await startStudio({ path: root });
  const signal = new AbortController().signal;
  const baseline = await imports.importArchitecture(
    app.service.architecture,
    "WAL design",
    [{ path: "design.md", text: "## Write ahead log {#storage}\nUse WAL." }],
    signal,
  );
  const target = baseline.entities.find((e) => e.kind === "heading");
  const original = {
    ...proposeContractChange("D1", target, baseline.id),
    title: "Adopt WAL",
    status: "accepted",
  };
  const planned = await studio.savePlanItem(
    app.service,
    baseline.id,
    original,
    "Decision",
    signal,
  );
  await edits.editArchitectureDocument(
    app.service.architecture,
    planned.id,
    "design.md",
    "## Separate journal {#storage}\nUse a separate journal.",
    "Retitle",
    signal,
  );
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await planQuestion(page, "Needs attention").click();
  // A new name stands once, as what was and is, with the records that rest on it.
  const called = causeOf(
    page,
    "“Write ahead log” is called “Separate journal” now",
  );
  await expect(called).toContainText("One rests on it");
  await interceptFirst(page, "**/api/architecture/record?*", (route) =>
    route.fulfill({ status: 500, json: { error: "Busy." } }),
  );
  await called.click();
  const cause = page.locator(".cause"),
    adopts = cause.getByRole("checkbox", { name: "Adopt WAL still fits" });
  // Nobody says that it fits before what it was and is stands there.
  await expect(cause).toContainText("What changed could not be read");
  await expect(adopts).toBeDisabled();
  await cause.getByRole("button", { name: "Try again" }).click();
  for (const words of ["Write ahead log", "Separate journal", "Use WAL."])
    await expect(cause).toContainText(words);
  // Nobody is ticked before somebody does it, and nothing is offered till then.
  await expect(adopts).not.toBeChecked();
  const fits = cause.getByRole("button", { name: /still fits?$/ });
  await expect(fits).toHaveCount(0);
  await adopts.check();
  await fits.press("Enter");
  await expect(called).toHaveCount(0);
  await expect(
    page.getByRole("heading", { level: 2, name: "Separate journal" }),
  ).toBeFocused();
  // What is said of it is taken back as exactly as it was.
  const undo = page.getByRole("button", { name: /^Undo/ });
  await undo.click();
  await expect(called).toBeVisible();
  await cause.getByRole("link", { name: "Adopt WAL", exact: true }).click();
  const work = page.locator(".architecture-detail");
  await expect(work).toContainText("renamed since it was connected");
  await work.getByRole("button", { name: /still fits$/ }).click();
  await expect(work).not.toContainText("renamed since");
  await undo.click();
  await expect(work).toContainText("renamed since it was connected");
  await work.getByRole("button", { name: "Look at the change" }).click();
  await expect(work).toContainText("Write ahead log");
  await expect(work).toContainText("Separate journal");
  await expect(work).toContainText("Use WAL.");
  await expect(work).toContainText("Use a separate journal.");
  // It is another once more, and the page still shows the one before: it is
  // that one that fits.
  let showNewer;
  const isShown = new Promise((done) => (showNewer = done)),
    recordOf = (id) => (url) =>
      url.pathname.endsWith("/api/architecture/record") &&
      url.searchParams.get("id") === id;
  await page.route(recordOf(target.id), async (route) => {
    await isShown;
    await route.continue();
  });
  const isRead = page.waitForResponse((response) =>
    recordOf("plan:D1")(new URL(response.url())),
  );
  await edits.editArchitectureDocument(
    app.service.architecture,
    (await queries.architectureOverview(app.service.architecture)).index.id,
    "design.md",
    "## Separate journal {#storage}\nUse two journals.",
    "Reword",
    signal,
  );
  await isRead;
  await work.getByRole("button", { name: /still fits$/ }).click();
  await expect(work).toContainText("since it was looked at");
  showNewer();
  await work.getByRole("button", { name: "Look at the change" }).click();
  await expect(work).toContainText("Use two journals.");
  await work.getByRole("button", { name: /still fits$/ }).click();
  await expect(work).not.toContainText("since it was looked at");
  await planQuestion(page, "Needs attention").click();
  await expect(
    page.getByRole("heading", { name: "Nothing needs attention" }),
  ).toBeVisible();
  const head = (await queries.architectureOverview(app.service.architecture))
    .index;
  const saved = await queries.architectureRecord(
    app.service.architecture,
    head.id,
    "plan:D1",
  );
  assert.equal(saved.data.originRevision, baseline.id);
  assert.ok(saved.data.linkReviewRevision);
  // Accepted again after its wording changed, and taken back: the wording
  // agreed to before is known as it was.
  const decision = async () =>
    (
      await queries.architectureRecord(
        app.service.architecture,
        (await queries.architectureOverview(app.service.architecture)).index.id,
        "plan:D1",
      )
    ).data;
  await planQuestion(page, "All records").click();
  await page.locator(".plan-row").filter({ hasText: "Adopt WAL" }).click();
  await work.getByRole("button", { name: "Change title" }).click();
  await work.getByLabel("title", { exact: true }).fill("Adopt WAL journal");
  await page.keyboard.press("Enter");
  const again = work.getByRole("button", { name: "Accept it again" });
  await expect(again).toBeVisible();
  const reworded = await decision();
  assert.ok(reworded.previousDecision);
  await again.click();
  await expect(again).toHaveCount(0);
  // The page can have read that before the line to undo it is there: until then
  // the line is still about the title.
  await expect(page.getByText(/^Changed the status of D1/)).toBeVisible();
  await undo.click();
  await expect(again).toBeVisible();
  assert.deepEqual(await decision(), reworded);
  // Or the old words are put back, and with them that it was accepted.
  const accepted = work.getByRole("region", { name: "Its accepted words" });
  await expect(accepted.locator("del")).toHaveCount(1);
  await expect(accepted.locator("ins")).toHaveText(/WAL journal/);
  await work.getByRole("button", { name: "Put the old words back" }).click();
  await expect(accepted).toHaveCount(0);
  const back = await decision();
  assert.equal(back.status, "accepted");
  assert.equal(back.previousDecision, undefined);
  await expect(
    page.getByText(/^Put the accepted words of D1 back/),
  ).toBeVisible();
  await undo.click();
  await expect(accepted).toBeVisible();
  assert.deepEqual(await decision(), reworded);
  // Its tickets are written in their place: put on, one taken off, and that
  // undone. That is no change of the decision.
  await work.getByRole("button", { name: "Add to this record" }).click();
  await work.getByRole("menuitem", { name: "A ticket" }).click();
  const names = work.getByLabel("tickets", { exact: true });
  await expect(names).toBeFocused();
  await expect(names).toHaveAccessibleDescription(/are kept with the plan/);
  await names.fill("SHOP-142,BO-7");
  await names.press("Enter");
  const tickets = work.locator("[data-field=tickets]");
  await expect(tickets.getByRole("listitem")).toHaveText(["SHOP-142", "BO-7"]);
  await expect(undo).toBeVisible();
  assert.deepEqual((await decision()).tickets, ["SHOP-142", "BO-7"]);
  // The next change is told of in the same words: this line goes first, or Undo
  // could still be the one of this.
  const changed = page.getByText(/^Changed the tickets of D1/);
  await expect(changed).toBeVisible();
  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect(changed).toHaveCount(0);
  await tickets.getByRole("button", { name: "Change tickets" }).click();
  await names.fill("BO-7");
  await names.press("Enter");
  await expect(tickets.getByRole("listitem")).toHaveText(["BO-7"]);
  await expect(changed).toBeVisible();
  await undo.click();
  await expect(tickets.getByRole("listitem")).toHaveText(["SHOP-142", "BO-7"]);
  const withTickets = await decision();
  assert.equal(withTickets.previousDecision?.id, "D1");
  // What is begun and not kept stays, and is not kept from a page of the past.
  await tickets.getByRole("button", { name: "Change tickets" }).click();
  await names.fill("SHOP-142 BO-7 LATER-1");
  const goTo = (rev) =>
    page.evaluate(
      (hash) => (location.hash = hash),
      `#view=plan${rev}&record=plan:D1`,
    );
  await goTo(`&rev=${head.id}`);
  await expect(names).toHaveAccessibleDescription(
    /^Not kept yet\. This is an earlier version of the plan/,
  );
  await names.press("Enter");
  await expect(names).toHaveValue("SHOP-142 BO-7 LATER-1");
  assert.deepEqual(await decision(), withTickets);
  await goTo("");
  await expect(names).toHaveAccessibleDescription(/Enter keeps it/);
  await names.press("Escape");
  const revisionNow = async () =>
      (await queries.architectureOverview(app.service.architecture)).index.id,
    withThem = await revisionNow();
  await tickets.getByRole("button", { name: "Change tickets" }).click();
  await names.fill("");
  await names.press("Enter");
  await expect(
    work.getByRole("button", { name: "Add to this record" }),
  ).toBeFocused();
  await expect.poll(async () => "tickets" in (await decision())).toBe(false);
  // What was found is written there too, about the plan as one saw it, and
  // about another version once one says so.
  await work.getByRole("button", { name: "Add to this record" }).click();
  await work.getByRole("menuitem", { name: "Evidence" }).click();
  const without = await revisionNow();
  await work.getByLabel("its evidence", { exact: true }).fill("Tried it twice");
  await page.keyboard.press("Enter");
  const about = work.getByLabel("Version its evidence is about");
  // What one saw is the plan as the page had read it by then: before the tickets
  // were taken off, or since. Either is right.
  await expect(about).toHaveValue(new RegExp(`^(${withThem}|${without})$`));
  await about.selectOption(baseline.id);
  await expect
    .poll(async () => (await decision()).evidenceRevision)
    .toBe(baseline.id);
  // Under another ID its page goes along, and back with it.
  await work.getByText("More about this record", { exact: true }).click();
  await work.getByRole("button", { name: "Change its ID" }).click();
  await work.getByLabel("its ID", { exact: true }).fill("D9");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/record=plan:D9/);
  await expect(page.getByText(/^Changed the ID of D1/)).toBeVisible();
  await undo.click();
  await expect(page).toHaveURL(/record=plan:D1/);
  assert.equal((await decision()).evidence, "Tried it twice");
  console.log(
    "Renamed linked target is visible in Attention; explicit acknowledgement clears the reminder and preserves original provenance.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
