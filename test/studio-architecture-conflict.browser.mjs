// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.mjs";
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as studio from "../dist/studio/service.js";
const expect = baseExpect.configure({ timeout: 0 }),
  root = await mkdtemp(join(tmpdir(), "pym-arch-conflict-"));
let app, browser;
try {
  app = await startStudio({ path: root });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const context = await browser.newContext({
      viewport: { width: 1500, height: 1050 },
    }),
    first = await context.newPage(),
    second = await context.newPage();
  for (const page of [first, second]) {
    await page.goto(app.url);
    await page
      .getByRole("button", { name: "Architecture", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Add planning record", exact: true }),
    ).toBeEnabled();
  }
  // Each tab keeps its own recovery draft: two tabs editing at once never
  // block each other, and the server keeps both drafts.
  const draft = async (page, title) => {
    await page
      .getByRole("button", { name: "Add planning record", exact: true })
      .click();
    const saved = page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/architecture/draft") &&
        r.request().method() === "POST" &&
        r.request().postDataJSON()?.draft?.item?.title === title,
    );
    await page.getByLabel("Short title").fill(title);
    if (!(await saved).ok()) throw Error(`The draft "${title}" was refused`);
    return page.evaluate(() => sessionStorage.getItem("pymtheg.draftTab"));
  };
  const titles = ["First writer", "Second writer"];
  const tabs = [await draft(first, titles[0]), await draft(second, titles[1])];
  if (!tabs[0] || tabs[0] === tabs[1]) throw Error("Tabs share a draft key");
  for (const [i, tab] of tabs.entries()) {
    const stored = await studio.architectureDraft(app.service, tab);
    if (stored.draft?.kind !== "plan" || stored.draft.item.title !== titles[i])
      throw Error(
        `Tab ${i + 1}'s draft was not kept: ${JSON.stringify(stored)}`,
      );
  }
  // A new tab works on without them and is offered one to take over.
  const third = await context.newPage();
  await third.goto(app.url);
  await third
    .getByRole("button", { name: "Architecture", exact: true })
    .click();
  const offer = third.getByRole("region", { name: "Draft in another tab" });
  await offer
    .getByRole("button", { name: "Take over that draft", exact: true })
    .click();
  await third
    .getByRole("button", { name: "Restore architecture draft", exact: true })
    .click();
  const restored = await third.getByLabel("Short title").inputValue();
  if (!titles.includes(restored))
    throw Error("The taken-over draft is not either tab's: " + restored);
  console.log(
    "Architecture drafts per tab: two tabs keep their own drafts without conflict; a new tab takes one over and restores it.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
