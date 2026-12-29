// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { browserEvidence } from "./browser-evidence.ts";
import { withWriteStore } from "../dist/architecture/code-links-store.js";
import { importArchitectureFolder } from "../dist/architecture/import-source.js";
import { reviewAnswer } from "../dist/mcp/plan-reviews.js";
import { startStudio } from "../dist/studio/server.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { architectureDocument } from "../dist/architecture/store-document.js";
import {
  ofDocument,
  openHistory,
  openImport,
  openList,
} from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-arch-import-"));
let app, browser, context;
try {
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  context = await browser.newContext({
    viewport: { width: 1500, height: 1050 },
  });
  const page = await context.newPage();
  await page.goto(app.url + "&view=editor");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await openImport(page);
  const files = page.getByLabel("Architecture files", { exact: true });
  await files.setInputFiles({
    name: "invalid.json",
    mimeType: "application/json",
    buffer: Buffer.from([0xff, 0xfe]),
  });
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("not valid UTF-8");
  assert.equal(
    (await queries.architectureOverview(app.service.architecture)).index,
    null,
  );
  const original =
    '\uFEFF{"types":{"Money":{}},"functions":[{"id":"service.run","name":"run","owner":"service","metadata":"Retain café exactly"},{"id":"one","name":"one","owner":"service","status":"under_review"},{"id":"two","name":"two","owner":"service","status":"under-review"}]}';
  await files.setInputFiles({
    name: "bom.json",
    mimeType: "application/json",
    buffer: Buffer.from(original, "utf8"),
  });
  await page
    .getByRole("button", { name: "Preview import", exact: true })
    .click();
  assert.equal(
    (await queries.architectureOverview(app.service.architecture)).index,
    null,
  );
  await page
    .getByRole("button", { name: "Save reviewed import", exact: true })
    .click();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(
    page.locator(".plan-row").filter({ hasText: "service.run" }),
  ).toBeVisible();
  // Its function and its type came in with states of their own; the list has one
  // word for both, and the filter one entry, which finds both.
  await page.getByRole("button", { name: /^Filters/ }).click();
  const standing = page.getByLabel("Record status");
  await expect(
    standing.getByRole("option", { name: "from a design", exact: true }),
  ).toHaveCount(1);
  // On a phone what is chosen moves the button, and the panel stays in sight.
  await page.setViewportSize({ width: 390, height: 844 });
  await standing.selectOption({ label: "from a design" });
  await expect(page.locator(".plan-row")).toHaveCount(2);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await page.setViewportSize({ width: 1500, height: 1050 });
  // In the row, that is: for a moment the phone's panel says it as well.
  await expect(
    page.getByRole("status").filter({ hasText: /^2 records$/ }),
  ).toBeVisible();
  // So it is with one state that a design writes in two ways.
  await standing.selectOption({ label: "under review" });
  await expect(page.locator(".plan-row")).toHaveText([/^one/, /^two/]);
  await expect(standing.getByRole("option")).toHaveCount(3);
  await standing.selectOption("");
  await page.keyboard.press("Escape");
  const state = await queries.architectureOverview(app.service.architecture);
  assert.equal(
    (
      await architectureDocument(
        app.service.architecture,
        state.index.id,
        "bom.json",
      )
    ).text,
    original,
  );
  await page.locator(".plan-row").filter({ hasText: "service.run" }).click();
  await page
    .getByRole("button", { name: "Propose a change", exact: true })
    .click();
  // It goes through the line for a new record, which says what it changes.
  const line = page.getByRole("region", { name: "New record", exact: true });
  await expect(line.getByLabel("What it is called")).toHaveValue(
    "Change service.run",
  );
  await expect(line.getByLabel("Kind")).toHaveValue("decision");
  await expect(line).toContainText(/changes\s*service\.run/);
  await line.getByRole("button", { name: "Add and go on" }).click();
  await page
    .getByRole("textbox", { name: "what it is", exact: true })
    .fill("Require an idempotency key before retrying this operation.");
  await page.keyboard.press("Enter");
  await expect(page.getByText(/^Changed the note of /)).toBeVisible();
  const saved = await queries.architectureOverview(app.service.architecture);
  const decision = saved.index.entities.find((e) => e.kind === "decision");
  assert.ok(decision);
  const record = await queries.architectureRecord(
    app.service.architecture,
    saved.index.id,
    decision.id,
  );
  assert.equal(record.data.originRevision, state.index.id);
  assert.equal(record.data.links[0].target, "function:service.run");
  assert.equal(
    (
      await architectureDocument(
        app.service.architecture,
        saved.index.id,
        "bom.json",
      )
    ).text,
    original,
  );

  const { signal } = new AbortController();
  const options = { root };
  await changePlanVersion({
    ...options,
    action: "start",
    id: "v1",
    items: [
      { item: "R1", title: "Start" },
      { item: "R2", title: "Total" },
    ],
  });
  const panel = page.getByRole("region", { name: "Plan versions" });
  const openRecord = page.locator(".architecture-detail .inspector-top");
  // Review gates: a reviewer scores a target on the gate's criteria, and a
  // change to the design under review is frozen as a new round.
  const folder = join(root, "design");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "notes,extra.md"), "Review notes.");
  // Refresh the fixture through the same locked import as the CLI without
  // starting a new process for each edit.
  const document = async (text) => {
    await writeFile(join(folder, "requirements.md"), text);
    const result = await withWriteStore(root, { signal }, (store) =>
      importArchitectureFolder(root, store, folder, {}, signal),
    );
    assert.equal(result.exitCode, 0);
    return result.summary.revision;
  };
  await document("# Design\n\nStart counting.\n");
  // Closing and opening the panel reads it again.
  const reopen = async () => {
    for (let i = 0; i < 2; i++)
      await page.getByRole("link", { name: "Plan", exact: true }).click();
    await page.getByRole("button", { name: "Versions", exact: true }).click();
  };
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: "Versions", exact: true }).click();
  // A gate is added and edited in Studio; it is a design document, so the
  // design folder holds it, and MCP reads the gate Studio shows.
  const gateFile = join(
    root,
    ".pymtheg/design/documents/architecture/reviews/design.json",
  );
  const inFolder = async () =>
    existsSync(gateFile) ? JSON.parse(await readFile(gateFile, "utf8")) : null;
  await panel.locator("summary").filter({ hasText: "Review gates" }).click();
  await panel.getByRole("button", { name: "New review gate" }).click();
  const adding = panel.getByRole("form", { name: "Add review gate" });
  await adding.getByLabel("Gate name").fill("design");
  const reviewed = adding.getByLabel("Planning records reviewed");
  await reviewed.fill("R1");
  await adding.getByLabel("Find a review target").fill("Total");
  await adding.getByRole("button", { name: /R2 Total/ }).click();
  await expect(reviewed).toHaveValue("R1, R2");
  await adding.getByLabel("Criterion ID").fill("C1");
  await adding.getByLabel("Criterion title").fill("Complete");
  await adding.getByLabel("Most points").fill("5");
  await adding.getByLabel("Points a target needs").fill("4");
  const thresholdTarget = adding.getByLabel("Threshold target");
  const targetPoints = adding.getByLabel("Points for this target");
  await thresholdTarget.selectOption("R2");
  await targetPoints.fill("6");
  await thresholdTarget.selectOption("R1");
  await adding
    .getByLabel("Design documents under review")
    .fill('requirements.md, "notes,extra.md"');
  const addGate = adding.getByRole("button", { name: "Add review gate" });
  await addGate.click();
  await expect(thresholdTarget).toHaveValue("R2");
  await expect(targetPoints).toBeFocused();
  await targetPoints.fill("5");
  await addGate.click();
  const gate = panel.getByRole("region", { name: "Review gate design" });
  await expect(gate.getByRole("heading")).toHaveText(
    "design: 0 of 2 accepted · round 1",
  );
  await gate.getByLabel("Target ID").fill("r2");
  await expect(gate.getByRole("listitem")).toContainText(
    "R2 waiting for reviewers · needs 5",
  );
  await gate.getByLabel("Target status").selectOption("disputed");
  await expect(gate.getByRole("status")).toHaveText("No matching targets");
  assert.deepEqual((await inFolder())?.criteria, [
    { id: "C1", title: "Complete", max: 5 },
  ]);
  await gate.getByRole("button", { name: "Edit gate" }).click();
  const editing = panel.getByRole("form", { name: "Edit review gate design" });
  await expect(editing.getByLabel("Gate name")).toBeDisabled();
  const targets = editing.getByLabel("Planning records reviewed");
  await expect(targets).toHaveValue("R1, R2");
  await targets.fill("R1");
  await editing.getByLabel("Title", { exact: true }).fill("Design review");
  await editing.getByRole("button", { name: "Save review gate" }).click();
  await expect(gate.getByRole("heading")).toHaveText(
    "Design review: 0 of 1 accepted · round 1",
  );
  const folderGate = await inFolder();
  assert.equal(folderGate?.title, "Design review");
  assert.equal(folderGate?.threshold, 4);
  assert.equal(folderGate?.targetThresholds, undefined);
  const overMcp = await reviewAnswer(
    options,
    { op: "status", gate: "design" },
    { offset: 0, limit: 10 },
  );
  assert.equal(overMcp.gates[0].title, "Design review");
  assert.deepEqual(overMcp.gates[0].inputs, [
    "requirements.md",
    "notes,extra.md",
  ]);
  await gate.getByRole("button", { name: "Score" }).click();
  const scoring = gate.getByRole("form", { name: "Score R1" });
  await scoring.getByLabel("Reviewer").fill("bob");
  await scoring.getByLabel("Complete (0–5)").fill("5");
  await scoring.getByLabel("Evidence").fill("Checked both steps");
  await gate.getByRole("button", { name: "Open record R1" }).press("Enter");
  await expect(
    page.getByRole("heading", { level: 2, name: "Start", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: "Versions", exact: true }).click();
  await scoring.getByRole("button", { name: "Save scores" }).click();
  await expect(gate.getByRole("listitem")).toContainText("R1 accepted");
  await expect(gate.getByRole("listitem")).toContainText("bob 5");
  await expect(gate.getByRole("heading")).toHaveText(
    "Design review: 1 of 1 accepted · round 1",
  );
  await gate.getByRole("button", { name: "Score" }).click();
  await scoring.getByLabel("Reviewer").fill("carol");
  await scoring.getByLabel("Complete (0–5)").fill("1");
  // The original changes while scoring. The existing score still covers
  // the stored copy. The draft is kept until the reviewer chooses it too.
  await writeFile(join(folder, "notes,extra.md"), "New instructions.");
  await scoring.getByRole("button", { name: "Save scores" }).click();
  await expect(gate.getByRole("status")).toContainText("notes,extra.md");
  await expect(scoring.getByLabel("Reviewer")).toHaveValue("carol");
  assert.equal((await inFolder()).rounds[0].scores.length, 1);
  const local = await reviewAnswer(
    options,
    { op: "status", gate: "design" },
    { offset: 0, limit: 10 },
  );
  assert.deepEqual(local.gates[0].inputSources, ["unchanged", "changed"]);
  assert.equal(local.gates[0].accepted, 1);
  await scoring
    .getByLabel("I reviewed the imported copy", { exact: false })
    .check();
  await scoring.getByRole("button", { name: "Save scores" }).click();
  await expect(gate.getByRole("listitem")).toContainText("reviewers disagree");
  await gate.getByRole("button", { name: "bob 5" }).click();
  await expect(
    gate.getByRole("group", { name: "Review by bob" }),
  ).toContainText("Complete 5/5 · Checked both steps");
  await gate.getByRole("button", { name: "Reconcile" }).click();
  const agreed = gate.getByRole("form", { name: "Reconcile R1" });
  await agreed.getByLabel("Reconciled by").fill("dana");
  await agreed.getByLabel("Agreed total").fill("4");
  await agreed.getByLabel("Reason").fill("Checked the design together");
  await agreed
    .getByLabel("I reviewed the imported copy", { exact: false })
    .check();
  await agreed.getByRole("button", { name: "Save reconciliation" }).click();
  await writeFile(join(folder, "notes,extra.md"), "Review notes.");
  await expect(gate.getByRole("listitem")).toContainText(
    "R1 accepted after reconciliation",
  );
  await gate.getByRole("button", { name: "Reconciled 4" }).click();
  await expect(
    gate.getByRole("group", { name: "Reconciliation for R1" }),
  ).toContainText("Reconciled by dana · Checked the design together");
  await rm(join(root, ".pymtheg/design/documents/requirements.md"));
  await reopen();
  await expect(gate.getByRole("status")).toContainText("requirements.md");
  await expect(gate).not.toContainText(/freeze a new round/i);
  const missing = await reviewAnswer(
    options,
    { op: "status", gate: "design" },
    { offset: 0, limit: 10 },
  );
  assert.match(missing.gates[0].next, /Restore .*requirements\.md/);
  assert.doesNotMatch(missing.gates[0].next, /freeze|redefine/i);
  await document("# Design\n\nStart counting, then stop.\n");
  await reopen();
  await gate.getByRole("button", { name: "Freeze a new round" }).click();
  await expect(gate.getByRole("heading")).toHaveText(
    "Design review: 0 of 1 accepted · round 2",
  );
  await expect(gate.getByRole("button", { name: "Score" })).toHaveCount(1);
  // A target can change before the first score, with no document change.
  await changePlanVersion({
    ...options,
    action: "plan",
    items: [{ item: "R1", acceptance: "Count from one." }],
  });
  await reopen();
  await expect(gate.getByRole("listitem")).toContainText(
    "record changed since review freeze",
  );
  await expect(gate.getByRole("button", { name: "Score" })).toHaveCount(0);
  await gate.getByRole("button", { name: "Freeze a new round" }).press("Enter");
  await expect(gate.getByRole("heading")).toContainText("round 3");
  await expect(gate.getByRole("button", { name: "Score" })).toHaveCount(1);
  // Removed after a confirmation: gone from Studio, the folder and MCP.
  await gate.getByRole("button", { name: "Remove gate" }).click();
  await gate
    .getByRole("group", { name: "Remove review gate design" })
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await expect(gate).toHaveCount(0);
  assert.equal(await inFolder(), null);
  assert.deepEqual(
    (await reviewAnswer(options, { op: "status" }, { offset: 0, limit: 10 }))
      .gates,
    [],
  );
  // A design document's headings are planned as records from its page, as
  // the CLI's plan add --from-document does: the report shows, and the
  // record is in the design folder.
  const imported = await document(
    "# Design\n\nStart counting.\n\n## R20 Export totals\n\nWrites them out.\n",
  );
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await openHistory(page);
  await expect(page.getByLabel("Stored revision")).toHaveValue(imported);
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await page
    .locator(".architecture-rows .architecture-row")
    .filter({ hasText: "requirements.md" })
    .click();
  // Planned from what the page shows: once it shows the heading.
  const reader = page.getByRole("region", { name: "Retained document" });
  await expect(reader).toContainText("R20 Export totals");
  await ofDocument(page, "Plan records from it");
  await expect(
    page.getByRole("status").filter({ hasText: "Planned from" }),
  ).toContainText("Planned from requirements.md: created 1");
  assert.match(
    await readFile(join(root, ".pymtheg/design/plan/records/R20.json"), "utf8"),
    /Export totals/,
  );
  // The document changes while the view still shows its earlier text (the
  // refreshed read held back): planning from what is shown is refused and
  // nothing is planned; once the new text shows, it plans.
  let release, held;
  const released = new Promise((resolve) => (release = resolve)),
    heldRead = new Promise((resolve) => (held = resolve));
  // Only the read of the new revision is held: the view reads the document
  // again only after its overview has moved to that revision.
  const headNow = async () =>
    (
      await (
        await fetch(new URL("/api/plan-versions", app.url), {
          headers: { authorization: `Bearer ${app.token}` },
        })
      ).json()
    ).revision;
  let changedTo;
  const changed = new Promise((resolve) => (changedTo = resolve));
  const documentRead = /\/api\/architecture\/document\?/;
  await page.route(documentRead, async (route) => {
    const revision = new URL(route.request().url()).searchParams.get(
      "revision",
    );
    if (revision !== (await changed)) return route.continue();
    held();
    await released;
    // Studio may have dropped this read for a newer one meanwhile.
    await route.continue().catch(() => {});
  });
  await document(
    "# Design\n\nStart counting.\n\n## R20 Export totals\n\nWrites them out.\n\n## R21 Import totals\n\nReads them in.\n",
  );
  changedTo(await headNow());
  await heldRead;
  const editCopy = page.getByRole("button", { name: "Edit", exact: true });
  await expect(editCopy).toHaveAttribute("aria-disabled", "true");
  await expect(reader).not.toContainText("R21 Import totals");
  await ofDocument(page, "Plan records from it");
  await expect(
    page.getByRole("alert").filter({ hasText: "changed since revision" }),
  ).toBeVisible();
  assert.equal(
    existsSync(join(root, ".pymtheg/design/plan/records/R21.json")),
    false,
  );
  release();
  await page.unroute(documentRead);
  await expect(reader).toContainText("R21 Import totals");
  await expect(editCopy).not.toHaveAttribute("aria-disabled");
  await ofDocument(page, "Plan records from it");
  await expect(
    page.getByRole("status").filter({ hasText: "Planned from" }),
  ).toContainText("created 1, unchanged 1");
  assert.ok(existsSync(join(root, ".pymtheg/design/plan/records/R21.json")));
  // A reply to an earlier submission is not shown over a later one's: the
  // first plan's reply is held while the page is left, opened again and
  // planned again; released, it changes nothing shown.
  await document(
    "# Design\n\nStart counting.\n\n## R20 Export totals\n\nText.\n\n## R21 Import totals\n\nText.\n\n## R22 Check totals\n\nText.\n\n",
  );
  await expect(reader).toContainText("R22 Check totals");
  let firstHeld, releaseFirst;
  const firstSent = new Promise((resolve) => (firstHeld = resolve)),
    firstReply = new Promise((resolve) => (releaseFirst = resolve));
  let holding = true;
  const planPost = /\/api\/plan-versions$/;
  await page.route(planPost, async (route) => {
    if (route.request().method() !== "POST" || !holding)
      return route.continue();
    holding = false;
    const response = await route.fetch();
    firstHeld();
    await firstReply;
    await route.fulfill({ response }).catch(() => {});
  });
  await ofDocument(page, "Plan records from it");
  await firstSent;
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: "Versions", exact: true }).click();
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await page
    .locator(".architecture-rows .architecture-row")
    .filter({ hasText: "requirements.md" })
    .click();
  await expect(reader).toContainText("R22 Check totals");
  await ofDocument(page, "Plan records from it");
  const report = page.getByRole("status").filter({ hasText: "Planned from" });
  await expect(report).toContainText("unchanged 3");
  const lateReply = page.waitForResponse(
    (r) =>
      planPost.test(new URL(r.url()).pathname) &&
      r.request().method() === "POST",
  );
  releaseFirst();
  await lateReply;
  for (let frame = 0; frame < 2; frame++)
    await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(report).toContainText("unchanged 3");
  await expect(report).not.toContainText("created 1");
  await page.unroute(planPost);
  // Each reload restores what was open when it started: one still restoring
  // a record (its record lookup held) does not close a document opened
  // meanwhile, which the next reload restores.
  await openList(page);
  await page.locator(".plan-row").filter({ hasText: "Total" }).first().click();
  await expect(openRecord).toBeVisible();
  let lookupHeld, releaseLookup;
  const lookupSent = new Promise((resolve) => (lookupHeld = resolve)),
    lookupGo = new Promise((resolve) => (releaseLookup = resolve));
  let holdLookup = true;
  const entities = /\/api\/architecture\/entities\?/;
  await page.route(entities, async (route) => {
    if (!holdLookup) return route.continue();
    holdLookup = false;
    lookupHeld();
    await lookupGo;
    await route.continue().catch(() => {});
  });
  await document(
    "# Design\n\nStart counting.\n\n## R20 Export totals\n\nText.\n\n## R21 Import totals\n\nText.\n\n## R22 Check totals\n\nText.\n\n## R23 Sum totals\n\nText.\n\n",
  );
  await lookupSent;
  await openHistory(page);
  await expect(page.getByLabel("Stored revision")).toHaveValue(await headNow());
  await page.getByRole("button", { name: "List", exact: true }).click();
  // It stays there while it is looked up.
  await expect(openRecord).toBeVisible();
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await page
    .locator(".architecture-rows .architecture-row")
    .filter({ hasText: "requirements.md" })
    .click();
  await expect(reader).toContainText("R23 Sum totals");
  await document(
    "# Design\n\nStart counting.\n\n## R20 Export totals\n\nText.\n\n## R21 Import totals\n\nText.\n\n## R22 Check totals\n\nText.\n\n## R23 Sum totals\n\nText.\n\n## R24 Round totals\n\nText.\n\n",
  );
  await expect(reader).toContainText("R24 Round totals");
  releaseLookup();
  await page.unroute(entities);
  for (let frame = 0; frame < 2; frame++)
    await page.evaluate(() => new Promise(requestAnimationFrame));
  await expect(reader).toContainText("R24 Round totals");
  await expect(openRecord).toHaveCount(0);
  await page.screenshot({
    path: browserEvidence("plan-versions/plan-from-document.png"),
  });
  const shot = browserEvidence("plan-versions/studio-panel.png");
  await mkdir(join(shot, ".."), { recursive: true });
  await page.screenshot({ path: shot, fullPage: true });
  // An earlier version is listed by its own titles, once they are read.
  await document(
    "# Told anew\n\nStart counting.\n\n## R20 Export totals\n\nText.\n\n## R21 Import totals\n\nText.\n\n## R22 Check totals\n\nText.\n\n## R23 Sum totals\n\nText.\n\n## R24 Round totals\n\nText.\n\n",
  );
  const listed = page
    .locator(".architecture-rows .architecture-row")
    .filter({ hasText: "requirements.md" });
  await expect(listed).toContainText("Told anew");
  const hold = async (url) => {
    let sent, release;
    const isSent = new Promise((resolve) => (sent = resolve)),
      go = new Promise((resolve) => (release = resolve));
    await page.route(url, async (route) => {
      sent();
      await go;
      await route.continue();
    });
    return { isSent, release };
  };
  const goTo = (to) =>
    page.evaluate((url) => {
      location.href = url;
    }, to);
  const now = page.url();
  const titles = await hold(
    "**/api/architecture/document-titles?revision=" + imported,
  );
  await goTo(now + "&rev=" + imported);
  await titles.isSent;
  await expect(page.getByText("Told anew")).toHaveCount(0);
  titles.release();
  await expect(listed).toContainText("Design");
  // So it is with what the texts say, on the way back.
  await page.getByLabel("Search architecture").fill("counting");
  await expect(listed).toContainText("# Design");
  const texts = await hold(
    `**/api/architecture/search-page?revision=${await headNow()}&*`,
  );
  await goTo(now + "&q=counting");
  await texts.isSent;
  await expect(page.getByText("Searching the texts…")).toBeVisible();
  await expect(page.getByText("# Design")).toHaveCount(0);
  texts.release();
  await expect(listed).toContainText("# Told anew");
  console.log("Architecture import, document planning and review gates: ok");
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
