// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStudio } from "../dist/studio/server.js";
import { editAs } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
let browser;
try {
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  for (const mode of [
    "edit-after-save",
    "edit-before-save",
    "operation-form",
    "typing-during-save",
  ]) {
    const root = await mkdtemp(join(tmpdir(), "pym-two-tabs-"));
    const source =
      "op reserve(n: Nat) -> Nat requires n >= 0 cost calls exact n + 1 atomic;\nflow caller(k: Nat) -> Unit { call reserve(k) as value; return unit; }\n";
    let app, context;
    try {
      await writeFile(join(root, "main.pym"), source);
      app = await startStudio({ path: root });
      context = await browser.newContext({
        viewport: { width: 1440, height: 1100 },
      });
      const A = await context.newPage(),
        B = await context.newPage();
      if (mode === "edit-before-save")
        await B.addInitScript(() => {
          const fetch = window.fetch;
          const drop = new AbortController();
          const retry = Promise.withResolvers();
          const resume = Promise.withResolvers();
          window.retryStarted = retry.promise;
          window.resumeStream = resume.resolve;
          window.addEventListener("drop-stream", () => drop.abort());
          window.fetch = (url, init) => {
            if (url !== "/api/events") return fetch(url, init);
            // Hold the retry before opening the long-lived network request.
            if (drop.signal.aborted) {
              retry.resolve();
              return resume.promise.then(() => fetch(url, init));
            }
            return fetch(url, {
              ...init,
              signal: AbortSignal.any([init.signal, drop.signal]),
            });
          };
        });
      for (const page of [A, B]) {
        page.setDefaultTimeout(0);
        page.on("pageerror", (e) => console.error("pageerror", String(e)));
        await page.goto(app.url + "&view=editor");
        await expect(page.locator(".app-shell")).toHaveAttribute(
          "data-connected",
          "true",
        );
        await expect(page.locator(".statusbar")).toContainText("completed");
      }
      console.log(mode + ": both pages ready");
      async function replace(page, text) {
        await page.locator(".cm-content").press("ControlOrMeta+a");
        await page.keyboard.insertText(text);
      }
      async function save(page) {
        const response = page.waitForResponse((r) =>
          r.url().endsWith("/api/save"),
        );
        await page.keyboard.press("ControlOrMeta+s");
        return response;
      }
      async function operation(page) {
        await editAs(page, "Blocks");
        const blocks = page.getByLabel("Visual block editor", { exact: true });
        await expect(blocks.getByRole("status")).toContainText("Blocks match");
        await blocks
          .locator(".visual-definition")
          .filter({ hasText: "reserve" })
          .locator("summary")
          .first()
          .click();
        await blocks
          .getByRole("button", {
            name: "Edit operation rules and work",
            exact: true,
          })
          .click();
        const dialog = page.getByRole("dialog", {
          name: "Edit operation contract",
          exact: true,
        });
        await expect(
          dialog.getByLabel("Work 1 count", { exact: true }),
        ).toHaveValue("n + 1");
        return dialog;
      }
      if (mode === "typing-during-save") {
        const firstText = source + "// first edit\n";
        const newerText = firstText + "// typed during save\n";
        await replace(A, firstText);
        let release, written;
        const releaseResponse = new Promise((resolve) => {
          release = resolve;
        });
        const serverWrote = new Promise((resolve) => {
          written = resolve;
        });
        await A.route("**/api/save", async (route) => {
          const response = await route.fetch();
          written();
          await releaseResponse;
          await route.fulfill({ response });
        });
        const firstResponse = A.waitForResponse((r) =>
          r.url().endsWith("/api/save"),
        );
        await A.getByRole("button", { name: "Save", exact: true }).click();
        await serverWrote;
        assert.equal(await readFile(join(root, "main.pym"), "utf8"), firstText);
        await replace(A, newerText);
        release();
        assert.equal((await firstResponse).status(), 200);
        await A.unroute("**/api/save");
        await expect(A.locator(".cm-content")).toContainText(
          "typed during save",
        );
        assert.equal((await save(A)).status(), 200);
        console.log(mode + ": A saved");
        assert.equal(await readFile(join(root, "main.pym"), "utf8"), newerText);
        console.log(
          "typing-during-save: owned acknowledgement advances base without losing newer typing",
        );
        continue;
      }
      let form;
      if (mode === "operation-form") form = await operation(B);
      if (mode === "edit-before-save") {
        await replace(B, source + "// B pending\n");
        await expect(B.locator(".cm-content")).toContainText("B pending");
        // Wait for the automatic retry before switching to A. Keep B offline
        // until the new contents are on disk.
        await B.evaluate(() => window.dispatchEvent(new Event("drop-stream")));
        await expect(B.locator(".connection")).toHaveText("Offline");
        await expect(
          B.getByRole("button", { name: "Retry now" }),
        ).toBeVisible();
        await B.evaluate(() => window.retryStarted);
        console.log(mode + ": B draft ready, reconnect held");
      }
      const aText =
        mode === "operation-form"
          ? source.replace("n + 1", "n + 5")
          : source + "// A saved\n";
      await replace(A, aText);
      assert.equal((await save(A)).status(), 200);
      console.log(mode + ": A saved");
      assert.equal(await readFile(join(root, "main.pym"), "utf8"), aText);
      if (mode === "edit-before-save") {
        await B.evaluate(() => window.resumeStream());
        console.log(mode + ": B retry released");
        await expect(B.locator(".connection")).toHaveCount(0);
        console.log(mode + ": B reconnected");
        await expect(B.locator(".cm-content")).toContainText("B pending");
      }
      if (mode === "edit-after-save") {
        // Untouched B offers to compare: its file event was applied.
        await expect(
          B.locator(".where").getByRole("button", { name: "Compare…" }),
        ).toBeEnabled();
        await replace(B, source + "// B pending\n");
      } else {
        await expect(
          B.getByText(
            "main.pym changed on disk. Nothing was overwritten: the text here is kept.",
            { exact: true },
          ),
        ).toBeVisible();
      }
      if (form) {
        await form.getByLabel("Work 1 count", { exact: true }).fill("n + 9");
        await form
          .getByRole("button", {
            name: "Preview operation changes",
            exact: true,
          })
          .click();
        await form
          .getByRole("button", {
            name: "Apply operation changes and check",
            exact: true,
          })
          .click();
        await expect(form).toHaveCount(0);
      }
      console.log(mode + ": B prepared; expecting save conflict");
      const refused = await save(B);
      console.log(mode + ": B save returned " + refused.status());
      assert.equal(
        refused.status(),
        409,
        mode + ": stale save must be refused",
      );
      assert.equal(await readFile(join(root, "main.pym"), "utf8"), aText);
      const conflict = B.getByRole("dialog", {
        name: "This file changed on disk",
        exact: true,
      });
      await expect(conflict).toBeVisible();
      await conflict
        .getByText("Compare unsaved editor version", { exact: true })
        .click();
      await expect(conflict).toContainText(
        mode === "operation-form" ? "n + 9" : "B pending",
      );
      await conflict
        .getByRole("button", { name: "Keep my buffer", exact: true })
        .click();
      assert.equal(await readFile(join(root, "main.pym"), "utf8"), aText);
      // A takes it back: the file is what B began with, and B can save.
      const top = B.locator(".where");
      await expect(top.getByRole("button", { name: "Compare…" })).toBeVisible();
      await replace(A, source);
      assert.equal((await save(A)).status(), 200);
      await expect(
        top.getByRole("button", { name: "Save", exact: true }),
      ).toBeVisible();
      console.log(
        mode +
          ": latest save preserved, stale buffer retained, 409 and explicit comparison shown",
      );
    } finally {
      await Promise.allSettled([context?.close(), app?.close()]);
      await rm(root, { recursive: true, force: true });
    }
  }
} finally {
  await browser?.close().catch(() => {});
}
