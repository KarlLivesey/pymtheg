// SPDX-License-Identifier: MIT
import { addAndGoOn, connectWith, draftInForm } from "./browser-new-record.ts";
import { interceptFirst } from "./browser-intercept.ts";
import assert from "node:assert/strict";
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { architectureHead } from "../dist/architecture/access.js";
import * as edits from "../dist/architecture/edits.js";
import * as imports from "../dist/architecture/imports.js";
import { planQuestion } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-work-ui-"));
let app, browser;
function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}
const first = gate();
try {
  app = await startStudio({ path: root });
  const signal = new AbortController().signal,
    catalogue = (returns: string) => ({
      path: "catalogue.json",
      text: JSON.stringify({
        types: {},
        functions: [
          { id: "api", name: "api", owner: "service", args: {}, returns },
        ],
      }),
    });
  const baseline = await imports.importArchitecture(
    app.service.architecture,
    "Initial",
    [
      catalogue("Nat"),
      {
        path: "requirements.md",
        text: "## R03 Stable result\nReview API result types.",
      },
    ],
    signal,
  );
  let state = await studio.savePlanItem(
    app.service,
    baseline.id,
    {
      ...newPlanItem("API-review"),
      title: "API review",
      owner: "service",
      status: "reviewed",
      acceptance: "Check result",
      evidence: "Reviewed the signature",
      reviewRoom: { floor: 2 },
      evidenceRevision: baseline.id,
      links: [{ kind: "supports", target: "function:api" }],
    },
    "Review",
    signal,
    undefined,
    "Test",
  );
  // Two requirements with no acceptance check: gaps of one kind.
  for (const [id, title] of [
    ["R10", "Keep orders"],
    ["R11", "Keep payments"],
  ] as const)
    state = await studio.savePlanItem(
      app.service,
      state.id,
      { ...newPlanItem(id), title },
      "Plan",
      signal,
      undefined,
      "Test",
    );
  await edits.editArchitectureDocument(
    app.service.architecture,
    state.id,
    "catalogue.json",
    catalogue("Int").text,
    "Changed result",
    signal,
    false,
    undefined,
    "Test",
  );
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1500, height: 1050 },
  });
  let attempts = 0;
  await page.route("**/api/architecture/plan-list?*", async (route) => {
    if (
      new URL(route.request().url()).searchParams.get("view") !== "attention" ||
      ++attempts > 1
    )
      return route.continue();
    await first.wait;
    await route.fulfill({ status: 503, json: { error: "Not now" } });
  });
  await page.goto(app.url + "&view=editor");
  const rows = page.locator(".plan-row"),
    list = page.locator(".plan-list"),
    nothing = page.getByRole("heading", { name: "Nothing needs attention" });
  await expect(rows.first()).toBeVisible();
  await planQuestion(page, "Needs attention").click();
  // By its causes first; each record by itself when one asks for that.
  await page.getByRole("button", { name: "Show the record" }).click();
  // Not known yet, or not to be had, is never shown as nothing.
  await expect(list).toHaveAttribute("aria-busy", "true");
  await expect(nothing).toHaveCount(0);
  first.release();
  await expect(list.getByRole("alert")).toContainText("Not now");
  await expect(nothing).toHaveCount(0);
  await list.getByRole("button", { name: "Try again" }).click();
  // One line for a record, with the worst that is wrong; all of it, in full,
  // on the record.
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("API review");
  await expect(rows).toContainText("was tried before “api” changed");
  await rows.click();
  const wrong = page.getByRole("region", { name: "What needs attention" });
  await expect(wrong).toContainText("Linked target “api” changed");
  const record = page.locator(".architecture-detail");
  // What somebody added of their own is told in words, and nothing raw.
  await record.getByText("More about this record", { exact: true }).click();
  await expect(record).toContainText(/review room, floor\s*2/);
  await expect(record).not.toContainText('"id"');
  // Records that do not say when they are done are counted, and shown when
  // asked for, not mixed with what is wrong.
  await expect(list).toContainText("2 records do not say when they are done.");
  await list.getByRole("button", { name: "Show them" }).click();
  await expect(rows).toHaveCount(2);
  await expect(
    list.getByRole("heading", { name: "Does not say when it is done 2" }),
  ).toBeVisible();
  await expect(rows.first()).toContainText("Keep orders");
  await expect(rows.last()).toContainText("Keep payments");
  await rows.first().click();
  await expect(
    record.getByRole("button", { name: "Say when it is done" }),
  ).toBeVisible();
  // The filter is part of the address.
  await expect(page).toHaveURL(/show=attention&.*without=check/);
  await page.screenshot({
    path: browserEvidence("product-audit/planning-needs-attention.png"),
    fullPage: true,
  });
  await (await addAndGoOn(page, "Track requirement")).press("Escape");
  // What kind of record it is is chosen on its page.
  await page.getByLabel("Kind", { exact: true }).selectOption("decision");
  await expect(page.getByText(/^Changed the kind of /)).toBeVisible();
  const told = (words: RegExp) => expect(page.getByText(words)).toBeVisible();
  // What a connection leads to is read by itself: its name can come later.
  const names = gate();
  // The record itself is looked for by its own ID there: that goes on.
  await page.route(
    (url) =>
      url.pathname === "/api/architecture/entities" &&
      url.searchParams.getAll("id").includes("plan:R10"),
    async (route) => {
      await names.wait;
      await route.fallback();
    },
  );
  const adding = await connectWith(page, "No such record", "satisfies");
  await expect(adding).toContainText("counts as done");
  await expect(adding.getByText("0 matches")).toBeVisible();
  await adding.getByRole("textbox").fill("R10");
  await adding.getByRole("button", { name: /^R10 Keep orders/ }).click();
  await told(/^Now .* satisfies “Keep orders”/);
  // Taken off before that, it is told by its ID, and can be put back.
  const takeOff = page.getByRole("button", { name: "Take off: satisfies R10" });
  await takeOff.press("Enter");
  await told(/^Took off what .* satisfies: R10$/);
  await page.getByRole("button", { name: /^Undo/ }).click();
  names.release();
  await expect(
    page.getByRole("listitem").filter({ has: takeOff }),
  ).toContainText("Keep orders");
  // It is taken off where it stands, and another put there. No answer comes to
  // that, nor to what became of it: that is said, until one looks again.
  const lose = (url: string, isDone: boolean) =>
    interceptFirst(page, url, async (route) => {
      if (isDone) await route.fetch();
      await route.abort();
    });
  // While Studio is away, what became of a save cannot be asked either.
  let isAway = true;
  await page.route("**/api/architecture/plan", (route) =>
    isAway && route.request().postDataJSON().once.asks
      ? route.abort()
      : route.fallback(),
  );
  await lose("**/api/architecture/plan", true);
  await takeOff.press("Enter");
  await expect(
    page.getByText("It is not known whether that was kept"),
  ).toBeVisible();
  // While Studio is away the focus stays there.
  const lookAgain = page.getByRole("button", { name: "Look again" });
  const stillAway = page.waitForRequest("**/api/architecture/plan");
  await lookAgain.press("Enter");
  await stillAway;
  await expect(lookAgain).toBeFocused();
  isAway = false;
  // A press before the page has heard that this one came to nothing does
  // nothing: one presses again.
  await expect
    .poll(async () => {
      await lookAgain.evaluateAll<void, HTMLElement>((all) => all[0]?.click());
      return page
        .getByText(/^Took off what .* satisfies: Keep orders/)
        .isVisible();
    })
    .toBe(true);
  await expect(page.getByText(/not kept/i)).toHaveCount(0);
  // The keyboard goes on from the record, which has no other connection.
  await expect(takeOff).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Track requirement" }),
  ).toBeFocused();
  // What did not arrive is told as not kept.
  await lose("**/api/architecture/plan", false);
  const supporting = await connectWith(page, "R10", "supports"),
    keepOrders = supporting.getByRole("button", { name: /^R10 Keep orders/ });
  await keepOrders.click();
  await expect(supporting.getByRole("alert")).toContainText(
    "Not kept: Studio did not answer.",
  );
  await keepOrders.click();
  await told(/^Now .* supports “Keep orders”/);
  // Somebody else changes the record before one has looked: their change stays.
  const id = new URLSearchParams(new URL(page.url()).hash.slice(1))
      .get("record")!
      .replace("plan:", ""),
    stored = async () => {
      const revision = (await architectureHead(app!.service.architecture))!,
        { data, entity } = await queries.architectureRecord(
          app!.service.architecture,
          revision,
          `plan:${id}`,
        );
      return {
        revision,
        item: data as ReturnType<typeof newPlanItem>,
        target: { document: entity.document, originalId: id },
      };
    },
    before = await stored();
  await lose("**/api/architecture/plan", true);
  isAway = true;
  await (await connectWith(page, "R10", "calls"))
    .getByRole("button", { name: /^R10 Keep orders/ })
    .click();
  await expect(lookAgain).toBeVisible();
  const mine = await stored();
  await studio.savePlanItem(
    app.service,
    mine.revision,
    { ...mine.item, owner: "somebody" },
    "Another owner",
    signal,
    mine.target,
    "another",
  );
  // The page has read theirs before it hears of its own.
  await expect(page.locator('[data-field="owner"]')).toContainText("somebody");
  isAway = false;
  await lookAgain.press("Enter");
  await told(/^Now .* calls “Keep orders”/);
  await page.getByRole("button", { name: /^Undo/ }).click();
  await told(/^Not taken back: The record was changed elsewhere since/);
  await expect(page.locator(".architecture-detail")).toContainText("somebody");
  // What one says next goes by what stands there, not by one's own save.
  const write = async (press: string, label: string, words: string) => {
    await page.getByRole("button", { name: press, exact: true }).click();
    await page.getByLabel(label, { exact: true }).fill(words);
    await page.keyboard.press("Enter");
  };
  await write("Change owner", "owner", "someone new");
  await told(/^Changed the owner of /);
  // Of two quick changes each is one's own: with the second taken back, or
  // refused, the first stands there.
  const owner = page.locator('[data-field="owner"]'),
    dismissAll = () =>
      page.evaluate(async () => {
        for (;;) {
          const buttons = document.querySelectorAll<HTMLElement>(
            ".undo-line button[aria-label=Dismiss]",
          );
          if (!buttons.length) return;
          buttons[0]!.click();
          await new Promise(requestAnimationFrame);
        }
      });
  for (const [one, two, isRefused] of [
    ["First", "Second", false],
    ["Third", "Fourth", true],
  ] as const) {
    await dismissAll();
    const answers = [gate(), gate()] as const,
      nextIsSent = gate();
    await interceptFirst(page, "**/api/architecture/plan", async (route) => {
      nextIsSent.release();
      await answers[1].wait;
      await (isRefused
        ? route.fulfill({ status: 400, json: { error: "Not now." } })
        : route.continue());
    });
    await interceptFirst(page, "**/api/architecture/plan", async (route) => {
      await answers[0].wait;
      await route.continue();
    });
    await write("Change owner", "owner", one);
    await write("Change owner", "owner", two);
    answers[0].release();
    // It is sent once the page has the answer to the first.
    await nextIsSent.wait;
    await expect(owner).toContainText(two);
    // While the second is on its way the first is not offered to be undone:
    // looked at once, as its line would run out by itself.
    const undo = page.getByRole("button", { name: /^Undo/ });
    assert.equal(await undo.count(), 0);
    answers[1].release();
    if (isRefused) {
      await told(new RegExp(`^Changed the owner of .* to ${one}$`));
      await owner.getByRole("button", { name: "Throw it away" }).click();
    } else {
      await told(new RegExp(`^Changed the owner of .* to ${two}$`));
      await undo.click();
    }
    await expect(owner).toContainText(one);
  }
  // Accepted is what stood there: with other words by the time the save before
  // it is answered, it is not.
  const pressed = gate(),
    say = async (detail: string) => {
      const { revision, item, target } = await stored();
      await studio.savePlanItem(
        app!.service,
        revision,
        { ...item, detail },
        "Other words",
        signal,
        target,
        "another",
      );
    };
  await interceptFirst(page, "**/api/architecture/plan", async (route) => {
    const response = await route.fetch();
    await pressed.wait;
    await say("Nobody has seen this");
    await route.fulfill({ response });
  });
  await write("Change owner", "owner", "Fifth");
  await page.getByRole("button", { name: "Change status" }).click();
  await page
    .getByRole("menuitemradio", { name: "decided", exact: true })
    .click();
  pressed.release();
  await expect(
    page.getByText("The record was changed elsewhere since."),
  ).toBeVisible();
  assert.equal((await stored()).item.status, "proposed");
  await say("");
  await expect(
    page.getByRole("button", { name: "Say what it is" }),
  ).toBeVisible();
  // Nor with words of one's own that were not kept.
  const accepted = gate();
  await interceptFirst(page, "**/api/architecture/plan", async (route) => {
    await accepted.wait;
    await route.fulfill({ status: 400, json: { error: "Not now." } });
  });
  await write("Change title", "title", "Words that are refused");
  await page.getByRole("button", { name: "Change status" }).click();
  await page
    .getByRole("menuitemradio", { name: "decided", exact: true })
    .click();
  accepted.release();
  await expect(
    page.getByText(
      "The change before it was not kept, so this was not either.",
    ),
  ).toBeVisible();
  assert.equal((await stored()).item.status, "proposed");
  // What was refused goes on where it was, from "change it" as well.
  await page
    .getByRole("group", { name: "What to do next" })
    .getByRole("button", { name: "change it" })
    .click();
  const wordsAgain = page.getByLabel("title", { exact: true });
  await expect(wordsAgain).toHaveValue("Words that are refused");
  await wordsAgain.press("Escape");
  // Nor does the server go back over it.
  const theirs = await stored();
  await assert.rejects(
    studio.savePlanItem(
      app.service,
      theirs.revision,
      before.item,
      "Undo",
      signal,
      { ...theirs.target, backTo: before.revision },
      "another",
    ),
    /changed elsewhere since/,
  );
  assert.deepEqual(await stored(), theirs);
  // What is not known to be kept is not saved: the browser asks before the page
  // goes, and what was written meanwhile waits for it.
  await lose("**/api/architecture/plan", true);
  isAway = true;
  await write("Change title", "title", "Track requirement twice");
  await expect(lookAgain).toBeVisible();
  await write("Say when it is done", "when it is done", "It is seen twice");
  const asks = page.waitForEvent("dialog");
  void page.evaluate(() => location.reload()).catch(() => {});
  const dialog = await asks;
  assert.equal(dialog.type(), "beforeunload");
  await dialog.dismiss();
  isAway = false;
  await lookAgain.press("Enter");
  await expect
    .poll(async () => {
      const { title, acceptance } = (await stored()).item;
      return [title, acceptance];
    })
    .toEqual(["Track requirement twice", "It is seen twice"]);
  // What was kept, though the page went before it was told so, is no draft: it
  // stands there, and the browser does not ask for it again.
  await expect(lookAgain).toHaveCount(0);
  let isKept = () => {};
  const kept = new Promise<void>((done) => (isKept = done));
  await interceptFirst(page, "**/api/architecture/plan", async (route) => {
    await route.fetch();
    isKept();
  });
  await write("Change title", "title", "Track requirement, kept");
  await kept;
  const questions: string[] = [];
  page.on("dialog", (dialog) => {
    questions.push(dialog.type());
    void dialog.accept();
  });
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Track requirement, kept", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("title", { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Change title", exact: true }),
  ).toBeVisible();
  assert.deepEqual(questions, ["beforeunload"]);
  await write("Change title", "title", "Track requirement");
  await told(/^Changed the title of /);
  // What is written and not kept goes along with a record that gets another ID,
  // and back with it.
  const detail = page.locator(".architecture-detail"),
    unkept = detail.getByText("“It counts all of them” was not kept.");
  await interceptFirst(page, "**/api/architecture/plan", (route) =>
    route.fulfill({ status: 400, json: { error: "Not now." } }),
  );
  await write("Say what it is", "what it is", "It counts all of them");
  await expect(unkept).toBeVisible();
  const asR1 = await stored();
  await detail.getByText("More about this record", { exact: true }).click();
  // An ID that is another's: whose it is, is said.
  await write("Change its ID", "its ID", "R10");
  await expect(detail).toContainText("R10 is the ID of “Keep orders” already");
  await detail
    .locator('[data-field="id"]')
    .getByRole("button", { name: "Throw it away" })
    .click();
  // That was all of it. The page has read that there is no R1 any more by the
  // time it hears that this was its own doing.
  await interceptFirst(page, "**/api/architecture/plan", async (route) => {
    const noR1 = page.waitForResponse(
      async (response) =>
        /entities\?.*id=plan%3AR1$/.test(response.url()) &&
        !(await response.json()).entities.length,
    );
    const response = await route.fetch();
    await noR1;
    await route.fulfill({ response });
  });
  await write("Change its ID", "its ID", "TRACK");
  await expect(page).toHaveURL(/record=plan:TRACK/);
  await expect(unkept).toBeVisible();
  // The way back of one record is not that of another.
  const head = (await architectureHead(app.service.architecture))!,
    payments = await queries.architectureRecord(
      app.service.architecture,
      head,
      "plan:R11",
    );
  await assert.rejects(
    studio.savePlanItem(
      app.service,
      head,
      asR1.item,
      "Undo",
      signal,
      {
        document: payments.entity.document,
        originalId: "R11",
        backTo: asR1.revision,
      },
      "another",
    ),
    /changed elsewhere since/,
  );
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(page).toHaveURL(new RegExp(`record=plan:${id}(&|$)`));
  await expect(unkept).toBeVisible();
  await detail.getByRole("button", { name: "Throw it away" }).click();
  await expect(unkept).toHaveCount(0);
  // Twice the same is no second connection.
  const twice = await connectWith(page, "R10", "supports");
  await twice.getByRole("button", { name: /^R10 Keep orders/ }).click();
  await expect(twice.getByRole("alert")).toContainText("already");
  await twice.getByRole("button", { name: "Add nothing" }).click();
  await page.getByRole("button", { name: "Change status" }).click();
  await page
    .getByRole("menuitemradio", { name: "decided", exact: true })
    .click();
  await told(/^Changed the status of /);
  // Who accepted it stands beside that it is decided.
  await expect(detail.locator(".inspector-state")).toContainText(
    /decided[^]*accepted in Studio, today/,
  );
  // One that came back as a draft says what it settles before it is saved. Save is
  // pressed before the server has said which record is meant: it waits for the
  // connection, and saves the record with it.
  const form = await draftInForm(page, app.service, "", {
      title: "Keep them for a year",
      kind: "decision",
    }),
    other = form.getByLabel("Planning record or document"),
    addLink = form.getByRole("button", { name: "Add link", exact: true }),
    impact = form.getByRole("region", { name: "Decision impact" });
  await form
    .getByLabel("Relationship", { exact: true })
    .selectOption("satisfies");
  await other.fill("No such record");
  await addLink.click();
  await expect(form.getByRole("alert")).toContainText("No record called");
  await other.fill("R10");
  await form
    .getByRole("button", { name: "R10 Keep orders (requirement)" })
    .click();
  await addLink.click();
  await expect(impact.getByRole("listitem")).toContainText("Keep orders R10");
  await expect(impact).toContainText("without marking it built");
  await form.getByRole("button", { name: "Remove link 1" }).click();
  await expect(impact).toHaveCount(0);
  let sayWhich = () => {};
  const saidWhich = new Promise<void>((done) => (sayWhich = done));
  await interceptFirst(page, "**/api/architecture/resolve?*", async (route) => {
    await saidWhich;
    await route.continue();
  });
  await form.getByLabel("Relationship", { exact: true }).selectOption("calls");
  await other.fill("Keep orders");
  await addLink.click();
  await form.getByRole("button", { name: /^Save / }).click();
  await expect(
    form.getByRole("button", { name: "Saving record…", exact: true }),
  ).toBeDisabled();
  sayWhich();
  await expect(form).toHaveCount(0);
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page
    .locator(".plan-row")
    .filter({ hasText: "Keep them for a year" })
    .click();
  await expect(
    page.getByRole("button", { name: "Take off: calls R10" }),
  ).toBeVisible();
  // Follow the direct link back to the decision behind the requirement.
  await planQuestion(page, "All records").click();
  await page.locator(".plan-row").filter({ hasText: "Keep orders" }).click();
  const evidence = page
      .getByRole("region", { name: "Direct planning links" })
      .getByRole("listitem")
      .filter({ hasText: "Track requirement" }),
    source = evidence.getByRole("button");
  await expect(evidence).toContainText("supports this requirement");
  await expect(evidence).toContainText("decided");
  await page.getByRole("button", { name: "Change title" }).click();
  await page.getByLabel("title", { exact: true }).fill("Keep all orders");
  await page.keyboard.press("Enter");
  await told(/^Changed the title of R10/);
  await source.press("Enter");
  await expect(page.locator(".architecture-detail h2").first()).toHaveText(
    "Track requirement",
  );
  // What is different there is said by the names of its page, and no more.
  await page
    .getByRole("region", { name: "Connected with" })
    .getByRole("button", { name: "Look at the change" })
    .first()
    .click();
  await expect(
    page.getByRole("group", { name: "What is different" }),
  ).toHaveText("Its title was “Keep orders” and is “Keep all orders” now.");
  // Two revisions of another catalogue keep their stable IDs (symbol):
  // the opened revision compares with the other, a page at a time.
  const report = (path: string, returns: string, extra: object[] = []) => ({
    path,
    text: JSON.stringify({
      types: {},
      functions: [
        {
          id: "report",
          name: "report",
          symbol: "R1",
          owner: "service",
          args: {},
          returns,
        },
        ...extra,
      ],
    }),
  });
  for (const document of [
    report("reports-v1.json", "Nat"),
    report("reports-v2.json", "Text", [
      {
        id: "summary",
        name: "summary",
        symbol: "R2",
        owner: "service",
        args: {},
        returns: "Nat",
      },
    ]),
  ]) {
    const revision = await architectureHead(app.service.architecture);
    assert.ok(revision);
    await edits.editArchitectureDocument(
      app.service.architecture,
      revision,
      document.path,
      document.text,
      "Add " + document.path,
      signal,
      true,
      undefined,
      "Test",
    );
  }
  await page.reload();
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await page
    .locator(".architecture-rows .architecture-row")
    .filter({ hasText: "reports-v1.json" })
    .click();
  const compare = page.getByRole("region", {
    name: "Compare catalogue revisions",
  });
  await compare.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(compare.getByLabel("Comparison totals")).toHaveText(
    "From reports-v1.json to reports-v2.json: 1 added, 0 removed, 1 changed, 0 unchanged.",
  );
  await expect(
    compare.getByRole("list", { name: "Catalogue changes" }),
  ).toContainText("function:R1 function changed: report · fields /returns");
  console.log(
    "Planning GUI: changed-contract evidence is flagged, unknown links are rejected, and requirement-heading names resolve without copying IDs.",
  );
} finally {
  first.release();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
