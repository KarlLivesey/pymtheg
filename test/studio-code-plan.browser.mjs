// SPDX-License-Identifier: MIT
// The plan from the code: planning an item where it will live, what was built
// for it, where code and plan have come apart, and the plan's map.
import assert from "node:assert/strict";
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeGraph } from "../dist/graph/commands.js";
import { startStudio } from "../dist/studio/server.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { createCodeLink } from "../dist/architecture/code-links.js";
import {
  interceptFirst,
  switchedRoute,
  tryAgain,
} from "./browser-intercept.ts";
import { openMap, openVersion } from "./studio-places.ts";
const root = await mkdtemp(join(tmpdir(), "pym-code-plan-ui-")),
  expect = baseExpect.configure({ timeout: 0 });
let app, browser;
try {
  await cp(
    new URL("fixtures/acceptance/sample/service", import.meta.url),
    join(root, "service"),
    { recursive: true },
  );
  // Beside the folder, so that the project itself is where one begins.
  await writeFile(join(root, "sample.ts"), "export const sample = 1;\n");
  // One goes through `tools`: there is nothing else in it.
  await mkdir(join(root, "tools/only"), { recursive: true });
  for (const name of ["a", "b"])
    await writeFile(
      join(root, `tools/only/${name}.ts`),
      `export const ${name} = 1;\n`,
    );
  await executeGraph({ command: "index", root });
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  for (let i = 0; i < 3 && (await page.getByRole("dialog").count()); i++)
    await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Code", exact: true }).click();
  // The view with its rows of tools.
  const graph = page.locator(".stage");
  // What is in a folder is a list; inside a planned record it is drawn.
  const node = (id) =>
    graph.locator(`[data-row="${id}"], .code-graph-node[data-node="${id}"]`);
  const intoParts = (name) =>
    graph
      .getByRole("listitem")
      .filter({ hasText: name })
      .getByRole("button", { name: /^(\d+ p|P)arts?$/ })
      .press("Enter");
  const plannedNode = (name) =>
    graph
      .locator('[data-row^="plan:"], .code-graph-node.type-planned')
      .filter({ hasText: name })
      .or(withoutCode(name));
  // At the project a record without code is named beside what is in it.
  const withoutCode = (name) =>
    graph
      .locator(".folder-no-code")
      .getByRole("link", { name: new RegExp(`^${name},`) });
  const aside = page.locator(".folder-page > aside");
  const beside = async (record) => {
    await page.goto(
      `${app.url}&view=code&selected=${encodeURIComponent(record)}`,
    );
    await expect(aside).toBeVisible();
  };
  const open = async (id) => {
    await node(id).focus();
    await page.keyboard.press("Enter");
  };
  const panel = page.locator(".code-graph-panel");
  const total = graph
    .locator(".cm-line")
    .filter({ hasText: "func ComputeTotal" });
  // Plan from the graph: a planned item appears as its own node.
  await page.getByText("Plan something here").click();
  const form = page.locator(".code-graph-plan-form form").first();
  await form.getByRole("combobox", { name: "Kind" }).selectOption("component");
  await form.getByLabel("Name").fill("Refunds");
  await form.getByLabel("Name").press("Enter");
  await expect(plannedNode("Refunds")).toBeVisible();
  await expect(panel).toContainText("component, to build");
  // What it is for is said on the record, which opened beside the code.
  await panel.getByText("Edit note, criteria or connection").click();
  await panel.getByLabel("Note: what it is for").fill("Refund once, in full.");
  await panel.getByLabel("Done when").fill("The balance is restored.");
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel).toContainText("Refund once, in full.");
  await expect(panel).toContainText("Done when: The balance is restored.");
  await page.screenshot({
    path: browserEvidence("product-audit/code-graph-planned.png"),
    fullPage: true,
  });
  // Planned where you are: an item planned in a folder lives there.
  const crumbs = page.getByRole("navigation", { name: "Graph level" });
  const planHere = async (name) => {
    await page.getByText("Plan something here").click();
    const here = page.locator(".code-graph-plan-form form").first();
    await here.getByLabel("Name").fill(name);
    await here.getByRole("button", { name: "Add to the plan" }).click();
    await expect(plannedNode(name)).toBeVisible();
  };
  // After the one row that Tab comes to it goes on to those without code.
  await node("service").focus();
  await page.keyboard.press("Tab");
  await expect(withoutCode("Refunds")).toBeFocused();
  // Into a folder and back: its row, chosen still, has the focus.
  await node("service").press("Space");
  await expect(aside).toBeVisible();
  await node("service").press("Enter");
  await expect(node("service")).toHaveCount(0);
  await page.goBack();
  await expect(node("service")).toBeFocused();
  await page.keyboard.press("Escape");
  // What is planned goes into the folder that is shown, also while the other
  // request for it is not answered yet.
  let letFolders;
  const foldersHeld = new Promise((resolve) => (letFolders = resolve));
  await page.route("**/api/code-graph/folder?*", async (route) => {
    await foldersHeld;
    await route.continue().catch(() => {});
  });
  await open("tools");
  await expect(graph.getByRole("heading", { name: "only/" })).toBeVisible();
  await expect(
    page.locator(".code-graph-plan-form form").first(),
  ).toContainText("It goes into tools/only,");
  letFolders();
  await page.unroute("**/api/code-graph/folder?*");
  await crumbs.getByRole("button", { name: "Project" }).click();
  await open("service");
  await planHere("Refund handler");
  // Inside a planned item, what is planned becomes one of its parts.
  await intoParts("Refund handler");
  await expect(crumbs).toContainText("inside planned Refund handler");
  await planHere("Check the refund");
  // At the project both are among those without code.
  await crumbs.getByRole("button", { name: "Project" }).click();
  await expect(withoutCode("Refund handler")).toBeVisible();
  await expect(withoutCode("Check the refund")).toBeVisible();
  // An untouched edit field follows the note saved outside Studio.
  await beside("plan:R1");
  const refundNote = panel.getByLabel("Note: what it is for");
  await expect(refundNote).toHaveValue("Refund once, in full.");
  await panel.getByText("Edit note, criteria or connection").click();
  const criteria = panel.getByLabel("Done when");
  await criteria.fill("Only one refund is issued.");
  await refundNote.focus();
  // A component built through its parts (no code of its own) stays drawn,
  // and opening it lists them.
  const writer = {
    origin: { machine: "m", actor: "a", author: "Graph Tester" },
    now: () => new Date().toISOString(),
  };
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: [
      { item: "R1", note: "Refund the full amount once." },
      { item: "PRICING", title: "Pricing", kind: "component" },
      {
        item: "TOTAL",
        title: "Compute the total",
        kind: "function",
        parent: "PRICING",
        functionDesign: { inputs: "Line amounts", outputs: "Their sum" },
        location: {
          path: "service/pricing/total.go",
          symbol: "ComputeTotal",
          signature: "func ComputeTotal(items []int) int",
        },
      },
    ],
  });
  await expect(refundNote).toHaveValue("Refund the full amount once.");
  await expect(refundNote).toBeFocused();
  await expect(criteria).toHaveValue("Only one refund is issued.");
  // R3 is a part inside the handler, outside this level's preview.
  await panel
    .getByRole("button", { name: "Search all planning records" })
    .click();
  await panel.getByLabel("Search planning records").fill("R3");
  await panel.getByRole("button", { name: /R3 Check the refund/ }).click();
  await panel.getByLabel("How it connects").selectOption("calls");
  await panel.getByRole("button", { name: "Save", exact: true }).click();
  await expect(panel).toContainText("Done when: Only one refund is issued.");
  await expect(panel).toContainText("calls R3");
  await createCodeLink({
    root,
    writer,
    record: "TOTAL",
    selector: "ComputeTotal",
  });
  // Written outside Studio: the open graph follows without a reload.
  await expect(
    graph.getByRole("link", { name: /^Compute the total, done/ }),
  ).toBeVisible();
  // From a record beside the rows one goes on to what is planned in it.
  await beside("plan:PRICING");
  await aside.getByRole("button", { name: "What is planned in it" }).click();
  await expect(crumbs).toContainText("inside planned Pricing");
  // The map has a course for Pricing with its part in it. A record opens
  // beside it, with a line to each that goes with it.
  await openMap(page);
  const design = page.locator(".stage");
  const map = design.getByRole("group", { name: "The plan by its groups" });
  const slate = (name) =>
    map.getByRole("link", { name: new RegExp(`^${name},`) });
  const lines = map.locator(".map-lines path");
  const record = design.getByRole("article");
  const incoming = design.getByRole("region", { name: "What needs it" });
  const outgoing = design.getByRole("region", { name: "What it needs" });
  await expect(lines).toHaveCount(0);
  await expect(
    page.getByRole("list", { name: "How they stand" }),
  ).toContainText("to build");
  await slate("Check the refund").click();
  await expect(slate("Check the refund")).toBeFocused();
  await expect(incoming).toContainText("Called by");
  await expect(lines).toHaveCount(1);
  await expect(slate("Refunds")).toHaveAccessibleName(/, needs it$/);
  await expect(slate("Refund handler")).toHaveAccessibleName(/part of/);
  // The keys go over the map, and lead out of the record again.
  await page.keyboard.press("Escape");
  await expect(record).toHaveCount(0);
  await expect(slate("Check the refund")).toBeFocused();
  await expect(
    map.getByRole("group", { name: /^Pricing, . of 2 done, no group$/ }),
  ).toContainText("Compute the total");
  // What cannot be read is not "nothing goes with it".
  await interceptFirst(page, "**/api/architecture/plan-map?*", (route) =>
    route.fulfill({ status: 500, json: { error: "Out of order" } }),
  );
  await slate("Pricing").click();
  await expect(page.getByRole("alert")).toContainText("Out of order");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(design).toContainText("Nothing is connected with Pricing");
  const addFunction = page.getByRole("button", {
    name: "Add function",
    disabled: false,
  });
  await expect(addFunction).toBeInViewport({ ratio: 1 });
  await slate("Compute the total").click();
  await expect(
    record.getByText("service/pricing/total.go", { exact: true }),
  ).toBeVisible();
  await expect(record.getByText("ComputeTotal", { exact: true })).toBeVisible();
  await expect(record).toContainText("func ComputeTotal(items []int) int");
  await expect(record).toContainText("Line amounts");
  await expect(record).toContainText("Their sum");
  await page.goBack();
  const designSearch = design.getByLabel("Find a record on the map");
  await designSearch.fill("Check the refund");
  await designSearch.press("ArrowDown");
  await expect(
    design.getByRole("button", { name: /R3 Check the refund/ }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await incoming.getByRole("button", { name: /Refunds/ }).click();
  await expect(design).toContainText("Refund the full amount once.");
  await expect(record).toContainText("Only one refund is issued.");
  await expect(outgoing).toContainText("Check the refund");
  await record.getByRole("button", { name: "Open its page" }).click();
  await expect(page.locator(".architecture-detail h2")).toHaveText("Refunds");
  await page.getByRole("button", { name: "Back to the map" }).click();
  await expect(record.getByRole("heading", { name: "Refunds" })).toBeFocused();
  await page.goBack();
  await expect(
    design.getByRole("heading", { name: "Check the refund" }),
  ).toBeVisible();
  // A rename made elsewhere reaches the map, and leaves the record open.
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: [{ item: "PRICING", title: "Pricing rules" }],
  });
  await expect(
    map.getByRole("group", { name: /^Pricing rules,/ }),
  ).toBeVisible();
  await expect(
    design.getByRole("heading", { name: "Check the refund" }),
  ).toBeVisible();
  await page.screenshot({
    path: browserEvidence("product-audit/plan-map.png"),
    fullPage: true,
  });
  await page.getByRole("link", { name: "Code", exact: true }).click();
  // Once its version finishes, built code keeps its planned item and note
  // beside it under the next version.
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: [{ item: "TOTAL", note: "Sum the lines, then the tax." }],
  });
  for (const item of ["R1", "R2", "R3"])
    await changePlanVersion({ root, writer, action: "drop", item });
  await changePlanVersion({
    root,
    writer,
    action: "finish",
    next: { id: "v2", title: "Second cut" },
  });
  await page.reload();
  for (let i = 0; i < 3 && (await page.getByRole("dialog").count()); i++)
    await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Code", exact: true }).click();
  for (const id of ["service", "pricing", "total.go"]) await open(id);
  await expect(total).toBeVisible();
  // Of many records a declaration has, the first is told at its line and how
  // many there are.
  await page.route("**/api/code-graph/file-names?*", async (route) => {
    const file = await (await route.fetch()).json();
    const { records } = file.names.find(({ name }) => name === "ComputeTotal");
    records.total = 13;
    await route.fulfill({ json: file });
  });
  await page.reload();
  await expect(total).toContainText("Compute the total and 12 more");
  await page.unroute("**/api/code-graph/file-names?*");
  await page.reload();
  await expect(total).toContainText("Compute the total");
  await expect(total).not.toContainText("more");
  await total.click({ position: { x: 40, y: 8 } });
  await expect(aside.getByRole("region", { name: "Built for" })).toContainText(
    "Compute the total",
  );
  await expect(aside).toContainText("Sum the lines, then the tax.");
  const planned = panel.getByRole("region", { name: "Built for" });
  // The next version is still empty, so the plan shown is the latest one
  // with items; choosing the open one says where the item was built.
  const legend = graph.locator(".code-graph-legend");
  const show = graph.getByRole("button", { name: /^Show ?▾?$/ });
  await graph.getByRole("button", { name: "More of this file" }).click();
  await page.getByRole("menuitem", { name: "Draw it" }).click();
  await show.click();
  await expect(legend).toContainText("Plan v1");
  await expect(
    planned.getByText("Edit note, criteria or connection"),
  ).toHaveCount(0);
  await planned.getByRole("button", { name: "Switch to open version" }).click();
  await expect(
    page.getByRole("region", { name: "Code graph", exact: true }),
  ).toBeFocused();
  await show.click();
  await expect(legend.getByLabel("As of")).toHaveValue("v2");
  await page.keyboard.press("Escape");
  await expect(show).toBeFocused();
  await expect(planned).toContainText("function, done in");
  await page.screenshot({
    path: browserEvidence("product-audit/code-graph-finished.png"),
    fullPage: true,
  });
  // The records of a folder that could not be read are not none.
  await crumbs.getByRole("button", { name: "Project" }).click();
  await interceptFirst(page, "**/api/code-graph/folder-records?*", (route) =>
    route.fulfill({ status: 503, json: { error: "Lookup failed" } }),
  );
  await node("service").focus();
  await page.keyboard.press(" ");
  await expect(aside).toContainText("Lookup failed");
  await aside.getByRole("button", { name: "Read its records again" }).click();
  await expect(aside.getByRole("region", { name: "Built for" })).toContainText(
    "Compute the total",
  );
  for (const id of ["service", "pricing", "total.go"]) await open(id);
  await expect(total).toContainText("Compute the total");
  await total.click({ position: { x: 40, y: 8 } });
  // The planned item opens as its record in the architecture view.
  await aside
    .getByRole("region", { name: "Built for" })
    .getByRole("link", { name: "Compute the total" })
    .click();
  await expect(
    page.getByRole("heading", { level: 2, name: "Compute the total" }),
  ).toBeVisible();
  // The built function shows its state from code, and beside the choices which
  // it was set to itself.
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page
    .locator(".plan-row")
    .filter({ hasText: "Compute the total" })
    .first()
    .click();
  await page.getByRole("button", { name: "Change status" }).click();
  await expect(
    page.getByText(
      /^Set to “to build”\. Shown as “drifted”: done, but it and its code differ/,
    ),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const headNow = async () =>
    (
      await (
        await fetch(new URL("/api/plan-versions", app.url), {
          headers: { authorization: `Bearer ${app.token}` },
        })
      ).json()
    ).revision;
  const builtAt = await headNow();
  // Drift in the planning view: a hint per item, and the offered change
  // applied only after a confirmation that lists it.
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: [{ item: "TAX", title: "Tax", kind: "function" }],
  });
  await createCodeLink({ root, writer, record: "TAX", selector: "taxFor" });
  await page.getByRole("link", { name: "Code", exact: true }).click();
  // Code comes back as it was left; pressed again it shows the project.
  await page.getByRole("link", { name: "Code", exact: true }).click();
  // One line says that something differs; what, stands beside the rows then.
  const says = page.getByRole("region", { name: "In the plan" });
  await expect(says).toContainText("One of them differs from its code.");
  // Where they are too many to be named, how many there are leads to them.
  const folders = "**/api/code-graph/folder-page?*";
  await page.route(folders, async (route) => {
    const response = await route.fetch(),
      json = await response.json();
    for (const { records } of json.entries) delete records.slates;
    await route.fulfill({ response, json });
  });
  await page.reload();
  await says.getByRole("button", { name: "All of them" }).press("Enter");
  await expect(aside).toBeFocused();
  await expect(aside.getByRole("region", { name: "Built for" })).toContainText(
    "Compute the total",
  );
  await page.keyboard.press("Escape");
  await expect(says.getByRole("button", { name: "All of them" })).toBeFocused();
  // Until those that differ are read, none stands there as one.
  const apart = Promise.withResolvers();
  await interceptFirst(page, "**/folder-records?*differs=1", async (route) => {
    await apart.promise;
    await route.continue();
  });
  await says.getByRole("button", { name: "All of them" }).press("Enter");
  await expect(aside).toContainText("Compute the total");
  await says.getByRole("button", { name: "Look at it" }).press("Enter");
  await expect(aside).toContainText("Reading what differs here…");
  await expect(aside.locator(".folder-records")).toHaveCount(0);
  apart.resolve();
  await expect(
    aside.getByRole("region", { name: "What differs here" }).getByRole("link"),
  ).toHaveText(["Compute the total"]);
  await aside.getByRole("button", { name: "Close it" }).click();
  await page.unroute(folders);
  await page.reload();
  await says.getByRole("button", { name: "Look at it" }).click();
  await expect(aside).toBeFocused();
  const drift = page.getByRole("region", { name: "Plan and code drift" });
  await expect(drift).toContainText("Compute the total → Tax");
  const differs = drift.getByText("1 link in the code is not in the plan.");
  await expect(differs).toBeVisible();
  // In a window with no room beside the rows it stands in their place, and
  // the way back goes to what was pressed.
  await page.setViewportSize({ width: 1000, height: 1000 });
  await expect(page.locator(".folder-rows")).toBeHidden();
  await aside.getByRole("button", { name: "← The project" }).click();
  const looks = says.getByRole("button", { name: "Look at it" });
  await expect(looks).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await looks.press("Enter");
  // The hint for an agent is behind "What to do".
  await drift.getByText("What to do").first().click();
  await expect(drift).toContainText(
    "plan the connection (calls; it is in the offered change)",
  );
  // Applying the offered change is the view's one primary action; a form
  // or confirmation the user opens takes it while open.
  const primary = page.locator(".code-graph-view .button.primary:visible");
  await expect(primary).toHaveText(["Apply to plan"]);
  const planForm = page.locator("details.code-graph-plan-form", {
    hasText: "Plan something here",
  });
  await expect(planForm).not.toHaveAttribute("open");
  await planForm.getByText("Plan something here").click();
  await planForm.getByLabel("Name").fill("Shipping");
  await expect(primary).toHaveText(["Add to the plan"]);
  await drift.getByRole("button", { name: "Apply to plan" }).click();
  await expect(primary).toHaveText(["Apply"]);
  await planForm.getByText("Plan something here").click();
  await expect(primary).toHaveText(["Apply"]);
  // Cancel hands focus back to the button that opened it.
  await drift.getByRole("button", { name: "Cancel" }).click();
  await expect(
    drift.getByRole("button", { name: "Apply to plan" }),
  ).toBeFocused();
  await expect(primary).toHaveText(["Apply to plan"]);
  await drift.getByRole("button", { name: "Apply to plan" }).click();
  const confirm = drift.getByRole("group", {
    name: "Apply these plan changes?",
  });
  await expect(confirm.getByRole("list", { name: "Plan changes" })).toHaveText(
    "Connect TOTAL (Compute the total) calls TAX (Tax)",
  );
  // It cannot be compared again after that: what differed before is not said to
  // differ still.
  // The answer to it and the news of it can each begin a read: all are refused.
  await page.route("**/api/code-graph/drift", (route) =>
    route.fulfill({ status: 503, json: { error: "Not now." } }),
  );
  await confirm.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(
    drift.getByRole("status").filter({ hasText: "Applied." }),
  ).toHaveText("Applied. Drift left: 0 unplanned, 0 missing, 0 unconfirmed.");
  // Nothing differs any more, and no line says so.
  await expect(differs).toHaveCount(0);
  // With nothing left to apply, focus goes to the result.
  await expect(page.locator(":focus")).toContainText("Applied.");
  const compareAgain = drift.getByRole("button", {
    name: "Retry drift comparison",
  });
  await expect(compareAgain).toBeVisible();
  await expect(differs).toHaveCount(0);
  await page.unroute("**/api/code-graph/drift");
  // The news of it can still begin a read, which takes the button away itself.
  await compareAgain.evaluateAll(([button]) => button?.click());
  await expect(compareAgain).toHaveCount(0);
  await expect(differs).toHaveCount(0);
  // A change read at an older plan revision is refused, changing nothing.
  const stale = await fetch(new URL("/api/code-graph/drift-fix", app.url), {
    method: "POST",
    headers: {
      authorization: `Bearer ${app.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      revision: "an older revision",
      items: [{ item: "TOTAL", disconnect: [{ kind: "calls", to: "TAX" }] }],
    }),
  });
  assert.equal(stale.status, 409, await stale.text());
  // So is one whose code changed (and was indexed) since it was offered,
  // with the plan unchanged: the plan is never made to match code that is
  // gone.
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: [{ item: "TOTAL", disconnect: [{ kind: "calls", to: "TAX" }] }],
  });
  const api = async (path, data) =>
    fetch(new URL(path, app.url), {
      method: data ? "POST" : "GET",
      headers: {
        authorization: `Bearer ${app.token}`,
        "content-type": "application/json",
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
  const offered = (await (await api("/api/code-graph/drift")).json()).change;
  assert.deepEqual(offered.items, [
    { item: "TOTAL", connections: [{ kind: "calls", to: "TAX" }] },
  ]);
  // The code alone is read again, and the plan is as it was: the line goes with
  // what it was about.
  await expect(differs).toBeVisible();
  const totalFile = join(root, "service/pricing/total.go");
  await writeFile(
    totalFile,
    (await readFile(totalFile, "utf8")).replace("sum + taxFor(sum)", "sum"),
  );
  await page.getByRole("button", { name: "Read it again" }).press("Enter");
  await expect(differs).toHaveCount(0);
  const codeChanged = await api("/api/code-graph/drift-fix", {
    revision: offered.revision,
    items: offered.items,
  });
  assert.equal(codeChanged.status, 409, await codeChanged.text());
  // Of an earlier revision it is not known whether its code was there: no state
  // stands there, in the list and the record alike; the current one shows it
  // from its linked code.
  const recordStatus = async (revision) => {
    if (revision) await openVersion(page, revision);
    else
      await page
        .getByRole("button", { name: "Back to the current version" })
        .click();
    const row = page
      .locator(".plan-row")
      .filter({ hasText: "Compute the total" });
    await row.first().click();
    const detail = page.locator(".architecture-detail");
    await expect(
      detail.getByRole("heading", { level: 2, name: "Compute the total" }),
    ).toBeVisible();
    // The lines of the other version stay until those of this one are there.
    if (!revision) await expect(row.first()).toContainText("its code");
    return [
      await row.first().innerText(),
      (await detail.locator(".eyebrow").allInnerTexts()).join(),
      (await detail.locator(".record-state").allInnerTexts()).join(),
    ];
  };
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  const [pastRow, ...pastState] = await recordStatus(builtAt);
  assert.match(pastRow, /function/);
  assert.doesNotMatch(pastRow, /proposed|built|done|drifted/);
  assert.deepEqual(pastState, ["", ""]);
  // The row already knows the code status. Opening it must not briefly
  // show the recorded status while the revision-wide lookup is still pending.
  const lookup = Promise.withResolvers();
  await interceptFirst(
    page,
    "**/api/architecture/code-status?*",
    async (route) => {
      await lookup.promise;
      await route.continue();
    },
  );
  const [nowRow, notYet, nowBadge] = await recordStatus();
  assert.doesNotMatch(notYet, /as recorded/);
  lookup.resolve();
  await expect(page.locator(".architecture-detail .eyebrow")).toHaveText(
    "done, but it and its code differ",
  );
  assert.match(nowRow, /function[^]*\bdrifted\nits code \w+ changed$/);
  assert.equal(nowBadge, "drifted");
  const works = page.getByRole("region", { name: "How it works" });
  await expect(works).toContainText("Line amounts");
  await works
    .getByRole("button", { name: /^(Say|Change) what happens then$/ })
    .click();
  await works
    .getByLabel("what happens then", { exact: true })
    .fill("Ask for revised amounts.");
  await page.keyboard.press("Enter");
  await expect(page.getByText(/^Changed the “then” of TOTAL/)).toBeVisible();
  await expect(page.locator(".architecture-detail")).toContainText(
    "Ask for revised amounts.",
  );
  // A large plan names those that the most others go with; the rest are small
  // slates, and groups beyond the first sixty are counted.
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: Array.from({ length: 61 }, (_, i) => {
      const n = String(i + 1).padStart(2, "0");
      return [
        {
          item: `Z${n}`,
          title: `Zone ${n}`,
          kind: "component",
          connections: [{ kind: "depends-on", to: `ZP${n}` }],
        },
        {
          item: `ZP${n}`,
          title: `Zone part ${n}`,
          parent: `Z${n}`,
          connections: [{ kind: "depends-on", to: "TOTAL" }],
        },
      ];
    }).flat(),
  });
  await openMap(page);
  await expect(map).toContainText(/\d+ more groups?: all records in the list$/);
  await expect(map.locator(".map-slate")).not.toHaveCount(0);
  await expect(map.locator(".roof-slate")).not.toHaveCount(0);
  await expect(slate("Compute the total")).toContainText("Compute the total");
  // Another writer saves: what has the focus stays while the map is read again.
  const small = slate("Zone 01");
  await small.focus();
  const mapRead = Promise.withResolvers();
  const mapAsked = page.waitForRequest("**/api/architecture/plan-map");
  const mapFails = await switchedRoute(
    page,
    "**/api/architecture/plan-map",
    async (route) => {
      await mapRead.promise;
      await route.fulfill({ status: 409, json: { error: "Not now" } });
    },
  );
  mapFails.on();
  const note = (item, text) =>
    changePlanVersion({
      root,
      writer,
      action: "plan",
      items: [{ item, note: text }],
    });
  await note("Z01", "The first of them.");
  await mapAsked;
  await expect(small).toBeFocused();
  // Nor when that fails: what was read stays, and can be read again.
  mapRead.resolve();
  await expect(design.getByRole("alert")).toContainText("Not now");
  await expect(small).toBeFocused();
  await tryAgain(page, [mapFails], () =>
    design.getByRole("button", { name: "Try again" }).click(),
  );
  await expect(design.getByRole("alert")).toHaveCount(0);
  // The chosen one and all that goes with it have their names, wherever they
  // are: also of a group that is not among the first sixty.
  await designSearch.fill("Zone part 61");
  await designSearch.press("Enter");
  await expect(slate("Zone part 61")).toHaveAttribute("aria-current", "true");
  await expect(map.locator(".map-slate[data-goes]")).toHaveCount(2);
  // The others keep their names, small. All that is here is in the open version,
  // and how much of it is done is not known of a part of its groups.
  await expect(map.locator(".map-name")).not.toHaveCount(0);
  await expect(slate("Zone 02")).toHaveText("Zone 02");
  await expect(map.getByRole("heading", { level: 2 })).toHaveText([
    "v2 Second cut",
  ]);
  // Where there is no room for both, the record has the map's place.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(map).toBeHidden();
  await design.getByRole("button", { name: "← Map" }).click();
  await expect(map).toBeVisible();
  // Paging through a function's links keeps the keyboard in the list.
  await designSearch.fill("Compute the total");
  await designSearch.press("Enter");
  const nextLinks = incoming.getByRole("button", { name: "Next" });
  await nextLinks.press("Enter");
  await expect(incoming.getByText("Zone part 21")).toBeInViewport();
  await expect(nextLinks).toBeFocused();
  // Reload the same function on the same page of its callers.
  await page.reload();
  await expect(
    record.getByRole("heading", { name: "Compute the total" }),
  ).toBeVisible();
  await expect(incoming.getByText("Zone part 21")).toBeVisible();
  // It is edited on its page, and the map is as it was after that.
  const onPage = page.locator(".architecture-detail"),
    backToMap = page.getByRole("button", { name: "Back to the map" });
  await record
    .getByRole("button", { name: "Edit function", disabled: false })
    .press("Enter");
  const itsTitle = onPage.getByLabel("title", { exact: true });
  await expect(itsTitle).toBeFocused();
  await expect(itsTitle).toHaveValue("Compute the total");
  await itsTitle.press("Escape");
  await onPage
    .getByRole("button", { name: "Change what it is", exact: true })
    .click();
  const description = onPage.getByLabel("what it is", { exact: true });
  await expect(description).toHaveValue("Sum the lines, then the tax.");
  await description.fill("Sum all amounts after tax.");
  await description.press("Enter");
  await expect(page.getByText(/^Changed the note of TOTAL/)).toBeVisible();
  await backToMap.click();
  await expect(record).toContainText("Sum all amounts after tax.");
  await expect(record).toContainText("Ask for revised amounts.");
  await expect(incoming.getByText("Zone part 21")).toBeVisible();
  // Another writer removes the only link on the last page.
  await nextLinks.press("Enter");
  await expect(incoming.getByText("Zone part 41")).toBeVisible();
  await nextLinks.press("Enter");
  await expect(incoming.getByText("Zone part 61")).toBeVisible();
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: [
      { item: "ZP61", disconnect: [{ kind: "depends-on", to: "TOTAL" }] },
    ],
  });
  await expect(incoming.getByRole("status")).toHaveText("41–60");
  await expect(nextLinks).toBeFocused();
  // Create a part from a module without searching for its parent again.
  await record.getByRole("button", { name: "Pricing" }).click();
  await addFunction.press("Enter");
  const newLine = page.getByRole("region", {
      name: "New record",
      exact: true,
    }),
    called = newLine.getByLabel("What it is called");
  await expect(newLine.getByLabel("Kind")).toHaveValue("function");
  await expect(newLine).toContainText(/part of\s*Pricing/);
  await expect(called).toBeFocused();
  await expect(called).toBeInViewport({ ratio: 1 });
  await called.fill("Round the total");
  // Hold the reading of the plan while adding the next function.
  const refresh = Promise.withResolvers(),
    plan = /\/api\/architecture\?summary=1/;
  await page.route(plan, async (route) => {
    await refresh.promise;
    // One that a later reading ended is gone by now.
    await route.continue().catch(() => {});
  });
  await called.press("Enter");
  await expect(
    record.getByRole("heading", { name: "Round the total" }),
  ).toBeFocused();
  await expect(record.getByRole("button", { name: "Pricing" })).toBeVisible();
  await page.goBack();
  await expect(record.getByRole("heading", { name: "Pricing" })).toBeFocused();
  await addFunction.click();
  await expect(
    page.getByText("The line for it opens once the plan is read again…"),
  ).toBeVisible();
  refresh.resolve();
  await page.unroute(plan);
  await expect(called).toBeFocused();
  await expect(called).toHaveValue("");
  await newLine.getByRole("button", { name: "Close", exact: true }).click();
  await expect(record.getByRole("heading", { name: "Pricing" })).toBeFocused();
  // Record a call on the caller and follow it to see the reverse link.
  await outgoing.getByRole("button", { name: /Round the total/ }).click();
  await record
    .getByRole("button", { name: "Add call", disabled: false })
    .press("Enter");
  const call = page.getByRole("dialog", { name: "Add call" });
  await call.getByLabel("Function or method").fill("TAX");
  await call.getByRole("button", { name: /TAX Tax/ }).click();
  // It stays while it is saved, however often one presses Escape or Cancel.
  const saves = Promise.withResolvers();
  await interceptFirst(
    page,
    "**/api/architecture/design-call",
    async (route) => {
      await saves.promise;
      await route.continue();
    },
  );
  await call.getByRole("button", { name: "Save call" }).click();
  const saving = call.getByRole("button", { name: "Saving…" });
  await expect(saving).toBeFocused();
  for (let i = 0; i < 4; i++) await page.keyboard.press("Escape");
  await call.getByRole("button", { name: "Cancel" }).click({ force: true });
  await expect(saving).toBeVisible();
  saves.resolve();
  await expect(outgoing).toContainText("Calls");
  // Moving the function keeps its call, and the map its card.
  await record
    .getByRole("button", { name: "Change parent", disabled: false })
    .press("Enter");
  const parentSearch = onPage.getByRole("combobox", {
    name: "What it is part of",
  });
  await expect(parentSearch).toBeFocused();
  await expect(parentSearch).toBeInViewport({ ratio: 1 });
  await parentSearch.fill("Z01");
  await onPage.getByRole("option", { name: /Z01.*Zone 01/ }).click();
  await expect(page.getByText(/^Changed the parent of /)).toBeVisible();
  await backToMap.click();
  await expect(record.getByRole("button", { name: "Zone 01" })).toBeVisible();
  await outgoing.getByRole("button", { name: /^Tax / }).click();
  await expect(incoming).toContainText("Called by");
  await expect(incoming).toContainText("Round the total");
  await page.goBack();
  await outgoing.getByRole("button", { name: /Remove call to Tax/ }).click();
  const removeCall = page.getByRole("dialog", { name: "Remove call" });
  await expect(
    removeCall.getByRole("button", { name: "Cancel" }),
  ).toBeFocused();
  await removeCall.getByRole("button", { name: "Remove call" }).click();
  await expect(
    record.getByRole("heading", { name: "Round the total" }),
  ).toBeFocused();
  await expect(outgoing).toHaveCount(0);
  // At phone width neither the map nor the code graph scrolls sideways, and
  // the canvas keeps a width (the side panel goes below it).
  await design.getByRole("button", { name: "← Map" }).click();
  for (const width of [360, 460]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(map).toBeVisible();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      `the map at ${width}px`,
    );
  }
  {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole("link", { name: "Code", exact: true }).click();
    // With so much planned beside the folder it draws what one chose.
    const drawFolder = async () => {
      await graph.getByRole("button", { name: "More of this folder" }).click();
      await page.getByRole("menuitem", { name: "Draw it" }).click();
    };
    await drawFolder();
    await expect(graph).toContainText("too much in here for one drawing");
    await graph.getByRole("button", { name: "As a list" }).click();
    await node("service").press("Space");
    await drawFolder();
    const canvas = page.locator(".code-graph-canvas");
    await canvas.getByRole("button", { name: "Fit", exact: true }).click();
    for (const width of [360, 390, 425, 460]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(canvas).toBeVisible();
      // The canvas can fit the page while the drawing is entirely clipped.
      await expect
        .poll(() =>
          canvas.evaluate((area) => {
            const bounds = area.getBoundingClientRect();
            const nodes = [...area.querySelectorAll(".code-graph-node rect")];
            return (
              nodes.length > 0 &&
              nodes.every((node) => {
                const box = node.getBoundingClientRect();
                return (
                  box.left >= bounds.left &&
                  box.right <= bounds.right &&
                  box.top >= bounds.top &&
                  box.bottom <= bounds.bottom
                );
              })
            );
          }),
        )
        .toBe(true);
      const fit = await page.evaluate(() => {
        const main = document.querySelector("main");
        return {
          main: main.scrollWidth - main.clientWidth,
          page: document.documentElement.scrollWidth - innerWidth,
          canvas: document
            .querySelector(".code-graph-canvas")
            .getBoundingClientRect().width,
        };
      });
      assert.ok(
        fit.main <= 0 && fit.page <= 0 && fit.canvas > 0,
        `Code at ${width}px: ${JSON.stringify(fit)}`,
      );
    }
  }
  // On a phone as well: Escape closes the line and goes back to what opened
  // it. Words that are others by the time a lost answer is asked for again
  // are of another record, and who planned something goes on at it.
  await graph.getByRole("button", { name: "As a list" }).click();
  await aside.getByRole("button", { name: "← The project" }).click();
  await expect(node("service")).toBeFocused();
  const line = page.locator("details.code-graph-plan-form"),
    opener = graph.getByRole("button", { name: "More of this folder" }),
    name = line.getByLabel("Name");
  const openLine = async () => {
    await opener.click();
    await page.getByRole("menuitem", { name: "Plan something here" }).click();
    await expect(name).toBeFocused();
  };
  await openLine();
  await name.press("Escape");
  await expect(name).toBeHidden();
  await expect(opener).toBeFocused();
  await page.route(
    "**/api/code-graph/plan-here",
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await openLine();
  await name.fill("Shipping label");
  await name.press("Enter");
  await expect(line.getByRole("alert")).toContainText("Not known whether");
  await name.fill("Shipping bill");
  await name.press("Enter");
  await expect(line.getByRole("alert")).toContainText(
    "“Shipping label” was added already",
  );
  await expect(name).toHaveValue("Shipping bill");
  await name.press("Enter");
  await expect(
    panel.getByRole("heading", { name: "Shipping bill" }),
  ).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 1000 });
  // What is in the largest folder stands below the others: of that folder and
  // of now, or it is said why not.
  const inside = (name) =>
      graph.getByRole("region", { name: `In ${name}/`, exact: true }),
    ofService = /folder-page\?dir=service&/;
  await page.goto("about:blank");
  await page.goto(`${app.url}&view=code`);
  const rows = inside("service").getByRole("listitem");
  await expect(rows).not.toHaveCount(0);
  const serviceFails = await switchedRoute(page, ofService, (route) =>
    route.fulfill({ status: 503, json: { error: "Not now." } }),
  );
  serviceFails.on();
  await changePlanVersion({
    root,
    writer,
    action: "plan",
    items: [{ item: "LATER", title: "Later on" }],
  });
  await expect(inside("service")).toContainText("could not be read: Not now.");
  await expect(rows).toHaveCount(0);
  await tryAgain(page, [serviceFails], () =>
    inside("service").getByRole("button", { name: "Try again" }).click(),
  );
  await expect(rows).not.toHaveCount(0);
  // Another folder is the largest by now: until its own are read, none.
  let letTools;
  const toolsHeld = new Promise((resolve) => (letTools = resolve));
  await page.route(/folder-page\?dir=tools/, async (route) => {
    await toolsHeld;
    await route.continue();
  });
  for (let i = 0; i < 40; i++)
    await writeFile(
      join(root, `tools/only/t${i}.ts`),
      `export const t${i} = 1;`,
    );
  await executeGraph({ command: "index", root });
  const tools = inside("tools/only");
  await expect(tools).toBeVisible();
  await expect(tools.getByRole("listitem")).toHaveCount(0);
  letTools();
  await expect(tools).toContainText("t0.ts");
  console.log(
    "The code graph plans items where they will live and as parts of a planned item, shows them beside the code built for them, and tells where the two have come apart.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
