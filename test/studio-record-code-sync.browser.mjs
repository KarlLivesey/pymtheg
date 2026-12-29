// SPDX-License-Identifier: MIT
// The code of a planning record followed while files change on disk: what is
// open stays, what changed is said, and what is gone is found again.
import assert from "node:assert/strict";
import { expect as baseExpect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { interceptFirst } from "./browser-intercept.ts";
import { openRecordCode } from "./browser-record-code.ts";
import { createRequirement } from "../dist/architecture/code-links.js";
import { storagePath } from "../dist/storage/local.js";
import { daemonSocketPath } from "../dist/graph/daemon-client.js";
import { existsSync } from "node:fs";
import { until } from "./until.ts";
const expect = baseExpect.configure({ timeout: 0 }),
  { root, options, app, page, closeStudio, close, linked, codeOf } =
    await openRecordCode();
try {
  // Auto-sync: an edit on disk reaches the open record's links with no click,
  // and no re-index button is offered while the index keeps itself current.
  // A machine whose watches are used up cannot show it (it syncs on demand).
  let auto;
  await until(async () => {
    auto = (
      await (
        await fetch(new URL("/api/code-index", app.url), {
          headers: { authorization: `Bearer ${app.token}` },
        })
      ).json()
    ).autoSync;
    return auto.mode !== "off";
  });
  if (/watch limit|limit on open watches/.test(auto.reason ?? ""))
    console.log(`auto-sync skipped: ${auto.reason}`);
  else {
    await page.getByRole("button", { name: "List", exact: true }).click();
    await page
      .locator(".plan-row")
      .filter({ hasText: "Total" })
      .first()
      .click();
    // The previous record can still show total as a candidate while
    // Total opens. Wait for the reader before typing in its search.
    await expect(
      page.getByRole("heading", { level: 2, name: "Total", exact: true }),
    ).toBeVisible();
    await expect(codeOf("total")).toBeVisible();
    // Nothing is said of an index that is kept current.
    await expect(linked).not.toContainText("Code index");
    await expect(
      linked.getByRole("button", { name: "Read it again" }),
    ).toHaveCount(0);
    await expect(linked).not.toContainText("code changed");
    const previewTotal = linked.getByRole("button", {
      name: "Preview source for linked total in app.ts",
    });
    // Its code is there: more of it is folded away until asked for.
    const search = linked.getByRole("textbox", { name: "Find code to link" });
    await expect(search).toBeHidden();
    await linked.getByText("Link more code", { exact: true }).click();
    await search.fill("start");
    const matches = linked.getByRole("list", { name: "Code to link" });
    await expect(matches).toContainText("start (function)");
    await matches
      .getByRole("button", { name: "Preview source for start in app.ts" })
      .click();
    const preview = matches.getByRole("region", { name: "Source" });
    await expect(preview).toContainText("return n + 1;");
    // A planning refresh replaces the hits. The same declaration stays
    // open with a fresh excerpt, but a renamed one below does not.
    const refreshed = page.waitForResponse(/\/api\/code-graph\/source\?/);
    await createRequirement({ ...options, id: "R91", title: "Another record" });
    await refreshed;
    await expect(preview).toContainText("return n + 1;");
    await previewTotal.click();
    await expect(linked.getByRole("region", { name: "Source" })).toContainText([
      "return start(1);",
      "return n + 1;",
    ]);
    // The keyboard stays where it is while the links are read again: on the
    // row's button, and below in the source itself.
    const hideTotal = linked.getByRole("button", {
      name: "Hide source for linked total in app.ts",
    });
    await expect(hideTotal).toBeFocused();
    const held = Promise.withResolvers();
    await interceptFirst(
      page,
      /\/api\/architecture\/code-links\?/,
      async (route) => {
        await held.promise;
        await route.continue();
      },
    );
    await createRequirement({ ...options, id: "R92", title: "One more" });
    await expect(linked).toContainText("Updating linked code…");
    await expect(hideTotal).toBeFocused();
    held.resolve();
    await expect(linked).not.toContainText("Updating linked code…");
    await expect(hideTotal).toBeFocused();
    const copyTotal = (line) =>
      linked.getByRole("button", { name: `Copy location (app.ts:${line})` });
    await copyTotal(2).focus();
    // The links arrive before the source: what is shown is not yet the code
    // they are about, so nothing of the row can be decided by it.
    const source = Promise.withResolvers();
    await page.route(/\/api\/code-graph\/source\?/, async (route) => {
      await source.promise;
      await route.continue();
    });
    const startFresh =
      "\nexport function startFresh(n: number) { return n + 1; }\n";
    await writeFile(
      join(root, "app.ts"),
      `${startFresh}export function total() { return startFresh(2); }\n`,
    );
    await expect(linked).toContainText("code changed");
    await expect(linked).not.toContainText("Updating linked code…");
    const stillFits = linked.getByRole("button", { name: "total still fits" });
    await expect(stillFits).toHaveAttribute("aria-disabled", "true");
    source.resolve();
    await expect(stillFits).toHaveAttribute("aria-disabled", "false");
    await expect(matches).toContainText("startFresh (function)");
    await expect(preview).toHaveCount(0);
    // The linked one stays open over every read, with the code of now.
    await expect(linked.getByRole("region", { name: "Source" })).toContainText(
      "return startFresh(2);",
    );
    await expect(copyTotal(3)).toBeFocused();
    await expect(linked).toContainText("code changed");
    // That it still fits counts also while the links are read once more, and
    // is taken back like any other change.
    const links = Promise.withResolvers();
    await page.route(/\/api\/architecture\/code-links\?/, async (route) => {
      await links.promise;
      await route.continue();
    });
    await writeFile(
      join(root, "app.ts"),
      `${startFresh}export function total() { return startFresh(2); }\n// More.\n`,
    );
    await expect(linked).toContainText("Updating linked code…");
    await stillFits.click();
    links.resolve();
    await expect(linked).not.toContainText("code changed");
    await page.getByRole("button", { name: /^Undo/ }).click();
    await expect(linked).toContainText("code changed");
    await copyTotal(3).focus();
    await expect(
      matches.getByRole("button", { name: "Link start", exact: true }),
    ).toHaveCount(0);
    // The linked code is gone, and its preview with the focus in it: first
    // the source, which leaves the focus on the row's button, then the row.
    await page.unroute(/\/api\/code-graph\/source\?/);
    await page.route(/\/api\/code-graph\/source\?/, (route) =>
      route.fulfill({ json: null }),
    );
    await createRequirement({ ...options, id: "R93", title: "And another" });
    await expect(linked).toContainText("No source is available");
    await expect(hideTotal).toBeFocused();
    await writeFile(join(root, "app.ts"), startFresh);
    await expect(linked).toContainText("not found");
    await expect(
      linked.getByRole("heading", { name: "Code", exact: true }),
    ).toBeFocused();
    // An exact selector can locate the renamed declaration from the new index.
    await linked
      .getByRole("checkbox", { name: "Use a graph selector" })
      .check();
    await search.fill("app.ts:2:18");
    await expect(matches).toContainText("startFresh (function) in app.ts:2:1");
    // It takes the place of the one that is gone, and gives it back.
    await linked.getByLabel("Link action").selectOption({ index: 1 });
    await matches
      .getByRole("button", { name: /^Replace total with startFresh/ })
      .click();
    await expect(linked).not.toContainText("not found");
    await page.getByRole("button", { name: /^Undo/ }).click();
    await expect(linked).toContainText("not found");
    // Closing Studio leaves nothing writing: the daemon it was the last
    // client of (no linger here) has released its lease and its socket.
    await closeStudio();
    assert.equal(existsSync(storagePath(root, "graphSync")), false);
    assert.equal(existsSync(daemonSocketPath(root)), false);
  }
  console.log("the code of a record follows its files: ok");
} finally {
  await close();
}
