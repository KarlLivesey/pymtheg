// SPDX-License-Identifier: MIT
// A new record is one line above the list: where it goes, what is like it, what
// comes of a refusal and of an answer that is lost, and how it is taken back.
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { draftInForm } from "./browser-new-record.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setupProject } from "../dist/project/setup.js";
import { startStudio } from "../dist/studio/server.js";
import { createRequirement } from "../dist/architecture/code-links.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { removePlanRecord } from "../dist/architecture/plan-remove.js";
import { interceptFirst } from "./browser-intercept.ts";

const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-new-record-ui-"));
let app, browser;
try {
  await setupProject(
    root,
    "New record UI",
    false,
    new AbortController().signal,
    { trust: "source-only" },
  );
  const options = { root };
  await createRequirement({ ...options, id: "R1", title: "Start" });
  await createRequirement({ ...options, id: "R3", title: "Refund" });
  await changePlanVersion({
    ...options,
    action: "start",
    id: "v2",
    items: [{ item: "R1", group: "core" }, { item: "R3" }],
  });
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  await page.goto(app.url + "&view=plan");
  // A new record is one line: what is like it is told, Enter puts it into the
  // open version and leaves the line for the next, and it can be taken back.
  await page.getByRole("button", { name: "New record", exact: true }).click();
  const newLine = page.getByRole("region", { name: "New record" }),
    calledIt = newLine.getByLabel("What it is called");
  await calledIt.fill("Send a refund at once");
  await expect(newLine.getByRole("list", { name: "Looks like" })).toHaveText(
    /Refund.*R3/,
  );
  const added = page
    .locator(".plan-row")
    .filter({ hasText: "Send a refund at once" });
  // Refused by its version nothing of it is saved, and a second Enter does
  // not add it twice.
  await interceptFirst(page, "**/api/architecture/plan", (route) => {
    const sent = route.request().postDataJSON();
    return route.continue({
      postData: { ...sent, into: { ...sent.into, version: "gone" } },
    });
  });
  await calledIt.press("Enter");
  await expect(newLine.getByRole("alert")).toContainText(
    "Not added: Version gone is no longer the open version",
  );
  await expect(calledIt).toHaveValue("Send a refund at once");
  await expect(added).toHaveCount(0);
  await calledIt.press("Enter");
  await expect(added).toHaveCount(1);
  await expect(added).toContainText("to build");
  await expect(calledIt).toHaveValue("");
  await expect(calledIt).toBeFocused();
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(added).toHaveCount(0);
  // What is only begun is there again.
  await calledIt.fill("Half a thought");
  await calledIt.press("Escape");
  await expect(newLine).toHaveCount(0);
  await page.getByRole("button", { name: "New record", exact: true }).click();
  await expect(calledIt).toHaveValue("Half a thought");
  await calledIt.press("Escape");
  // From the search it goes where the open record is, and Enter waits until
  // that is known. What was begun before comes back after it.
  const rowOf = (hasText) => page.locator(".plan-row").filter({ hasText });
  await rowOf("Start").first().click();
  const versionRead = Promise.withResolvers();
  await interceptFirst(page, "**/api/plan-versions/open", async (route) => {
    await versionRead.promise;
    await route.fallback();
  });
  await page.keyboard.press("Control+k");
  await page
    .getByRole("combobox", { name: "Search everything" })
    .fill("Keep the letters");
  await page.getByRole("option", { name: /^New record/ }).click();
  await expect(calledIt).toHaveValue("Keep the letters");
  await expect(newLine).toContainText("Begun before: Half a thought");
  await calledIt.press("Enter");
  await expect(newLine.getByRole("button", { name: "Adding…" })).toBeVisible();
  await expect(rowOf("Keep the letters")).toHaveCount(0);
  versionRead.resolve();
  await expect(rowOf("Keep the letters")).toHaveCount(1);
  await expect(page.locator(".architecture-detail")).toContainText(
    /Keep the letters[^]*Group\s*core/,
  );
  await expect(calledIt).toHaveValue("Half a thought");
  // Saved, but its answer was lost: a second Enter asks what became of it.
  await interceptFirst(page, "**/api/architecture/plan", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await calledIt.press("Enter");
  await expect(newLine.getByRole("alert")).toContainText(
    "Not known whether it was added",
  );
  await calledIt.press("Escape");
  await page.getByRole("button", { name: "New record", exact: true }).click();
  await calledIt.press("Enter");
  await expect(calledIt).toHaveValue("");
  await expect(rowOf("Half a thought")).toHaveCount(1);
  // What someone else has changed since is not taken back.
  const idOf = async (text) =>
    /R\d+/.exec(await rowOf(text).first().innerText())[0];
  const others = [await idOf("Half a thought"), await idOf("Keep the letters")];
  await changePlanVersion({
    ...options,
    action: "plan",
    items: [{ item: others[0], title: "Half a thought, thought on" }],
  });
  await expect(rowOf("thought on")).toHaveCount(1);
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(page.getByText(`${others[0]} changed since`)).toBeVisible();
  await expect(rowOf("thought on")).toHaveCount(1);
  // Add and go on: it goes where the line says, and one writes on at its page.
  await calledIt.fill("Say it in full");
  await newLine.getByLabel("Group").fill("later");
  await newLine.getByRole("button", { name: "Add and go on" }).click();
  const whatItIs = page.getByRole("textbox", {
    name: "what it is",
    exact: true,
  });
  await expect(whatItIs).toBeFocused();
  await whatItIs.fill("All that is to say of it.");
  await whatItIs.press("Enter");
  await expect(page.locator(".architecture-detail")).toContainText(
    /Say it in full[^]*All that is to say of it\.[^]*Group\s*later/,
  );
  others.push(await idOf("Say it in full"));
  // Its group is changed there. The answer is lost, and somebody else changes it
  // before one has heard: it was kept, and Undo leaves theirs alone.
  const inFullId = others.at(-1),
    itsPage = page.locator(".architecture-detail"),
    groupHere = itsPage.locator('[data-field="group"]');
  await interceptFirst(page, "**/api/plan-versions", async (route) => {
    await route.fetch();
    // The page has read theirs by the time of the answer.
    const theirs = page.waitForResponse(
      async (response) =>
        response.url().includes("/api/architecture/record-in-version?") &&
        (await response.json()).place?.group === "theirs",
    );
    await changePlanVersion({
      root,
      source: "Test",
      action: "plan",
      items: [{ item: inFullId, group: "theirs" }],
    });
    await theirs;
    await route.abort();
  });
  await groupHere.getByRole("button", { name: "Change group" }).click();
  await itsPage.getByLabel("group", { exact: true }).fill("soon");
  await page.keyboard.press("Enter");
  await expect(page.getByText(/^Changed the group of /)).toBeVisible();
  await expect(groupHere).toContainText("theirs");
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect(page.getByText(/^Not taken back: /)).toBeVisible();
  await expect(groupHere).toContainText("theirs");
  // Also where somebody puts back just what stood there before one's own.
  await groupHere.getByRole("button", { name: "Change group" }).click();
  await itsPage.getByLabel("group", { exact: true }).fill("mine");
  await page.keyboard.press("Enter");
  await expect(page.getByText(/^Changed the group of /)).toBeVisible();
  for (const group of ["others", "theirs"]) {
    await changePlanVersion({
      root,
      source: "Test",
      action: "plan",
      items: [{ item: inFullId, group }],
    });
    await expect(groupHere).toContainText(group);
  }
  // A new record of a draft that came back: the draft holds what an earlier
  // release knows, which refuses any other. Where it goes is there again all
  // the same.
  const draftSent = (title) =>
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/architecture/draft") &&
        r.request().postDataJSON()?.draft?.item?.title === title,
    );
  const shapeOf = async (sent) =>
    Object.keys((await sent).request().postDataJSON().draft).sort();
  const inFull = await draftInForm(page, app.service, "", {
      title: "Say it in the form",
    }),
    titleInFull = inFull.getByLabel("Short title"),
    restore = page.getByRole("button", { name: "Go on with it" });
  await expect(inFull.getByLabel("Version")).toHaveValue("open");
  const sent = draftSent("Say it in the form, all");
  await inFull.getByLabel("Group").fill("last");
  await titleInFull.fill("Say it in the form, all");
  assert.deepEqual(await shapeOf(sent), ["baseRevision", "item", "kind"]);
  await page.reload();
  await restore.click();
  await expect(inFull.getByLabel("Group")).toHaveValue("last");
  await inFull.getByRole("button", { name: "Save planning record" }).click();
  await expect(page.locator(".architecture-detail")).toContainText(
    /Say it in the form, all[^]*Group\s*last/,
  );
  others.push(await idOf("Say it in the form"));
  // The second press of a double click meets nothing else on a phone.
  await page.goto(app.url + "&view=plan");
  await page.getByRole("button", { name: "New record", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 800 });
  await calledIt.fill("Pressed twice");
  await interceptFirst(page, "**/api/architecture/plan", (route) =>
    route.fulfill({ status: 400, json: { error: "Not now" } }),
  );
  await newLine.getByRole("button", { name: "Add and go on" }).dblclick();
  await expect(newLine.getByRole("alert")).toContainText("Not now");
  await expect(calledIt).toHaveValue("Pressed twice");
  await calledIt.fill("");
  await newLine.getByRole("button", { name: "Close" }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  for (const item of others) await removePlanRecord({ ...options, item });
  await expect(rowOf("thought on")).toHaveCount(0);
  console.log("a new record: ok");
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
