// SPDX-License-Identifier: MIT
// The code graph from level to level: down to a declaration, who uses it, the
// call paths between two, and the index as it is read again with problems.
import { expect as baseExpect } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { browserEvidence } from "./browser-evidence.ts";
import {
  interceptFirst,
  switchedRoute,
  tryAgain,
} from "./browser-intercept.ts";
import { openCodeGraph } from "./browser-code-graph.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  {
    root,
    page,
    close,
    graph,
    node,
    open,
    panel,
    side,
    chosen,
    line,
    ofFile,
    search,
    find,
    more,
    withoutClipboard,
  } = await openCodeGraph();
try {
  // The browser's own Back and Forward go through the levels.
  const back = { click: () => page.goBack(), press: () => page.goBack() };
  const forward = {
    click: () => page.goForward(),
    press: () => page.goForward(),
  };
  const level = page.locator(".code-graph-crumbs strong");
  await withoutClipboard();
  // Levels: the project, a folder, a file; the path above goes back out.
  await open("service");
  // What goes with the chosen one inside the folder says so in its own line.
  await node("main.go").press("Space");
  await expect(
    graph
      .getByRole("listitem")
      .filter({ has: page.locator('[data-row="pricing"]') }),
  ).toContainText("it uses this");
  await open("pricing");
  await expect(
    page.getByRole("navigation", { name: "Graph level" }),
  ).toContainText("Project / service / pricing");
  await open("total.go");
  const total = line("func ComputeTotal"),
    inLine = { position: { x: 40, y: 8 } };
  // Enter remembers the file for Back. Open it again from the panel.
  await expect(total).toContainText("used in main.go");
  await back.click();
  await expect(node("total.go")).toHaveAttribute("aria-current", "true");
  await graph.getByRole("button", { name: "Open the file" }).click();
  await expect(total).toContainText("used in main.go");
  await total.click(inLine);
  await expect(side).toContainText("ComputeTotal sums item prices");
  await expect(side.getByRole("region", { name: "Used by" })).toContainText(
    "main.go, line 18",
  );
  const users = graph.getByRole("region", { name: "Who uses ComputeTotal" });
  const caller = users.getByRole("button", { name: /^main/ });
  // The list of its users has more to say than the one use there is.
  await more("Who uses it");
  await expect(level).toHaveText("who uses ComputeTotal");
  await expect(users).toContainText("1 call in 1 file.");
  await expect(users).toContainText("No uncertain call names it.");
  await expect(caller).toBeFocused();
  await expect(caller).toContainText(
    "fmt.Println(pricing.ComputeTotal(cart.Items()))",
  );
  // Back restores the selected declaration. Forward returns to its callers.
  await back.click();
  await expect(chosen.first()).toContainText("func ComputeTotal");
  await expect(level).toHaveText("total.go");
  await forward.click();
  await expect(level).toHaveText("who uses ComputeTotal");
  await expect(caller).toBeVisible();
  await page.screenshot({
    path: browserEvidence("product-audit/code-graph-focus.png"),
    fullPage: true,
  });
  // The caller lives in a different file from the focused declaration.
  const start = graph.getByRole("group", { name: "Call path start" });
  await more("Start a call path here");
  await expect(start).toContainText("ComputeTotal");
  // By keys alone: the call in its place, the caller's own users, and Back to
  // the very line; Escape closes the code first, then leaves.
  await caller.press("Enter");
  const code = graph.getByRole("region", { name: "Code of main" });
  await expect(
    code.locator("strong", { hasText: "ComputeTotal" }),
  ).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(level).toHaveText("who uses main");
  await expect(
    graph.getByRole("region", { name: "Who uses main" }),
  ).toContainText("Nothing uses it for certain.");
  await back.click();
  await expect(code).toBeVisible();
  await expect(caller).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(code).toHaveCount(0);
  await expect(caller).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(level).toHaveText("total.go");
  await back.click();
  await caller.press("Enter");
  await page.keyboard.press("ArrowRight");
  await panel
    .getByRole("button", { name: "Call path from ComputeTotal to here" })
    .click();
  await expect(graph.getByText(/No call path within 6 calls/)).toBeVisible();
  const maxCalls = graph.getByRole("combobox", { name: "Maximum calls" });
  const heldPath = Promise.withResolvers();
  await interceptFirst(page, "**/api/code-graph/path?*", async (route) => {
    await heldPath.promise;
    await route.continue();
  });
  const pendingPath = page.waitForRequest("**/api/code-graph/path?*");
  await maxCalls.selectOption("1");
  await pendingPath;
  await graph
    .getByRole("button", { name: "Cancel path search" })
    .press("Enter");
  heldPath.resolve();
  const retrySearch = graph.getByRole("button", { name: "Retry path search" });
  await expect(retrySearch).toBeFocused();
  await expect(maxCalls).toHaveValue("1");
  await retrySearch.press("Enter");
  await expect(graph.getByText(/No direct call from/)).toBeVisible();
  const copyPath = graph.getByRole("button", { name: "Copy call path" });
  await expect(copyPath).toHaveCount(0);
  const sites = graph.locator(".code-call-sites");
  await expect(sites).toHaveCount(0);
  await graph.getByRole("button", { name: "Trace reverse path" }).click();
  await expect(
    graph.getByText("Call path from main to ComputeTotal"),
  ).toBeVisible();
  await expect(maxCalls).toHaveValue("1");
  await copyPath.click();
  await expect(graph.getByLabel("Copy call path manually")).toHaveValue(
    "main (service/main.go:9)\nComputeTotal (service/pricing/total.go:4)",
  );
  await sites.getByText("Call sites").press("Enter");
  await expect(sites).toContainText(
    "main calls ComputeTotal at service/main.go:18",
  );
  await expect(sites.locator(".code-graph-source strong")).toHaveText(
    "fmt.Println(pricing.ComputeTotal(cart.Items()))",
  );
  await sites.getByRole("button", { name: "Copy location" }).click();
  await expect(sites.getByLabel("Copy location manually")).toHaveValue(
    "service/main.go:18",
  );
  await back.click();
  await expect(sites).toHaveCount(0);
  await expect(graph.getByText(/No direct call from/)).toBeVisible();
  await back.click();
  await expect(maxCalls).toHaveValue("6");
  await expect(graph.getByText(/No call path within 6 calls/)).toBeVisible();
  await back.click();
  await more("Start here instead");
  await expect(start).toContainText("service/main.go");
  const showInFile = panel.getByRole("button", { name: "Show in file" });
  await showInFile.click();
  await expect(level).toHaveText("main.go");
  await expect(chosen.first()).toContainText("func main()");
  await expect(showInFile).toHaveCount(0);
  await start.getByRole("button", { name: "Clear start" }).click();
  await expect(start).toHaveCount(0);
  await back.click();
  await expect(level).toHaveText("who uses main");
  await back.click();
  await expect(caller).toHaveAttribute("aria-current", "true");
  await back.click();
  await expect(level).toHaveText("total.go");
  await expect(side).toBeVisible();
  await graph.getByRole("textbox").press("Escape");
  await expect(side).toHaveCount(0);
  await expect(graph.getByRole("textbox")).toBeFocused();
  await graph
    .getByRole("navigation", { name: "Graph level" })
    .getByRole("button", { name: "Project" })
    .click();
  await expect(node("service")).toBeVisible();
  const show = graph.getByRole("button", { name: /^Show ?▾?$/ });
  await find("adds tax", /ComputeTotal/);
  await expect(
    chosen.filter({ hasText: "return sum + taxFor(sum)" }),
  ).toHaveCount(1);
  const totalFile = join(root, "service/pricing/total.go");
  await writeFile(
    totalFile,
    (await readFile(totalFile, "utf8"))
      .replace(" and adds tax", "")
      .replace("sum + taxFor(sum)", "sum"),
  );
  await writeFile(join(root, "broken.ts"), "export function run( {");
  await writeFile(
    join(root, "bundle.js"),
    Array.from({ length: 900 }, (_, i) => `function f${i}(a){return a}`).join(
      "",
    ),
  );
  await writeFile(
    join(root, "second.ts"),
    "// Input\r\nexport function run( {",
  );
  // What a run says stays beside its progress, also of an automatic one, and
  // once it has ended without a result.
  const notices = ["Only 1.0 GB of memory is free."];
  const progress = { phase: "parse", done: 1, total: 2 };
  const replies = [
    { state: "running", progress, notices },
    {
      state: "cancelled",
      autoSync: { mode: "watching", pending: true, progress, notices },
    },
    {
      state: "none",
      autoSync: { mode: "watching", pending: false, secondRun: true },
    },
    { state: "error", error: "the graph worker ended", notices },
  ];
  let at = 0;
  await page.route("**/api/code-index", (route) =>
    route.fulfill({ json: { id: "told", ...replies[at] } }),
  );
  // Nothing follows the files in this Studio: it says so, with the way out.
  await expect(graph.locator(".reindex-code")).toContainText(
    "The code is as it was when it was last read.",
  );
  await graph.getByRole("button", { name: "Read it again" }).press("Enter");
  const told = graph.locator(".reindex-code");
  const cancel = told.getByRole("button", { name: "Cancel indexing" });
  await expect(cancel).toBeVisible();
  for (const text of ["Parsing · 1 of 2 files", ...notices])
    await expect(told).toContainText(text);
  at = 1;
  await expect(cancel).toHaveCount(0);
  for (const text of ["Parsing · 1 of 2 files", ...notices])
    await expect(told).toContainText(text);
  // A second Rust run is told of here too, where nothing else is at work.
  at = 2;
  await expect(told).toContainText("code behind features are being worked out");
  at = 3;
  for (const text of ["did not finish: the graph worker ended", ...notices])
    await expect(told).toContainText(text);
  await page.unroute("**/api/code-index");
  await graph.getByRole("button", { name: "Read it again" }).press("Enter");
  await expect(chosen.filter({ hasText: /return sum$/ })).toHaveCount(1);
  await search("adds tax");
  await expect(
    page.getByRole("search", { name: "Search everything" }),
  ).toContainText("Nothing matches “adds tax”.");
  await page.keyboard.press("Escape");
  await expect(graph.locator(".reindex-code [role=status]")).toContainText(
    "2 files failed in the last Studio run. Check broken.ts. Syntax error at line 1",
  );
  // The line above the rows opens the list of them, each with what was said.
  await graph
    .getByRole("navigation", { name: "Graph level" })
    .getByRole("button", { name: "Project" })
    .click();
  await graph.getByRole("button", { name: "Look at them" }).press("Enter");
  const notRead = graph
    .getByRole("complementary")
    .filter({ hasText: "Not read whole" })
    .getByRole("listitem");
  await expect(notRead).toHaveText([
    /^broken\.tsSyntax error at line 1/,
    /^second\.tsSyntax error at line 2/,
  ]);
  await notRead.first().getByRole("link").press("Enter");
  const problem = graph.getByRole("region", { name: "Indexing problem" });
  await expect(problem).toContainText("Syntax error at line 1");
  await expect(side).toBeFocused();
  await expect(problem).toHaveAccessibleDescription(
    /broken\.ts.*Syntax error at line 1/,
  );
  await problem.getByRole("button", { name: "Next problem" }).press("Enter");
  await expect(problem).toContainText("Syntax error at line 2");
  await expect(graph.locator(".text-fault")).toHaveText(
    "export function run( {",
  );
  await expect(
    problem.getByRole("button", { name: "Copy location (second.ts:2)" }),
  ).toBeVisible();
  await expect(side).toBeFocused();
  await ofFile("Draw it");
  await show.click();
  await graph
    .getByRole("button", { name: "Open first indexing problem" })
    .press("Enter");
  await expect(problem).toHaveAccessibleDescription(
    /broken\.ts.*Syntax error at line 1/,
  );
  await expect(side).toBeFocused();
  await back.click();
  await expect(problem).toContainText("Syntax error at line 2");
  await find("broken.ts", /^broken\.ts/);
  await expect(problem).toContainText("Syntax error at line 1");
  await find("bundle.js", /^bundle\.js/);
  await ofFile("Who uses it, and what it uses");
  await expect(side).toContainText("This file has functions on very long");
  await find("f0", /^f0bundle/);
  await expect(side).toContainText("Nothing uses it for certain.");
  await more("Who uses it");
  await expect(graph).toContainText("1 file has functions on very long");
  // Nothing of the code can be read: that is said once, with one way to try
  // again. What was read before stays, and says that it is from before.
  await graph
    .getByRole("navigation", { name: "Graph level" })
    .getByRole("button", { name: "Project" })
    .click();
  const row = graph.locator("[data-row]").first();
  await expect(row).toBeVisible();
  const unread = await switchedRoute(
    page,
    /\/api\/code-(graph|index)/,
    (route) => route.fulfill({ status: 500, json: { error: "Not now" } }),
  );
  unread.on();
  await page.reload();
  await expect(graph.getByRole("alert")).toHaveText(
    /^The code could not be read: Not now/,
  );
  const again = graph.getByRole("button", { name: "Try again" });
  await expect(again).toHaveCount(1);
  await expect(graph.getByText("Not now")).toHaveCount(1);
  await tryAgain(page, [unread], () => again.press("Enter"));
  await expect(row).toBeVisible();
  await expect(again).toHaveCount(0);
  // With a file open, how the code stands and what is planned there fail: one
  // press asks for both.
  await graph
    .locator("[data-row]")
    .filter({ hasText: /^\S+\.\w+/ })
    .first()
    .press("Enter");
  await expect(graph.locator(".code-text")).toBeVisible();
  const both = await switchedRoute(
    page,
    /\/api\/code-graph\/(status|plan-level)/,
    (route) => route.fulfill({ status: 500, json: { error: "Not now" } }),
  );
  both.on();
  const refused = page.waitForResponse("**/api/code-graph/plan-level*");
  await page.reload();
  await refused;
  await expect(again).toHaveCount(1);
  const planned = page.waitForResponse("**/api/code-graph/plan-level*");
  await tryAgain(page, [both], () => again.press("Enter"));
  await planned;
  await expect(again).toHaveCount(0);
  await expect(graph.getByText("Not now")).toHaveCount(0);
  console.log(
    "The code graph goes from a declaration to its callers, traces calls, and follows the index and its problems.",
  );
} finally {
  await close();
}
