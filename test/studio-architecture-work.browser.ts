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
import type { WorkIssue } from "../dist/architecture/work.js";
import { workPage } from "../dist/architecture/work-page.js";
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
const first = gate(),
  reached = gate(),
  later = gate();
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
  const baseline = await studio.importArchitecture(
    app.service,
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
  await studio.editArchitectureDocument(
    app.service,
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
  const offsets: number[] = [];
  let attempts = 0;
  // A list of gaps to answer a later read with, when set: each read is
  // answered with the page of it the read asks for, as Studio pages.
  let answerWith: WorkIssue[] | null = null;
  // The origins read, in order.
  const origins: string[] = [];
  await page.route("**/api/architecture/work?*", async (route) => {
    const asked = new URL(route.request().url()).searchParams;
    origins.push(asked.get("origin")!);
    if (answerWith) {
      offsets.push(Number(asked.get("offset")));
      if (offsets.length === 2) {
        reached.release();
        await later.wait;
      } else if (offsets.length === 3) {
        await route.fulfill({
          status: 503,
          json: { error: "Page unavailable" },
        });
        return;
      }
      await route.fulfill({
        json: {
          revision: asked.get("revision"),
          origin: asked.get("origin"),
          key: "answered",
          ...workPage(
            answerWith.filter((i) => i.origin === asked.get("origin")),
            Number(asked.get("offset")),
            Number(asked.get("limit")),
          ),
        },
      });
    } else if (++attempts === 1) {
      await first.wait;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Controlled unavailable" }),
      });
    } else await route.continue();
  });
  await page.goto(app.url + "&view=editor");
  await page
    .getByRole("button", { name: "Needs attention", exact: true })
    .click();
  const work = page.getByRole("region", {
    name: "Architecture work to review",
  });
  await expect(work.getByRole("status")).toContainText(
    "Checking recorded planning gaps",
  );
  await expect(work).not.toContainText("No gaps found");
  first.release();
  await expect(work.getByRole("alert")).toContainText(
    "Could not check planning gaps",
  );
  await expect(work).not.toContainText("No gaps found");
  await work
    .getByRole("button", { name: "Retry planning checks", exact: true })
    .click();
  await expect(work).toContainText("Linked target “api” changed");
  await expect(work).toContainText("API review");
  // The imported gaps are read only when their list is opened.
  assert.deepEqual([...new Set(origins)], ["authored"]);
  await work.getByText("Imported records and mapping gaps").click();
  // The count appears only after the imported page has arrived.
  await expect(
    work.locator("details.attention-imported summary"),
  ).toContainText(/\(\d+\)/);
  await expect(work.getByRole("status")).toHaveCount(0);
  assert.deepEqual([...new Set(origins)], ["authored", "imported"]);
  // Gaps of one kind are listed together, their shared advice said once.
  const missing = work
    .getByRole("region", { name: "Your planning work" })
    .getByRole("region", { name: "Missing criteria" });
  await expect(missing.getByRole("heading")).toHaveText("Missing criteria (2)");
  await expect(
    missing.getByText("Describe an observable acceptance check."),
  ).toHaveCount(1);
  await expect(missing.getByRole("listitem")).toHaveCount(2);
  await expect(missing).toContainText("Keep orders");
  await expect(missing).toContainText("Keep payments");
  // A kind shares its advice only when every gap of it does, not just the
  // shown page: 101 gaps, the last saying something else.
  answerWith = Array.from({ length: 101 }, (_, i) => ({
    id: "plan:API-review",
    kind: "stale-evidence",
    origin: "authored",
    target: "function:api",
    message: i < 100 ? "Review A." : "Review B.",
  }));
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page
    .getByRole("button", { name: "Needs attention", exact: true })
    .click();
  const stale = work
    .getByRole("region", { name: "Your planning work" })
    .getByRole("region", { name: "Stale evidence" });
  await expect(stale.getByRole("heading")).toHaveText("Stale evidence (101)");
  await expect(stale.locator(":scope > p")).toHaveCount(0);
  await expect(stale.getByRole("listitem")).toHaveCount(100);
  await expect(stale.getByRole("listitem").first()).toContainText("Review A.");
  // Hold the next page until cancelled, fail it once on resume and retry it.
  await work
    .getByRole("region", { name: "Your planning work" })
    .getByRole("button", { name: "Show more items (1 remaining)" })
    .click();
  await reached.wait;
  await expect(work.getByRole("status")).toContainText(
    "Checking recorded planning gaps",
  );
  await expect(work).not.toContainText("No gaps found");

  const cancel = work.getByRole("button", { name: "Cancel planning checks" });
  await expect(cancel).toBeVisible();
  await cancel.click();
  await expect(stale.getByRole("listitem")).toHaveCount(100);
  const resume = work.getByRole("button", { name: "Resume planning checks" });
  await expect(resume).toBeVisible();
  later.release();
  await resume.click();
  await expect(work.getByRole("alert")).toContainText("Page unavailable");
  await expect(stale.getByRole("listitem")).toHaveCount(100);
  await work.getByRole("button", { name: "Retry planning checks" }).click();
  await expect(stale.getByRole("listitem")).toHaveCount(101);
  await expect(stale.getByRole("listitem").last()).toContainText("Review B.");
  assert.deepEqual(offsets, [0, 100, 100, 100]);
  // A kind the server lists only a page of (plan drift) counts all of it,
  // in its group and in the list's heading, claims no shared advice, and
  // says how many are listed and how many were not sent: 101 of 102 sent,
  // 100 on the first page.
  answerWith = Array.from({ length: 101 }, () => ({
    id: "plan:API-review",
    kind: "plan-drift",
    origin: "authored",
    target: "plan:R03",
    message: "The plan says it, but the code does not show it.",
    kindTotal: 102,
  }));
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page
    .getByRole("button", { name: "Needs attention", exact: true })
    .click();
  const drift = work
    .getByRole("region", { name: "Your planning work" })
    .getByRole("region", { name: "Plan drift" });
  await expect(drift.getByRole("heading")).toHaveText("Plan drift (102)");
  await expect(drift.locator(":scope > p")).toHaveText([
    "100 of 102 listed here; 1 not read into this view.",
  ]);
  await expect(
    work
      .getByRole("region", { name: "Your planning work" })
      .getByRole("heading", { level: 3 }),
  ).toHaveText("Your planning work (102)");
  answerWith = null;
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page
    .getByRole("button", { name: "Needs attention", exact: true })
    .click();
  await expect(missing).toContainText("Keep payments");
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
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page
    .locator(".architecture-row")
    .filter({ hasText: "Keep orders" })
    .click();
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
    const revision = await studio.architectureHead(app.service);
    assert.ok(revision);
    await studio.editArchitectureDocument(
      app.service,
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
  later.release();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
