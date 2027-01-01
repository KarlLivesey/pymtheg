// SPDX-License-Identifier: MIT
import { spawn } from "node:child_process";
import { once } from "node:events";
import { browserExecutable, browserType } from "./browser-launch.ts";
import AxeBuilder from "@axe-core/playwright";
import { wcag } from "./accessibility.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { agentWorksHere } from "../dist/project/agents-here.js";
import { startStudio } from "../dist/studio/server.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { interceptFirst } from "./browser-intercept.ts";
import { openSetup } from "./studio-places.ts";
import { readLocalTrust } from "../dist/project/local-trust.js";
const root = await mkdtemp(join(tmpdir(), "pym-gui-setup-")),
  expect = baseExpect.configure({ timeout: 0 });
let app, browser;
try {
  const doc = join(root, "README.md");
  await writeFile(doc, "# Design\nOriginal architecture.");
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await openSetup(page);
  const dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("What is it called?")
    .fill("NorthwindWarehouseBillingFulfilmentPlatformRedesign");
  // It stays until it is done, however one would leave it.
  const answered = Promise.withResolvers();
  await interceptFirst(page, "**/api/project/initialize", async (route) => {
    await answered.promise;
    await route.continue();
  });
  await dialog.getByRole("button", { name: "Set it up", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "Setting it up…" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Close this dialog" }).click();
  await expect(dialog).toBeVisible();
  answered.resolve();
  await expect(
    dialog.getByRole("region", { name: "Documents of the project" }),
  ).toContainText("1 document was found in it.");
  assert.equal(
    (await queries.architectureOverview(app.service.architecture)).index,
    null,
  );
  await writeFile(doc, "# Design\nReviewed newer architecture.");
  await dialog
    .getByRole("button", { name: "Add 1 document", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText(
    "changed after this preview",
  );
  // What does not fit is not said to be there, and what was noticed is told.
  const setup = "**/api/project/initialize";
  await page.route(setup, async (route) => {
    const response = await route.fetch(),
      json = await response.json(),
      { review } = json.documentation;
    review.capacity.blockedBy = "live";
    review.capacity.live.remaining = -1;
    json.documentation.warnings.push("R1 is there twice.");
    await route.fulfill({ response, json });
  });
  await dialog
    .getByRole("button", { name: "Look for documents", exact: true })
    .click();
  await expect(dialog).toContainText(
    "1 document was found in it, and does not fit in the plan.",
  );
  await expect(dialog).toContainText("Noticed while reading (1)");
  await expect(dialog).toContainText("R1 is there twice.");
  await expect(dialog.getByRole("button", { name: /^Add/ })).toHaveCount(0);
  await page.unroute(setup);
  await dialog.getByRole("button", { name: "Go on", exact: true }).click();
  await openSetup(page);
  await dialog
    .getByRole("button", { name: "Look for documents", exact: true })
    .click();
  const accessibility = await new AxeBuilder({ page }).withTags(wcag).analyze();
  assert.deepEqual(accessibility.violations, []);
  await page.screenshot({
    path: browserEvidence("product-audit/project-setup-found.png"),
    fullPage: true,
  });
  await dialog
    .getByRole("button", { name: "Add 1 document", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".undo-line")).toContainText("1 document added.");
  await expect(page.locator(".project-title")).toHaveText(
    "NorthwindWarehouseBillingFulfilmentPlatformRedesign",
  );
  // Opened from Settings by the keyboard, it returns the focus there.
  const settings = page.getByRole("button", { name: "Settings", exact: true });
  await settings.press("Enter");
  await page.getByRole("button", { name: "Project setup" }).press("Enter");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(settings).toBeFocused();
  // An agent whose server runs in this folder is said to be connected, and
  // later that it was here.
  await page
    .getByRole("button", { name: "Connect agent", exact: true })
    .press("Enter");
  const connect = page.getByRole("dialog", { name: "Connect your agent" });
  const choose = async (name) => {
    await connect.getByRole("button", { name, exact: true }).click();
    await connect.getByRole("button", { name: "Copy the command" }).click();
  };
  await expect(connect).toContainText("It can then read the plan");
  await choose("Codex CLI");
  await expect(connect).toContainText("Waiting for Codex CLI.");
  const leave = agentWorksHere(root, "A coding agent");
  await expect(connect.getByRole("status")).toHaveText(
    "A coding agent has come.",
  );
  await expect(connect).not.toContainText("Waiting for");
  // What had the focus went: it stays with the agents, also on the way back.
  const inside = connect.getByRole("group", { name: "Agents" });
  await expect(inside).toBeFocused();
  await connect.getByRole("button", { name: "All agents" }).press("Enter");
  await expect(inside).toBeFocused();
  await expect(connect).toContainText("A coding agent connected now");
  await expect(connect).not.toContainText("It can then read the plan");
  // Another is waited for all the same, though that one is there; also when
  // the second of its two servers ends, as nobody came by that.
  const second = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { agentWorksHere } from ${JSON.stringify(new URL("../dist/project/agents-here.js", import.meta.url).href)};
      agentWorksHere(${JSON.stringify(root)}, "A coding agent");
      process.stdin.resume();
      process.stdout.write("here");`,
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  await once(second.stdout, "data");
  const looksAgain = async () => {
    for (let looks = 0; looks < 2; looks++)
      await page.waitForResponse("**/api/agents/here");
  };
  await looksAgain();
  await choose("Gemini CLI");
  await expect(connect).toContainText("Waiting for Gemini CLI.");
  // Who is connected stays in sight meanwhile.
  await expect(connect).toContainText("A coding agent connected now");
  second.kill();
  await once(second, "exit");
  await looksAgain();
  await expect(connect).toContainText("Waiting for Gemini CLI.");
  // Of two that come at once, the one that fits the choice is meant.
  const leaveGemini = agentWorksHere(root, "gemini-cli-mcp-client"),
    leaveToo = agentWorksHere(root, "Another agent");
  await expect(connect.getByRole("status")).toHaveText(
    "gemini-cli-mcp-client has come.",
  );
  await expect(connect).not.toContainText("Waiting for");
  leaveGemini();
  leaveToo();
  leave();
  await expect(connect).toContainText(/Another agent was here, today, \d/);
  await connect.getByRole("button", { name: "All agents" }).click();
  await expect(connect).toContainText(/A coding agent was here, today, \d/);
  // One that is connected is not waited for, nor is its user told to end it.
  const leaveClaude = agentWorksHere(root, "claude-code");
  await expect(connect).toContainText("claude-code connected now");
  await connect
    .getByRole("button", { name: "Claude Code", exact: true })
    .click();
  await expect(
    connect.getByRole("heading", { name: "Claude Code is connected now" }),
  ).toBeVisible();
  await expect(connect.getByRole("status")).toBeEmpty();
  await expect(connect).toContainText("claude-code connected now");
  leaveClaude();
  // So is one that calls itself otherwise than the list does.
  const leaveCode = agentWorksHere(root, "Visual Studio Code - Insiders");
  await expect(connect.getByRole("status")).toHaveText(
    "Visual Studio Code - Insiders has come.",
  );
  await connect.getByRole("button", { name: "All agents" }).click();
  await connect
    .getByRole("button", { name: "VS Code (GitHub Copilot)", exact: true })
    .click();
  await expect(
    connect.getByRole("heading", { name: /^“Visual Studio Code.* connected/ }),
  ).toBeVisible();
  leaveCode();
  await page.keyboard.press("Escape");
  // An older Pymtheg in its settings is named until its command was run. One
  // that was here before and only was silent, as after a sleep, is not the one
  // that comes.
  let starts = "0.0.1",
    isSilent = true;
  const offers = "**/api/agents",
    whoIsHere = "**/api/agents/here";
  await page.route(offers, async (route) => {
    const response = await route.fetch(),
      json = await response.json();
    json.agents[0].starts = starts;
    await route.fulfill({ response, json });
  });
  await page.route(whoIsHere, (route) =>
    route.fulfill({
      json: {
        now: new Date().toISOString(),
        agents: [
          {
            ...{ name: "One from before", at: "2026-01-05T09:00:00.000Z" },
            isOn: !isSilent,
            ...(!isSilent && { since: "2026-01-05T08:00:00.000Z" }),
          },
        ],
      },
    }),
  );
  await page
    .getByRole("button", { name: "Connect agent", exact: true })
    .press("Enter");
  const update = connect.getByRole("region", { name: /older Pymtheg$/ });
  await expect(update).toContainText("Its settings start Pymtheg 0.0.1.");
  await expect(update).toContainText("install --refresh --target");
  starts = null;
  await expect(update).toHaveCount(0);
  await choose("Codex CLI");
  await expect(connect.getByRole("status")).toHaveText(
    "Waiting for Codex CLI.",
  );
  isSilent = false;
  await expect(connect).toContainText("One from before connected now");
  await looksAgain();
  await expect(connect.getByRole("status")).toHaveText(
    "Waiting for Codex CLI.",
  );
  await page.unroute(offers);
  await page.unroute(whoIsHere);
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await page.getByRole("button", { name: /README.md/ }).click();
  await expect(page.locator("body")).toContainText(
    "Reviewed newer architecture.",
  );
  // At narrow widths the foot of the rail stays within reach, on a phone as
  // a menu that opens whole inside the viewport, and a long project name
  // leaves the design file list its width.
  for (const width of [850, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    const phone = width === 390;
    if (phone)
      await page.getByRole("button", { name: "More of Studio" }).click();
    for (const name of ["Connect agent", "Settings", "Guide"]) {
      const item = page.getByRole(phone ? "menuitem" : "button", {
        name,
        exact: true,
      });
      await expect(item).toBeVisible();
      const box = await item.boundingBox();
      assert.ok(
        box && box.x >= 0 && box.x + box.width <= width,
        `${name} is clipped at ${width}px: ${JSON.stringify(box)}`,
      );
    }
    if (phone) await page.keyboard.press("Escape");
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      true,
      `Project setup must not introduce horizontal page overflow at ${width}px`,
    );
  }
  await page.getByRole("link", { name: "Designs", exact: true }).click();
  // Without a design a phone has no list to choose from; beside, its room is
  // there, and it has no name while nothing is in it.
  await page.setViewportSize({ width: 850, height: 1000 });
  await expect(
    page.getByRole("navigation", { name: "Design files" }),
  ).toHaveCount(0);
  const files = await page.locator(".file-list").boundingBox();
  assert.ok(
    files && files.width >= 100,
    `The design file list keeps its width beside a long project name at 850px: ${JSON.stringify(files)}`,
  );
  // A project that binds everybody to source only: nothing is recorded here,
  // and it is said where that comes from, also when it is opened again.
  const bound = await mkdtemp(join(root, "bound-"));
  await mkdir(join(bound, ".pymtheg"));
  await writeFile(
    join(bound, ".pymtheg/settings.json"),
    JSON.stringify({
      version: 1,
      scenarios: {},
      graph: { trust: "source-only" },
    }),
  );
  const boundApp = await startStudio({ path: bound });
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(boundApp.url + "&view=editor");
    await openSetup(page);
    await expect(dialog.getByRole("radio")).toHaveCount(0);
    await dialog
      .getByRole("button", { name: "Set it up", exact: true })
      .click();
    await dialog.getByRole("button", { name: "Go on", exact: true }).click();
    assert.equal(await readLocalTrust(bound), undefined);
    await openSetup(page);
    await expect(dialog).toContainText("only read, for everybody");
    await expect(dialog).not.toContainText("--revoke");
  } finally {
    await boundApp.close();
  }
  console.log(
    "GUI setup names the project, shows an import preview, rejects stale documents, imports a fresh preview, and stays reachable at narrow width.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
