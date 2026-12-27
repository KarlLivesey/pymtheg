// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { startStudio } from "../dist/studio/server.js";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { interceptFirst } from "./browser-intercept.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-arch-recovery-"));
let app, browser;
try {
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1500, height: 1050 },
  });
  await page.goto(app.url + "&view=editor");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await page.getByRole("button", { name: "New record", exact: true }).click();
  await page.getByRole("button", { name: "All fields" }).click();
  const form = page.getByRole("region", { name: "Planning record" });
  await expect(form).toBeVisible();
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  // A reload stays on the screen the tab showed.
  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: "Plan", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "New record", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", {
      name: "Restore architecture draft",
      exact: true,
    }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "New record", exact: true }).click();
  await page.getByRole("button", { name: "All fields" }).click();
  const stored = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/architecture/draft") &&
      r.request().method() === "POST" &&
      r.request().postDataJSON()?.draft?.item?.title === "Unfinished idea",
  );
  await form.getByLabel("Short title").fill("Unfinished idea");
  const response = await stored;
  if (!response.ok()) throw Error(await response.text());
  await expect(
    page.getByText("Draft saved for recovery", { exact: true }),
  ).toBeVisible();
  await app.close();
  app = await startStudio({ path: root });
  await page.goto(app.url + "&view=editor");
  await expect(
    page.getByRole("heading", { level: 1, name: "Plan", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/Unsaved requirement “Unfinished idea”/),
  ).toBeVisible();
  const addRecord = page.getByRole("button", {
    name: "New record",
    exact: true,
  });
  await expect(addRecord).toBeDisabled();
  await expect(addRecord).toHaveAttribute(
    "aria-describedby",
    "planning-action-help",
  );
  await expect(page.locator("#planning-action-help")).toContainText(
    "Restore or discard",
  );
  await expect(
    page.getByText(/Use Add planning record to describe/),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "Restore architecture draft", exact: true })
    .click();
  await expect(form.getByLabel("Short title")).toHaveValue("Unfinished idea");
  await expect(form.getByLabel("What and why")).toHaveValue("");
  await form
    .getByRole("button", { name: "Save planning record", exact: true })
    .click();
  await expect(form).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("heading", { level: 1, name: "Plan", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".plan-row")).toContainText("Unfinished idea");
  await expect(
    page.getByRole("button", { name: "Restore architecture draft" }),
  ).toHaveCount(0);
  await page
    .locator(".plan-row")
    .filter({ hasText: "Unfinished idea" })
    .click();
  await page
    .getByRole("button", { name: "Edit planning record", exact: true })
    .click();
  await form.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "New record", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Restore architecture draft" }),
  ).toHaveCount(0);
  // A draft is kept per tab: a new tab is not blocked by this one's, and
  // may take it over as its own recovered draft.
  await page.getByRole("button", { name: "New record", exact: true }).click();
  await page.getByRole("button", { name: "All fields" }).click();
  const left = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/architecture/draft") &&
      r.request().method() === "POST" &&
      r.request().postDataJSON()?.draft?.item?.title === "Left in a tab",
  );
  await form.getByLabel("Short title").fill("Left in a tab");
  assert.ok((await left).ok());
  const other = await browser.newPage({
    viewport: { width: 1500, height: 1050 },
  });
  await other.goto(app.url + "&view=editor");
  await expect(
    other.getByRole("button", { name: "New record", exact: true }),
  ).toBeEnabled();
  const notice = other.getByRole("region", { name: "Draft in another tab" });
  await expect(notice).toContainText(
    "Unsaved requirement “Left in a tab” is kept for another tab",
  );
  await notice
    .getByRole("button", { name: "Take over that draft", exact: true })
    .click();
  await expect(
    other.getByText(/Unsaved requirement “Left in a tab”, started from/),
  ).toBeVisible();
  await other
    .getByRole("button", { name: "Discard recovered draft", exact: true })
    .click();
  await expect(
    other.getByRole("button", { name: "New record", exact: true }),
  ).toBeEnabled();
  await other.close();
  // Studio started while a record's file is broken: once that is repaired the
  // design loads, and nothing says any more that it does not.
  await app.close();
  const records = join(root, ".pymtheg/design/plan/records");
  const record = join(records, (await readdir(records))[0]);
  const whole = await readFile(record);
  await writeFile(record, "{ unfinished");
  app = await startStudio({ path: root });
  // The plan is shown as it was last read, and nothing can be saved. At the
  // other screen the saved draft is still on its way when the file is repaired.
  const answer = Promise.withResolvers();
  const screens = [];
  for (const late of [false, true]) {
    const screen = await browser.newPage();
    if (late)
      await interceptFirst(
        screen,
        "**/api/architecture/draft*",
        async (route) => {
          const response = await route.fetch();
          await answer.promise;
          await route.fulfill({ response });
        },
      );
    await screen.goto(app.url);
    await screen.getByRole("link", { name: "Plan", exact: true }).click();
    await expect(screen.locator(".notice.first")).toContainText(
      "You see the plan as it was last read.",
    );
    await expect(
      screen.getByRole("button", { name: "New record" }),
    ).toHaveAttribute("aria-disabled", "true");
    // Nor on the page of a record.
    await screen.locator(".plan-row").first().click();
    await expect(
      screen.getByRole("button", { name: "Edit planning record" }),
    ).toHaveAttribute("aria-disabled", "true");
    screens.push(screen);
  }
  await writeFile(record, whole);
  await expect(screens[1].locator(".notice.first")).toHaveCount(0);
  answer.resolve();
  for (const screen of screens) {
    await expect(
      screen.getByRole("button", { name: "New record" }),
    ).toBeEnabled();
    await expect(screen.locator(".notice:is(.first, .danger)")).toHaveCount(0);
  }
  console.log(
    "Architecture recovery: incomplete input persisted, restored across server restart, explicitly committed and draft cleared; drafts are per tab and another tab's can be taken over.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
