// SPDX-License-Identifier: MIT
import { addAndGoOn, connectWith } from "./browser-new-record.ts";
import { interceptFirst } from "./browser-intercept.ts";
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import { browserEvidence } from "./browser-evidence.ts";
const root = await mkdtemp(join(tmpdir(), "pym-stale-source-ui-")),
  expect = baseExpect.configure({ timeout: 0 });
let app, browser;
try {
  const file = join(root, "source.pym");
  await writeFile(file, "flow decide() -> Bool { return true; }");
  await writeFile(
    join(root, "many.pym"),
    Array.from(
      { length: 10 },
      (_, i) => `flow many_${i}() -> Bool { return true; }`,
    ).join("\n"),
  );
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  await (await addAndGoOn(page, "Keep my reviewed source")).press("Escape");
  // Where the designs cannot be read that is said; and how many there are of
  // those that are not all shown.
  await interceptFirst(
    page,
    "**/api/architecture/source-contracts?*",
    (route) => route.fulfill({ status: 500, json: { error: "Busy." } }),
  );
  const adding = await connectWith(page, "many");
  await expect(adding).toContainText("The designs could not be read");
  await adding.getByRole("textbox").fill("many_");
  await expect(adding).toContainText("8 of 10: write more of the name.");
  await expect(adding).not.toContainText("could not be read");
  await adding.getByRole("textbox").fill("decide");
  const part = adding
    .getByRole("group", { name: "Parts of designs" })
    .getByRole("button", { name: "decide", exact: true });
  await expect(part).toBeVisible();
  // It is another by the time it is chosen: that is said, nothing is kept, and
  // what is found then can be.
  await writeFile(file, "flow decide() -> Bool {\n  return true;\n}");
  await part.click();
  await expect(adding.getByRole("alert")).toContainText("Not kept:");
  await part.click();
  await expect(adding).toHaveCount(0);
  await expect(page.locator(".architecture-detail")).toContainText("decide");
  await page.screenshot({
    path: browserEvidence("product-audit/stale-source-review-recovered.png"),
    fullPage: true,
  });
  console.log(
    "A part of a design that changed before it was chosen is not kept as it was, and is as it is now.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
