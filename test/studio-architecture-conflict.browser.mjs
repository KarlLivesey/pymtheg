// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.mjs";
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
    await page.goto(app.url + "&view=editor");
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
  // Another session writes into the second tab's own draft: that tab's next
  // write is refused, and after a failed discard its local text is still
  // there to download; the other session's draft is kept.
  const slot = await studio.architectureDraft(app.service, tabs[1]);
  await studio.saveArchitectureDraft(
    app.service,
    slot.version,
    { ...slot.draft, item: { ...slot.draft.item, title: "Other session" } },
    tabs[1],
  );
  await second.getByLabel("Short title").fill("Losing writer still needs this");
  await expect(
    second.getByRole("alert").filter({ hasText: "another session" }),
  ).toBeVisible();
  await second
    .getByRole("region", { name: "Planning record" })
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  const downloaded = second.waitForEvent("download");
  await second
    .getByRole("button", { name: "Download local draft", exact: true })
    .click();
  const file = await (await downloaded).path();
  if (!file) throw Error("No local draft artifact");
  const content = JSON.parse(await readFile(file, "utf8"));
  if (content?.item?.title !== "Losing writer still needs this")
    throw Error(
      "Conflict handling lost the local draft: " + JSON.stringify(content),
    );
  const kept = await studio.architectureDraft(app.service, tabs[1]);
  if (kept.draft?.item?.title !== "Other session")
    throw Error("The refused write changed the other session's draft");
  // A new tab works on without them and is offered one to take over.
  const third = await context.newPage();
  await third.goto(app.url + "&view=editor");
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
  if (![titles[0], "Other session"].includes(restored))
    throw Error("The taken-over draft is not either tab's: " + restored);
  console.log(
    "Architecture drafts per tab: two tabs keep their own drafts; a write into a tab's draft from another session is refused with the local text downloadable after a failed discard; a new tab takes a draft over and restores it.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
