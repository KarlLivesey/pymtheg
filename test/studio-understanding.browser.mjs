// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
// Entire browser lifecycle must run through pc-tools headless.
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import { mkdtemp, writeFile, readFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  editAs,
  finding,
  openMap,
  openView,
  stepsOf,
  openFindings,
} from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-understanding-"));
let app, browser;
try {
  const original =
    'import "library.pym";\nflow main() -> Unit { call save(true); }\n';
  await writeFile(join(root, "main.pym"), original);
  await writeFile(join(root, "library.pym"), "op save(amount: Nat) -> Unit;\n");
  app = await startStudio({ path: join(root, "main.pym") });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  await page.goto(app.url + "&view=editor");
  await openFindings(page);
  const wrong = finding(page, "T002");
  await expect(wrong).toContainText("Here a Nat is needed, and this is a Bool");
  await wrong.click();
  await expect(page.locator(".finding-detail")).toContainText("do not agree");
  await expect(page.locator(".finding-detail")).toContainText("Give it a Nat");
  await page.locator(".finding-details > summary").click();
  await mkdir(browserEvidence("rework"), { recursive: true });
  await page.screenshot({
    path: browserEvidence("rework/finding-explanation.png"),
    fullPage: true,
  });
  await page
    .locator(".finding-details")
    .getByRole("button", { name: /library.pym/ })
    .click();
  await expect(page.locator(".where")).toContainText("library.pym");
  await expect(page.locator(".cm-content")).toContainText("amount: Nat");
  await page
    .locator(".file-list")
    .getByRole("button", { name: /main.pym/ })
    .click();
  await expect(page.locator(".cm-content")).toContainText("save(true)");
  // The same from the steps: the other file, and not that place in this one.
  await editAs(page, "Steps");
  const steps = stepsOf(page);
  await steps.locator('[data-code="T002"]').first().click();
  await steps.locator(".finding-details > summary").click();
  await steps
    .locator(".finding-details")
    .getByRole("button", { name: /library.pym/ })
    .click();
  await expect(page.locator(".where")).toContainText("library.pym");
  await page
    .locator(".file-list")
    .getByRole("button", { name: /main.pym/ })
    .click();
  await expect(page.locator(".cm-content")).toContainText("save(true)");
  await page.locator(".cm-content").press("ControlOrMeta+a");
  await page.keyboard.insertText(original.replace("library", "gone"));
  // What belongs to no step stands above them; what was typed can be undone.
  await editAs(page, "Steps");
  await expect(
    steps
      .locator(":scope > .finding-rows")
      .getByText(/gone.pym/)
      .first(),
  ).toBeVisible();
  const undo = steps.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeVisible();
  // Also after a look at another file, where nothing was done.
  const list = page.locator(".file-list");
  await list.getByRole("button", { name: /library.pym/ }).click();
  await expect(page.locator(".cm-content")).toContainText("amount: Nat");
  await expect(undo).toHaveCount(0);
  await list.getByRole("button", { name: /main.pym/ }).click();
  await expect(undo).toBeVisible();
  await editAs(page, "Text");
  await page.locator(".cm-content").press("ControlOrMeta+a");
  await page.keyboard.insertText(original.replace("save(true)", "save(1)"));
  await page.getByRole("button", { name: /Check design/ }).click();
  await expect(page.locator(".finding-rows [data-code]")).toHaveCount(0);
  if ((await readFile(join(root, "main.pym"), "utf8")) !== original)
    throw Error("Unsaved correction wrote to disk");
  await openView(page, "Structure");
  await expect(
    page.getByRole("region", { name: "Component dependencies" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Explore main", exact: true }).click();
  await expect(
    page.getByText("How main fits into the design", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Explore save", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Connect agent", exact: true })
    .click();
  // Each agent has a command of its own, and the entry in its own form.
  const connect = page.getByRole("dialog", { name: "Connect your agent" });
  const choose = (name) => connect.getByRole("button", { name }).click();
  await choose("Claude Code");
  await expect(connect).toContainText("install --target claude --location");
  // Leave to use it is a choice, and the command follows it.
  await connect
    .getByRole("checkbox", { name: /^Claude Code may use/ })
    .uncheck();
  await expect(connect).toContainText("--location global --no-permissions");
  await connect.getByRole("checkbox").check();
  await connect.getByText("Which files it changes").click();
  await expect(connect).toContainText("~/.claude/settings.json");
  await expect(connect).toContainText('"mcpServers"');
  await choose("Codex CLI");
  await expect(connect).toContainText("install --target codex --location");
  await expect(connect.getByRole("checkbox")).toHaveCount(0);
  await connect.getByText("Which files it changes").click();
  await expect(connect).toContainText("[mcp_servers.pymtheg]");
  await expect(connect).not.toContainText("mcpServers");
  await connect.getByRole("button", { name: "Copy the command" }).click();
  await expect(connect.locator(".in-order > li")).toHaveCount(2);
  await expect(connect).toContainText(root);
  // No project yet, so none can say there that it came.
  await expect(connect).toContainText("Set up this project too, on Home.");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await mkdir(browserEvidence("rework"), { recursive: true });
  await page.screenshot({
    path: browserEvidence("rework/checked-design.png"),
    fullPage: true,
  });
  // The map has the design files' declarations as a group beside the plan's;
  // a line leads to each that goes with the chosen one, and it opens in Designs.
  await openMap(page);
  const design = page.locator(".stage");
  const files = design.getByRole("group", { name: /^Design files,/ });
  await expect(files).toContainText("main");
  await files.getByRole("link", { name: /^save,/ }).click();
  await expect(design.locator(".plan-map .map-lines path")).not.toHaveCount(0);
  await page.screenshot({
    path: browserEvidence("product-audit/plan-map-files.png"),
    fullPage: true,
  });
  await design.getByRole("button", { name: "Open in Designs" }).click();
  await expect(page.locator(".where")).toContainText("library.pym");
  console.log(
    "Human workflow: understand mismatch, inspect declaration, correct unsaved source, recheck, and find real MCP configuration passed.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
