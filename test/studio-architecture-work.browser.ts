// SPDX-License-Identifier: MIT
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
import { architectureHead } from "../dist/architecture/access.js";
import * as edits from "../dist/architecture/edits.js";
import * as imports from "../dist/architecture/imports.js";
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
  await page.getByRole("button", { name: "Attention", exact: true }).click();
  // Not known yet, or not to be had, is never shown as nothing.
  await expect(list).toHaveAttribute("aria-busy", "true");
  await expect(nothing).toHaveCount(0);
  first.release();
  await expect(list.getByRole("alert")).toContainText("Not now");
  await expect(nothing).toHaveCount(0);
  await list.getByRole("button", { name: "Try again to load records" }).click();
  // One line for a record, with the worst that is wrong; all of it, in full,
  // on the record.
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("API review");
  await expect(rows).toContainText("evidence is out of date");
  await rows.click();
  const wrong = page.getByRole("region", { name: "What needs attention" });
  await expect(wrong).toContainText("Linked target “api” changed");
  const record = page.locator(".architecture-detail");
  // Records that do not say when they are done are counted, and shown when
  // asked for, not mixed with what is wrong.
  await expect(list).toContainText("2 records do not say when they are done.");
  await list.getByRole("button", { name: "Show them" }).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Keep orders");
  await expect(rows.last()).toContainText("Keep payments");
  await rows.first().click();
  await expect(record).toContainText(/Not said yet:.*when it is done/);
  // The filter is part of the address.
  await expect(page).toHaveURL(/show=attention&.*without=check/);
  await page.screenshot({
    path: browserEvidence("product-audit/planning-needs-attention.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "New record", exact: true }).click();
  const form = page.getByRole("region", { name: "Planning record" });
  await form.getByLabel("Short title").fill("Track requirement");
  await form.getByLabel("Kind", { exact: true }).selectOption("decision");
  const relationship = form.getByLabel("Relationship", { exact: true });
  await relationship.selectOption("satisfies");
  await expect(relationship).toHaveAccessibleDescription(
    /supports.*off the build list/,
  );
  await form.getByLabel("Planning record or document").fill("No such record");
  await form.getByRole("button", { name: "Add link", exact: true }).click();
  await expect(form.getByRole("alert")).toContainText("No record called");
  await form.getByLabel("Planning record or document").fill("R03");
  await form.getByRole("button", { name: "Add link", exact: true }).click();
  await expect(form).toContainText("Stable result");
  // The document link stays out of the preview of affected plan records.
  const impact = form.getByRole("region", { name: "Decision impact" });
  await expect(impact).toHaveCount(0);
  await form.getByLabel("Planning record or document").fill("R10");
  await form
    .getByRole("button", { name: "R10 Keep orders (requirement)" })
    .click();
  await form.getByRole("button", { name: "Add link", exact: true }).click();
  await expect(impact.getByRole("listitem")).toContainText("Keep orders R10");
  await expect(impact).toContainText("without marking it built");
  await form.getByRole("button", { name: "Remove link 2" }).click();
  await expect(impact).toHaveCount(0);
  await relationship.selectOption("supports");
  await form.getByLabel("Planning record or document").fill("R10");
  await form.getByRole("button", { name: "Add link", exact: true }).click();
  await expect(form.getByLabel("Planning record or document")).toHaveValue("");
  await expect(impact).toHaveCount(0);
  await form.getByLabel("Status", { exact: true }).selectOption("accepted");
  await form
    .getByRole("button", { name: "Save planning record", exact: true })
    .click();
  await expect(form).toHaveCount(0);
  // Follow the direct link back to the decision behind the requirement.
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.locator(".plan-row").filter({ hasText: "Keep orders" }).click();
  const source = page
    .getByRole("region", { name: "Direct planning links" })
    .getByRole("button", { name: /Track requirement/ });
  await expect(source).toContainText("supports this requirement");
  await expect(source).toContainText("accepted");
  await source.press("Enter");
  await expect(page.locator(".architecture-detail h2").first()).toHaveText(
    "Track requirement",
  );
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
  // One that the network broke off gives way to the next: it is not asked
  // again behind it, to come late and take its place.
  await page.clock.install();
  let asked = 0;
  const comparisons = "**/api/architecture/catalogue-compare?*";
  await page.route(comparisons, (route) =>
    ++asked === 1 ? route.abort() : route.continue(),
  );
  const press = () =>
    compare.getByRole("button", { name: "Compare", exact: true }).click();
  const broken = page.waitForEvent("requestfailed");
  await press();
  await broken;
  const answered = page.waitForResponse(comparisons);
  await press();
  await answered;
  await page.clock.runFor(10_000);
  assert.equal(asked, 2);
  // Alone it is asked again by itself.
  asked = 0;
  await press();
  await page.clock.runFor(10_000);
  await expect.poll(() => asked).toBe(2);
  console.log(
    "Planning GUI: changed-contract evidence is flagged, unknown links are rejected, and requirement-heading names resolve without copying IDs.",
  );
} finally {
  first.release();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
