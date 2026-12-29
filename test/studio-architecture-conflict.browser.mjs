// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { startStudio } from "../dist/studio/server.js";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { draftInForm } from "./browser-new-record.ts";
import { openList } from "./studio-places.ts";
import assert from "node:assert/strict";
import { withDesignLock } from "../dist/architecture/design-lock.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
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
    page.setDefaultTimeout(0);
    await page.goto(app.url + "&view=editor");
    await page.getByRole("link", { name: "Plan", exact: true }).click();
    await expect(
      page.getByRole("button", {
        name: /^(New record|Write the first record)$/,
      }),
    ).toBeEnabled();
  }
  // Each tab keeps its own recovery draft: two tabs editing at once never
  // block each other, and the server keeps both drafts.
  const draft = async (page, title) => {
    await draftInForm(page, app.service, "", { kind: "module" });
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
  await openList(second);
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
  await third.getByRole("link", { name: "Plan", exact: true }).click();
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
  // Two records changed here, before their files could be written, and in the
  // files: a person chooses for each, and what fits together is offered whole.
  const change = (action, items) =>
    changePlanVersion({ root, source: "Test", id: "v1", action, items });
  const records = [
    { item: "R1", title: "Sign in with a password", kind: "requirement" },
    {
      item: "R2",
      title: "Send a summary",
      kind: "requirement",
      note: "Daily.",
    },
  ];
  await change("start", records);
  const folder = join(root, ".pymtheg/design/plan/records");
  await chmod(folder, 0o500);
  await assert.rejects(
    change("plan", [
      { item: "R1", title: "Sign in with a passkey" },
      { item: "R2", title: "Send a letter" },
      { item: "R3", title: "Pay by card" },
    ]),
    { code: "EACCES" },
  );
  const inFile = async (id, from, to) => {
    const path = join(folder, id + ".json"),
      text = await readFile(path, "utf8");
    assert.ok(text.includes(from), text);
    const edited = text.replace(from, to);
    await writeFile(path, edited);
    return edited;
  };
  // Studio tries again and again to finish that write: not in between.
  await withDesignLock(root, async () => {
    const another = await inFile("R1", "a password", "a key");
    await inFile("R2", "Daily.", "Weekly.");
    await chmod(folder, 0o700);
    await writeFile(
      join(folder, "R3.json"),
      another.replace('"id": "R1"', '"id": "R3"'),
    );
  });
  await third.goto(app.url + "&view=home");
  await third.reload();
  await third.getByRole("button", { name: "Look at both" }).click();
  const asked = third.getByRole("dialog");
  // One question at a time; none is answered beforehand.
  const next = asked.getByRole("button", { name: "Next" });
  await expect(asked).toContainText("Question 1 of 3");
  await expect(next).toHaveAttribute("aria-disabled", "true");
  await expect(asked).toContainText("Two new records are called R3");
  await asked
    .getByRole("radio", {
      name: /^Keep both: “Pay by card” becomes R4, “.*” stays R3/,
    })
    .check();
  await next.press("Enter");
  await expect(
    asked.getByRole("radio", { name: "Keep both changes" }),
  ).toHaveCount(0);
  await asked.getByRole("radio", { name: /^Saved here/ }).check();
  await next.press("Enter");
  await expect(asked).toContainText("Question 3 of 3");
  await asked.getByRole("radio", { name: /^Keep both changes/ }).check();
  await next.press("Enter");
  await expect(asked.getByRole("listitem")).toHaveText([
    /R3.*Both: “Pay by card” becomes R4/,
    /^R1 .*Saved here/,
    /^R2 .*Both changes/,
  ]);
  await asked.getByRole("button", { name: "Keep these" }).press("Enter");
  await expect(asked).toHaveCount(0);
  await expect(third.locator("main")).toBeFocused();
  await expect(third.getByRole("button", { name: "Look at both" })).toHaveCount(
    0,
  );
  assert.match(await readFile(join(folder, "R1.json"), "utf8"), /a passkey/);
  assert.match(await readFile(join(folder, "R4.json"), "utf8"), /Pay by card/);
  assert.match(
    await readFile(join(folder, "R2.json"), "utf8"),
    /a letter[^]*Weekly\./,
  );
  console.log(
    "Architecture drafts per tab: two tabs keep their own drafts; a write into a tab's draft from another session is refused with the local text downloadable after a failed discard; a new tab takes a draft over and restores it.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
