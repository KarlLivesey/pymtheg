// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-arch-navigation-"));
let app, browser, release;
try {
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
    viewport: { width: 1500, height: 1050 },
  });
  const page = await context.newPage();
  await page.goto(app.url + "&view=editor");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: "New record", exact: true }).click();
  let started;
  const ready = new Promise((r) => (started = r)),
    gate = new Promise((r) => (release = r));
  await page.route("**/api/architecture/draft", async (route) => {
    if (
      route.request().method() === "POST" &&
      route.request().postDataJSON()?.draft?.item?.title ===
        "Pending across views"
    ) {
      started();
      await gate;
    }
    await route.continue();
  });
  const persisted = page
    .waitForResponse(
      (r) =>
        r.url().endsWith("/api/architecture/draft") &&
        r.request().method() === "POST" &&
        r.request().postDataJSON()?.draft?.item?.title ===
          "Pending across views",
    )
    .catch(() => null);
  await page.getByLabel("Short title").fill("Pending across views");
  await ready;
  await page.getByRole("link", { name: "Designs", exact: true }).click();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Plan", exact: true }),
  ).toBeVisible();
  assert.equal(
    await page.getByLabel("Short title").count(),
    1,
    "Changing workspace must preserve the unfinished form while its save is held",
  );
  await expect(page.getByLabel("Short title")).toHaveValue(
    "Pending across views",
  );
  release();
  const response = await persisted;
  assert.ok(response);
  assert.equal(response.ok(), true);
  await expect(
    page.getByText("Draft saved for recovery", { exact: true }),
  ).toBeVisible();
  // The browser's Back goes to Designs and to the open form, then closes the
  // form as Cancel does: the draft is kept.
  await page.goBack();
  await expect(
    page.getByRole("heading", { level: 1, name: "Designs" }),
  ).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel("Short title")).toHaveValue(
    "Pending across views",
  );
  await page.goBack();
  await expect(page.getByLabel("Short title")).toHaveCount(0);
  await page
    .getByRole("button", { name: "Discard recovered draft", exact: true })
    .click();
  // What is shown has an address, and Back and Forward go through it.
  let revision = "";
  for (const [id, title] of [
    ["R1", "First record"],
    ["R2", "Second record"],
  ])
    revision = (
      await studio.savePlanItem(
        app.service,
        revision,
        { ...newPlanItem(id), title },
        "Plan",
        new AbortController().signal,
      )
    ).id;
  const row = (title) =>
    page.locator(".architecture-row").filter({ hasText: title });
  const opened = (name) => page.getByRole("heading", { level: 2, name });
  const steps = () => page.evaluate(() => history.length);
  await row("Second record").click();
  await expect(opened("Second record")).toBeVisible();
  await expect(page).toHaveURL(/#view=plan&record=plan:R2$/);
  await page.keyboard.press("g");
  await page.keyboard.press("h");
  await expect(
    page.getByRole("heading", { level: 1, name: "Home" }),
  ).toBeVisible();
  await page.goBack();
  await expect(opened("Second record")).toBeVisible();
  await page.goBack();
  await expect(opened("Second record")).toHaveCount(0);
  await expect(row("Second record")).toBeFocused();
  await page.goForward();
  await expect(opened("Second record")).toBeVisible();
  await page.goBack();
  await expect(opened("Second record")).toHaveCount(0);
  // A filter is part of the address, but no step of its own.
  const before = await steps();
  await page.keyboard.press("/");
  const filter = page.getByLabel("Search architecture");
  await expect(filter).toBeFocused();
  await page.keyboard.type("first g h");
  await expect(page).toHaveURL(/#view=plan&q=first\+g\+h$/);
  await filter.fill("first");
  await expect(page).toHaveURL(/#view=plan&q=first$/);
  await expect(row("Second record")).toHaveCount(0);
  assert.equal(await steps(), before);
  await page.reload();
  await expect(filter).toHaveValue("first");
  await expect(row("First record")).toBeVisible();
  // Addresses from before there were places lead to the right one.
  const shown = async (hash, seen) => {
    await page.evaluate((to) => {
      location.hash = to;
    }, hash);
    await expect(seen).toBeVisible();
  };
  await shown(
    "view=design-graph",
    page.getByRole("region", { name: "Design graph", exact: true }),
  );
  await shown(
    "view=code-graph",
    page.getByRole("region", { name: "Code graph", exact: true }),
  );
  await shown(
    "view=overview",
    page.getByRole("heading", { level: 1, name: "Home" }),
  );
  await shown("view=architecture&record=plan:R1", opened("First record"));
  // A link opens its record in a new tab; the session token stays out of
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
  console.log(
    "Architecture navigation: unfinished form and pending save survive editor/planner switches using a held request handshake; Back, Forward, addresses, filter and keys.",
  );
} finally {
  release?.();
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
