// SPDX-License-Identifier: MIT
// The five places in any order, with what the address, the heading and the title
// say of them; another tab, another session, and another project at the same
// address. The ways through the plan: studio-architecture-navigation.
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import * as studio from "../dist/studio/service.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-places-")),
  other = await mkdtemp(join(tmpdir(), "pym-places-other-"));
let app, browser;
try {
  app = await startStudio({ path: root });
  await studio.savePlanItem(
    app.service,
    "",
    { ...newPlanItem("R2"), title: "Second record" },
    "Plan",
    new AbortController().signal,
  );
  await changePlanVersion({
    root,
    action: "start",
    id: "v1",
    items: [{ item: "R2" }],
  });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
    viewport: { width: 1500, height: 1050 },
  });
  const page = await context.newPage();
  await page.goto(app.url + "&view=home");
  const link = (name) => page.getByRole("link", { name, exact: true });
  const heading = (name) => page.getByRole("heading", { level: 1, name });
  // One tab chooses the theme for all.
  await page.keyboard.press("Control+k");
  await page.keyboard.type("com");
  await page.keyboard.press("Tab");
  await page.keyboard.type("dark");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  // Anywhere, in any order: the address, the heading, the rail, the title
  // and what is shown speak of the same place.
  const content = {
    Home: page.getByRole("heading", { name: "Next to build", exact: true }),
    Plan: page.getByRole("group", { name: "Views of the plan" }),
    Documents: page.getByRole("heading", { name: "No documents yet" }),
    Designs: page.getByRole("heading", { name: "No designs yet" }),
    Code: page.getByRole("region", { name: "Code graph", exact: true }),
  };
  const keys = {
    Home: "h",
    Plan: "p",
    Documents: "d",
    Designs: "e",
    Code: "c",
  };
  const names = Object.keys(content);
  // Without a design there is no list of them to go to.
  await link("Designs").click();
  await expect(
    page.getByRole("heading", { name: "No designs yet" }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Design files" }),
  ).toHaveCount(0);
  await link("Home").click();
  await expect(content.Home).toBeVisible();
  // What the browser's history holds from here, and where in it one is.
  let trail = ["Home"],
    at = 0,
    dice = 20261225;
  const roll = (n) => (dice = (dice * 48271) % 2147483647) % n;
  for (let step = 0; step < 60; step++) {
    const move = roll(4);
    if (move === 0 && at > 0) {
      at--;
      await page.goBack();
    } else if (move === 1 && at < trail.length - 1) {
      at++;
      await page.goForward();
    } else {
      const to = names[roll(names.length)];
      if (to === trail[at]) continue;
      if (move === 2) {
        await page.keyboard.press("g");
        await page.keyboard.press(keys[to]);
      } else await link(to).click();
      trail = [...trail.slice(0, ++at), to];
    }
    const name = trail[at];
    await expect(heading(name)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`#view=${name.toLowerCase()}`));
    await expect(page).toHaveTitle(new RegExp(`^${name} · `));
    await expect(page.locator(".rail-places [aria-current]")).toHaveText(name);
    for (const other of names)
      await expect(content[other]).toBeVisible({ visible: other === name });
  }
  // An address opens its record in a new tab; the session token stays out of
  // the address and of every step back.
  const linked = await context.newPage();
  await linked.goto(app.url + "&view=plan&record=plan:R2");
  await expect(
    linked.getByRole("heading", { level: 2, name: "Second record" }),
  ).toBeVisible();
  assert.ok(!linked.url().includes("token"));
  await linked.getByRole("link", { name: "Home", exact: true }).click();
  await linked.goBack();
  await expect(linked).toHaveURL(/#view=plan&record=plan:R2$/);
  // The list of keys, for who asks.
  await linked.keyboard.press("?");
  await expect(linked.getByRole("dialog", { name: "Keys" })).toContainText(
    "Go to Plan",
  );
  await linked.keyboard.press("Escape");
  await expect(linked.getByRole("dialog")).toHaveCount(0);
  // A tab without a session says how to get in, and the printed address
  // opened in it does so, leaving no token behind.
  const alone = await context.newPage();
  await alone.goto(new URL(app.url).origin + "/#view=plan");
  await expect(
    alone.getByRole("heading", { name: "This Studio session has ended" }),
  ).toBeVisible();
  await alone.evaluate((address) => location.assign(address), app.url);
  await expect(
    alone.getByRole("heading", { level: 1, name: "Plan" }),
  ).toBeVisible();
  await expect(alone).toHaveURL(/\/#view=plan$/);
  // The theme chosen in the other tab is this one's from its first picture.
  await expect(alone.locator("html")).toHaveAttribute("data-theme", "dark");
  // An address that names no session leaves the tab the one it has. That of
  // another start of Studio is told of, and does not stay in the address.
  // Its own connection, made after that, does not take the message away.
  let connect;
  const connecting = new Promise((r) => (connect = r));
  await alone.route("**/api/project", async (route) => {
    await connecting;
    await route.continue();
  });
  await alone.goto(new URL(app.url).origin + "/?again#token=");
  await expect(
    alone.getByRole("heading", { level: 1, name: "Plan" }),
  ).toBeVisible();
  await alone.evaluate(() => (location.hash = "#token=another"));
  const connected = alone.waitForResponse("**/api/project");
  connect();
  await (await connected).finished();
  await expect(
    alone.getByText(/^Studio is open under a new address\./),
  ).toBeVisible();
  assert.ok(!alone.url().includes("token"), alone.url());
  // What was typed is of its project: another one, started at the same address,
  // sees nothing of it, and the same one has it again.
  const port = Number(new URL(app.url).port);
  // Its plan gave the folder an ID meanwhile: Studio knows it from its start.
  await app.close();
  app = await startStudio({ path: root, port });
  const typing = await context.newPage();
  const words = typing.getByLabel("Your question");
  const ask = async () => {
    await typing.getByRole("button", { name: "Say something" }).first().click();
    await typing.getByRole("button", { name: "A question" }).click();
  };
  await typing.goto(app.url);
  await ask();
  await typing.getByLabel("Who are you?").fill("Ivy");
  await typing.getByRole("button", { name: "That’s me" }).click();
  await words.fill("Which harbour is it?");
  await typing.keyboard.press("Escape");
  const into = async (path, before) => {
    await app.close();
    await before?.();
    app = await startStudio({ path, port });
    await typing.goto(app.url);
    await typing.getByRole("button", { name: "Start here again" }).click();
  };
  const asksFor = async (typed) => {
    await ask();
    await expect(words).toHaveValue(typed);
    await typing.keyboard.press("Escape");
  };
  await typing.goto(
    new URL("/#view=plan&show=questions&question=Q7", app.url).href,
  );
  await typing.getByRole("link", { name: "Home", exact: true }).click();
  await into(other);
  await asksFor("");
  // Nor do its steps lead back into the first one.
  const strange = [];
  typing.on("request", (request) => {
    if (request.url().includes("Q7")) strange.push(request.url());
  });
  await typing.getByRole("link", { name: "Documents", exact: true }).click();
  for (let step = 0; step < 3; step++) {
    await typing.goBack();
    await expect(typing).toHaveURL(/#view=home$/);
  }
  assert.deepEqual(strange, []);
  await into(root);
  await asksFor("Which harbour is it?");
  // Another project put in the same place is another one.
  await into(root, async () => {
    await rm(root, { recursive: true });
    await mkdir(root);
    await initializeWorkspace(root);
  });
  await asksFor("");
  console.log(
    "Places: in any order, from another tab, in another session and in another project.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
  await rm(other, { recursive: true, force: true });
}
