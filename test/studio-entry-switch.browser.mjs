// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { waitForRecovery } from "./recovery-ack.ts";
import { startStudio } from "../dist/studio/server.js";
import { finding, openView } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-entry-switch-"));
let app, browser, context;
try {
  await writeFile(
    join(root, "a.pym"),
    "flow alpha(n: Nat) -> Bool { return n > 0; }\nflow beta() -> Bool { return false; }",
  );
  await writeFile(
    join(root, "b.pym"),
    "machine Worker { state done: Bool = false; event finish when !done { done = true; } invariant valid = true; }",
  );
  await writeFile(join(root, "d.pym"), "flow one() -> Nat { return 1; }");
  // Small breaks its invariant; Big has more states than are tried at once.
  await writeFile(
    join(root, "c.pym"),
    'import "d.pym";\nrule pick(n: Nat) -> Nat ensures result >= n = n * n;\nmachine Small { state done: Bool = false; event finish when !done { done = true; } invariant open = !done; }\nmachine Big { state a: Nat in 0..900 = 0; state b: Nat in 0..900 = 0; state c: Nat in 0..900 = 0; event left when a < 900 { a = a + 1; } event right when b < 900 { b = b + 1; } event up when c < 900 { c = c + 1; } invariant fine = a <= 900; }',
  );
  const small = {
    file: "a.pym",
    entry: "alpha",
    scope: { inputs: { n: ["1"] } },
  };
  const full = { ...small, scope: { inputs: { n: ["0", "1"] } }, seed: "7" };
  await mkdir(join(root, ".pymtheg"));
  await writeFile(
    join(root, ".pymtheg/settings.json"),
    JSON.stringify({
      version: 1,
      scenarios: {
        Small: small,
        Full: full,
        Elsewhere: { ...small, file: "b.pym" },
      },
    }),
  );
  app = await startStudio({ path: join(root, "a.pym") });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(0);
  page.on("pageerror", (error) => console.error("UI error:", String(error)));
  await page.goto(app.url + "&view=editor");
  await page.getByLabel("Check as I edit").uncheck();
  await expect(page.getByLabel("Behaviour entry point")).toHaveValue("alpha");
  const more = page.getByRole("button", {
    name: "More to ask of its behaviour",
    exact: true,
  });
  const scope = (name) =>
    page.getByRole("menuitemradio", { name: `Scope: ${name}`, exact: true });
  const verify = page.getByRole("menuitem", { name: /^Verify/ });
  await more.click();
  await expect(
    page.getByRole("menuitem", { name: /^Check for deadlocks/ }),
  ).toHaveCount(0);
  await expect(page.getByRole("menuitemradio")).toHaveText([
    "Scope: Small · 1 input combination",
    "Scope: Full · 2 input combinations",
    "Scope: custom",
  ]);
  await expect(page.getByRole("menu")).toContainText("2 saved");
  await expect(verify).toBeDisabled();
  await scope("Full · 2 input combinations").click();
  await more.click();
  await expect(scope("Full · 2 input combinations")).toHaveAttribute(
    "aria-checked",
    "true",
  );
  const verifying = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/run") &&
      r.request().postDataJSON()?.kind === "verify",
  );
  await verify.press("Enter");
  const { id } = await (await verifying).json();
  const verified = () => app.service.runs.find((r) => r.id === id);
  await expect.poll(() => verified()?.status).toBe("completed");
  assert.deepEqual(verified().request.scope, full.scope);
  assert.equal(verified().request.seed, full.seed);
  assert.deepEqual(verified().report.diagnostics, []);
  const summary = page.locator(".analysis-pane .run-scope");
  await expect(summary).toContainText("2 feasible input combinations");
  await more.click();
  await scope("Small · 1 input combination").click();
  await expect(summary).toContainText("2 feasible input combinations");
  await page.getByLabel("Behaviour entry point").selectOption("beta");
  await more.click();
  await expect(verify).toBeEnabled();
  await expect(page.getByRole("menuitemradio")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("Behaviour entry point")).toHaveValue("beta");
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/run") &&
      r.request().postDataJSON()?.entry === "beta",
  );
  await page.getByRole("button", { name: /Check design/ }).click();
  const received = await response;
  const checked = await received.json();
  assert.equal(received.status(), 202, JSON.stringify(checked));
  await expect
    .poll(() =>
      app.service.runs.some(
        (run) => run.id === checked.id && run.status === "completed",
      ),
    )
    .toBe(true);
  await expect(page.getByLabel("Behaviour entry point")).toHaveValue("beta");
  await page
    .getByRole("navigation", { name: "Design files" })
    .getByRole("button", { name: /b.pym/ })
    .click();
  await expect
    .poll(() =>
      app.service.runs.some(
        (r) => r.request.file === "b.pym" && r.status === "completed",
      ),
    )
    .toBe(true);
  const run = app.service.runs.find((r) => r.request.file === "b.pym");
  console.log(
    JSON.stringify({
      status: run.status,
      error: run.error,
      diagnostics: run.report?.diagnostics,
      symbols: run.symbols.map((s) => ({
        name: s.name,
        kind: s.kind,
        file: s.span.file,
      })),
      selector: await page.getByLabel("Behaviour entry point").innerHTML(),
      value: await page.getByLabel("Behaviour entry point").inputValue(),
    }),
  );
  await expect(page.getByLabel("Behaviour entry point")).toHaveValue("Worker");
  await more.click();
  await expect(
    page.getByRole("menuitem", { name: /^Check for deadlocks/ }),
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  // A clean check of a machine does not claim its behaviour was checked.
  const head = page.locator(".results-head");
  await expect(head).toContainText("Nothing wrong found");
  await expect(head).not.toContainText("proven");
  await expect(head).toContainText("How Worker behaves has not been tried");
  await head.getByRole("button", { name: "Verify Worker" }).press("Enter");
  await expect(head).toContainText("every state was tried");
  await page.getByRole("button", { name: "Evidence", exact: true }).click();
  const evidence = page.locator(".evidence-summary");
  await expect(evidence).toContainText(
    "1 model explored · 1 machine invariant · 1 state-domain check",
  );
  const search = page.getByLabel("Search evidence");
  await search.fill("state-domains");
  await expect(
    page.getByText("1 matching check", { exact: true }),
  ).toBeVisible();
  await expect(evidence).toContainText("1 machine invariant");
  await page.getByText("Scope, assumptions and provenance").press("Enter");
  await expect(page.locator(".evidence-card pre")).toContainText(
    '"done": "Bool"',
  );
  await search.fill("done");
  const includeScope = page.getByLabel(
    "Include bounds, seeds and tool versions",
  );
  await includeScope.check();
  await expect(page.locator(".evidence-card details[open] pre")).toHaveCount(2);
  await search.fill("no matching check");
  await page.getByRole("button", { name: "Clear all filters" }).press("Enter");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await expect(includeScope).not.toBeChecked();
  await page
    .getByText("Event coverage · 1 event · 0 never enabled")
    .press("Enter");
  const event = page.getByRole("listitem").filter({ hasText: "finish" });
  await expect(event).toContainText("Enabled in 1 state · 1 transition");
  await expect(
    event.getByRole("button", { name: /Open event finish/ }),
  ).toBeVisible();
  const bar = page.locator(".statusbar");
  const plain = await bar.getAttribute("data-run-id");
  assert.ok(plain);
  await event
    .getByRole("button", { name: "Verify event finish" })
    .press("Enter");
  await page
    .getByText("Shortest path · 1 step", { exact: true })
    .press("Enter");
  await expect(page.locator(".evidence-card ol li")).toHaveText(["finish"]);
  await expect(
    page.getByRole("button", { name: /finish · step 1 · Open source/ }),
  ).toBeVisible();
  await openView(page, "Compare");
  await page.getByLabel("Previous run").selectOption(plain);
  const comparison = page.getByRole("region", { name: "Event comparison" });
  await comparison.getByLabel("Show event differences only").check();
  await expect(comparison.locator("p, summary")).toHaveText([
    "Enabled in 1 state · 1 transition",
    "Enabled in 1 state · 1 transition",
    "Required event · Shortest path · 1 step",
  ]);
  await comparison.locator("summary").press("Enter");
  await expect(comparison.getByRole("listitem")).toHaveText(["finish"]);
  const previousSource = comparison.getByRole("button", {
    name: /Previous source for finish/,
  });
  await previousSource.press("Enter");
  await expect(page.getByLabel("Run source snapshot")).toContainText(
    "event finish",
  );
  await page.getByRole("button", { name: "Back to comparison" }).press("Enter");
  await expect(previousSource).toBeFocused();
  await expect(comparison.getByRole("listitem")).toHaveText(["finish"]);
  await expect(
    comparison.getByLabel("Show event differences only"),
  ).toBeChecked();
  await page.getByRole("button", { name: "Findings", exact: true }).click();
  await page
    .getByRole("navigation", { name: "Design files" })
    .getByRole("button", { name: /a.pym/ })
    .click();
  await expect(page.getByLabel("Behaviour entry point")).toHaveValue("alpha");
  await more.click();
  await expect(verify).toBeDisabled();
  await page.keyboard.press("Escape");
  // Reopening restores the last selected result, even after its input changes.
  await expect(bar).toContainText("completed");
  const selected = await bar.getAttribute("data-run-id");
  assert.ok(selected);
  await waitForRecovery(app, (r) => r.context?.selectedRun, selected);
  await writeFile(join(root, "a.pym"), "flow broken( {");
  // Changed by whomever, its result is marked at once.
  await expect(head).toContainText("Changed since: a.pym");
  await page.reload();
  await expect(bar).toHaveAttribute("data-run-id", selected);
  await expect(head).toContainText("Changed since: a.pym");
  await page.getByRole("button", { name: "Check again" }).press("Enter");
  await expect(head).toContainText(/cannot be read/);
  await expect(finding(page, "P002").first()).toBeVisible();
  // The number of what is open, and the list it leads to.
  await page
    .getByRole("navigation", { name: "Design files" })
    .getByRole("button", { name: /c.pym/ })
    .click();
  await head
    .getByRole("button", { name: "One thing is not proven" })
    .press("Enter");
  await expect(page.locator(".evidence-card")).toHaveCount(1);
  await expect(page.locator(".evidence-card")).toContainText("pick");
  // What was found last stays until another run has ended.
  const entry = page.getByLabel("Behaviour entry point");
  await entry.selectOption("Small");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(head).toContainText(/one thing to put right/i);
  // An edit above it: what was found is of the text before, and leads there.
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("// One more line above.\n");
  await entry.selectOption("Big");
  await page.getByRole("button", { name: "Verify", exact: true }).click();
  await expect(head).toContainText(
    /Exploring.*Before this run: one thing to put right/,
  );
  await expect(
    page.getByRole("button", { name: "Findings", exact: true }),
  ).toHaveAccessibleDescription("1 fault");
  // Also where a link of the results has opened another file.
  await openView(page, "Structure");
  await page.getByRole("button", { name: /^Open one source/ }).click();
  await expect(head).toContainText(/one thing to put right/i);
  await expect(head).toContainText("c.pym · before this run: ");
  await page.getByRole("button", { name: "Trace", exact: true }).click();
  await expect(page.locator(".analysis-content")).toContainText(
    "Invariant open violated",
  );
  await page.getByRole("button", { name: "Show where it fails" }).click();
  await expect(page.locator(".cm-content")).toContainText("machine Small");
  await expect(page.locator(".cm-content")).not.toContainText("One more line");
  await page.locator(".button.stop").click();
  // The text one reads stays, with its results, until one goes back.
  await expect(page.locator(".button.stop")).toHaveCount(0);
  await expect(head).toContainText(/one thing to put right/i);
  await expect(head).toContainText(
    "Before your last edit there was one thing to put right",
  );
  await expect(page.locator(".cm-content")).not.toContainText("One more line");
  await head.getByRole("button", { name: "Show the newer result" }).click();
  await expect(page.locator(".cm-content")).toContainText("One more line");
  await expect(head).toContainText("The check stopped before its end");
  console.log(
    "Flow and machine switching selects the current entry; an explicit second-flow selection survives rechecking.",
  );
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
