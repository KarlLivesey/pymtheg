// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import AxeBuilder from "@axe-core/playwright";
import { wcag } from "./accessibility.ts";
// Run only inside pc-tools headless.
import { spawn } from "node:child_process";
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import { mkdtemp, writeFile, readFile, rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { askBehaviour, openView, openFindings } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-scenario-ui-"));
let app, browser, context;
try {
  await writeFile(
    join(root, "main.pym"),
    "type Book = Nat in 1..4; type Reader = { suspended: Bool, remaining: Nat, renewals: Nat }; type Choice = Keep(String) | Stop; type Failure = Full; op shelve(label: String) -> Result<Nat, Failure> bound result <= 2; flow main(reader: Reader, books: List<Book>, label: String, choice: Choice) -> Unit bound books <= 3 bound reader.renewals <= 2 { assert !reader.suspended; assert books.count <= reader.remaining; call shelve(label) as r; match r { Ok(n) => { assert n <= 2; } Full => { } } }",
  );
  app = await startStudio({ path: join(root, "main.pym") });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  await page.goto(app.url + "&view=editor");
  await expect(
    page.getByRole("button", { name: "Try it", exact: true }),
  ).toBeVisible();
  const trial = page.getByRole("button", { name: "Try it", exact: true });
  await trial.click();
  await page
    .getByRole("group", { name: "Try input books", exact: true })
    .getByRole("button", { name: "Add list item", exact: true })
    .press("Enter");
  const book = page.getByLabel("Try input books / item 1", { exact: true });
  await expect(book).toBeVisible();
  await expect(book).toHaveValue("1");
  await expect(book).toHaveAccessibleDescription("Enter 1 to 4");
  await page
    .getByRole("button", { name: "Remove Try input books item 1" })
    .press("Enter");
  await expect(
    page.getByRole("button", { name: "Add list item" }),
  ).toBeFocused();
  await trial.click();
  await askBehaviour(page, "Scenario…");
  const reader = page
    .locator("fieldset")
    .filter({ has: page.locator("legend").filter({ hasText: "reader" }) });
  await expect(reader).toContainText("reader.remaining");
  await reader.getByLabel("Choose specific inputs").check();
  const renewals = reader.getByLabel("reader example 1 / renewals", {
    exact: true,
  });
  await renewals.fill("3");
  await expect(renewals).toHaveAccessibleDescription(
    "Too large. Enter at most 2",
  );
  await renewals.fill("0");
  await expect(renewals).toHaveAccessibleDescription("At most 2");
  await page
    .getByLabel("reader example 1 / suspended", { exact: true })
    .selectOption("false");
  const original = reader.getByLabel("reader example 1 / remaining", {
    exact: true,
  });
  await original.fill("2");
  await reader
    .getByRole("button", { name: "Duplicate reader example 1" })
    .press("Enter");
  await expect(
    page.getByLabel("reader example 2 / suspended", { exact: true }),
  ).toBeFocused();
  const copy = reader.getByLabel("reader example 2 / remaining", {
    exact: true,
  });
  await expect(copy).toHaveValue("2");
  await copy.fill("1");
  await expect(original).toHaveValue("2");
  await reader
    .getByRole("button", { name: "Remove reader example 2" })
    .press("Enter");
  await expect(
    page.getByLabel("reader example 1 / suspended", { exact: true }),
  ).toBeFocused();
  const books = page
    .locator("fieldset")
    .filter({ has: page.locator("legend").filter({ hasText: "books" }) });
  await books.getByLabel("Choose specific inputs").check();
  await books
    .getByRole("button", { name: "Add list item", exact: true })
    .click();
  const firstBook = page.getByLabel("books example 1 / item 1", {
    exact: true,
  });
  await firstBook.fill("1");
  await books.getByRole("button", { name: "Add list item" }).press("Enter");
  await books
    .getByRole("button", { name: "Remove books example 1 item 2" })
    .press("Enter");
  await expect(firstBook).toBeFocused();
  await page
    .locator("fieldset")
    .filter({ has: page.locator("legend").filter({ hasText: "label" }) })
    .getByLabel("Choose specific inputs")
    .check();
  await page
    .getByRole("button", { name: "Remove label example 1" })
    .press("Enter");
  const addLabel = page.getByRole("button", { name: "Add example for label" });
  await expect(addLabel).toBeFocused();
  await addLabel.press("Enter");
  const label = page.getByLabel("label example 1", { exact: true });
  await expect(label).toBeFocused();
  await label.fill("Library A");
  await page
    .locator("fieldset")
    .filter({ has: page.locator("legend").filter({ hasText: "choice" }) })
    .getByLabel("Choose specific inputs")
    .check();
  await page
    .getByLabel("choice example 1 / outcome", { exact: true })
    .selectOption("Keep");
  await page
    .getByLabel("choice example 1 / Keep", { exact: true })
    .fill("reserved");
  const commands = page.getByRole("dialog").locator("details pre");
  await page.getByLabel("Seed", { exact: true }).fill("9223372036854775807");
  await expect(commands.first()).toContainText("--entry 'main.pym#main'");
  await expect(commands.last()).toHaveText(
    "pymtheg verify 'main.pym' --entry 'main.pym#main' --scope scenario.json",
  );
  await page.getByText("Reproduce from the command line").press("Enter");
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined });
  });
  await page
    .getByRole("button", { name: "Copy simulate command" })
    .press("Enter");
  const manual = page.getByLabel("Copy simulate command manually");
  await expect(manual).toBeFocused();
  await expect(manual).toHaveValue(await commands.first().innerText());
  await page.getByLabel("Scenario name", { exact: true }).fill("guided valid");
  const save = page.getByRole("button", {
    name: "Save scenario to project",
    exact: true,
  });
  await renewals.fill("");
  await save.click();
  await expect(renewals).toBeFocused();
  await renewals.fill("3");
  await save.press("Enter");
  await expect(renewals).toBeFocused();
  await renewals.fill("0");
  await save.click();
  await expect(page.getByRole("dialog").getByRole("status")).toContainText(
    "guided valid",
  );
  await expect(commands).toHaveText([
    "pymtheg simulate 'main.pym' --scenario 'guided valid'",
    "pymtheg verify 'main.pym' --scenario 'guided valid'",
  ]);
  await expect(manual).toHaveCount(0);
  await page.getByRole("button", { name: "Copy verify command" }).click();
  await expect(page.getByLabel("Copy verify command manually")).toHaveValue(
    "pymtheg verify 'main.pym' --scenario 'guided valid'",
  );
  await page
    .getByRole("button", { name: "Apply scenario", exact: true })
    .click();
  const sent = page.waitForRequest(
    (r) =>
      r.url().endsWith("/api/run") && r.postDataJSON()?.kind === "simulate",
  );
  await askBehaviour(page, "Try it at random");
  const request = (await sent).postDataJSON();
  if (request.seed !== "9223372036854775807")
    throw Error("The scenario lost the simulation seed");
  if (
    request.scope.inputs.label[0] !== "Library A" ||
    request.scope.inputs.choice[0].value !== "reserved"
  )
    throw Error("String/tagged controls lost values");
  if (
    request.scope.inputs.reader[0].remaining !== "2" ||
    request.scope.inputs.books[0][0] !== "1"
  )
    throw Error("Controls did not produce the requested finite scope");
  if ("timeoutMs" in request)
    throw Error("A run with default settings set a time budget");
  await expect(page.locator(".statusbar")).toContainText("completed");
  await openFindings(page);
  await expect(page.locator(".results-head .run-scope")).toContainText(
    /1 feasible input combination · [0-9]+ distinct states/,
  );
  await expect(page.locator(".results-head")).toContainText(
    /Nothing wrong found in [0-9,]+ samples?/,
  );
  await openView(page, "What was checked");
  await expect(
    page
      .locator("article.evidence-card")
      .filter({
        has: page.getByRole("heading", {
          name: "main · Declared assertions",
          exact: true,
        }),
      })
      .getByText("No violation in sampled runs", { exact: true }),
  ).toBeVisible();
  await askBehaviour(page, "Scenario…");
  await mkdir(browserEvidence("recovery"), { recursive: true });
  await page.screenshot({
    path: browserEvidence("product-audit/post-eighth/guided-scenario.png"),
    fullPage: true,
  });
  const audit = await new AxeBuilder({ page }).withTags(wcag).analyze();
  if (audit.violations.length) throw Error(JSON.stringify(audit.violations));
  const config = JSON.parse(
    await readFile(join(root, ".pymtheg/settings.json"), "utf8"),
  );
  if (config.scenarios["guided valid"].scope.inputs.reader[0].remaining !== "2")
    throw Error("Named scenario was not persisted");
  await renewals.fill("1");
  await page.getByLabel("Copy settings from a run").selectOption({ index: 1 });
  await expect(renewals).toHaveValue("0");
  await page.getByRole("button", { name: "Advanced scope JSON" }).click();
  await page
    .getByLabel("Finite scope JSON")
    .fill('{"inputs":{"books":[[9007199254740993]]}}');
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "double quotes",
  );
  await expect(
    page.getByRole("button", { name: "Apply scenario" }),
  ).toBeDisabled();
  await page
    .getByLabel("Finite scope JSON")
    .fill(JSON.stringify({ ...request.scope, input: {} }));
  await page.getByRole("button", { name: "Apply scenario" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "Unknown flow scope setting input",
  );
  const { reader: examples, ...inputs } = request.scope.inputs;
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import scope JSON" }).press("Enter");
  await (
    await chooser
  ).setFiles({
    name: "scenario.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        ...request.scope,
        inputs: {
          ...inputs,
          "reader.remaining": [examples[0].remaining],
          "reader.suspended": [examples[0].suspended],
        },
      }),
    ),
  });
  await expect(page.getByRole("dialog")).toContainText("Loaded scenario.json");
  const specific = reader.getByLabel("Choose specific inputs");
  await specific.check();
  await page.getByRole("button", { name: "Apply scenario" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "reader.remaining",
  );
  await specific.uncheck();
  await page
    .getByRole("button", { name: "Choose examples by field for reader" })
    .press("Enter");
  const remaining = page.getByLabel("reader.remaining example 1", {
    exact: true,
  });
  await expect(remaining).toHaveValue("2");
  await remaining.fill("3");
  await expect(page.getByLabel("Finite scope JSON")).toHaveValue(
    /"reader\.remaining":\s*\[\s*"3"/,
  );
  await page.getByRole("button", { name: "Apply scenario" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await openView(page, "Start the code");
  for (const target of ["typescript", "rust", "go"]) {
    await page.getByLabel("Scaffold language").selectOption(target);
    const waiting = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Download scaffold", exact: true })
      .click();
    const download = await waiting;
    const stream = await download.createReadStream();
    let source = "";
    for await (const chunk of stream) source += String(chunk);
    // The flow's body is generated code; the abstract op is a fail-fast stub.
    if (!/assertion failed/i.test(source))
      throw Error(`Downloaded ${target} scaffold lacks the flow's body`);
    if (!source.includes("Not implemented"))
      throw Error(
        `Downloaded ${target} scaffold lacks the op's fail-fast stub`,
      );
    if (await download.failure()) throw Error("Scaffold download failed");
  }

  // The settings changed elsewhere, and Close is pressed while it is being
  // saved: it waits, and what was written and why it was refused stay.
  await askBehaviour(page, "Scenario…");
  const settings = join(root, ".pymtheg/settings.json"),
    dialog = page.getByRole("dialog"),
    leave = dialog.getByRole("button", { name: "Close", exact: true }),
    most = dialog.getByLabel("Maximum steps");
  await most.fill("37");
  await page.getByLabel("Scenario name", { exact: true }).fill("too late");
  await writeFile(settings, `${await readFile(settings, "utf8")}\n`);
  const answer = Promise.withResolvers();
  await page.route("**/api/scenario", async (route) => {
    await answer.promise;
    await route.continue();
  });
  await save.click();
  await expect(leave).toHaveAttribute("aria-disabled", "true");
  await leave.click({ force: true });
  // Applying leads out of it too.
  await dialog
    .getByRole("button", { name: "Apply scenario" })
    .click({ force: true });
  answer.resolve();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(most).toHaveValue("37");
  await leave.click();
  await expect(dialog).toHaveCount(0);
  // The browser journey is complete; release its resources before the independent CLI replay.
  await context.close();
  context = null;
  await browser.close();
  browser = null;
  await app.close();
  app = null;
  const child = spawn(
    process.execPath,
    [
      new URL("../dist/cli/main.js", import.meta.url).pathname,
      "simulate",
      join(root, "main.pym"),
      "--scenario",
      "guided valid",
      "--format",
      "json",
    ],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
  );
  let out = "",
    err = "";
  child.stdout.on("data", (v) => (out += v));
  child.stderr.on("data", (v) => (err += v));
  const code = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  if (code.code !== 0)
    throw Error(
      "Saved scenario CLI failed (exit " +
        code.code +
        ", signal " +
        code.signal +
        "): " +
        err +
        out,
    );
  const replay = JSON.parse(out);
  if (
    !replay.results.some(
      (r) =>
        r.analysisKind === "behaviour" && r.outcome === "no_counterexample",
    )
  )
    throw Error("Saved scenario did not reproduce");
  console.log(
    "Guided scenario: record fields and list items produced the exact finite inputs; real simulation completed without raw JSON editing.",
  );
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
