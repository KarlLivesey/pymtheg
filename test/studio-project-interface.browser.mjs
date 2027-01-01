// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { browserEvidence } from "./browser-evidence.ts";
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";
import { editText } from "./studio-places.ts";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-caller-ui-"));
let app, browser;
try {
  const source = "flow quote(quantity: Nat) -> Bool { return quantity > 0; }";
  await writeFile(join(root, "main.pym"), source);
  await writeFile(
    join(root, "caller.pym"),
    'import "main.pym"; flow checkout() -> Bool { call quote(1) as answer; return answer; }',
  );
  app = await startStudio({ path: join(root, "main.pym") });
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(0);
  await page.goto(app.url + "&view=editor");
  await editText(page, "Edit inputs and output");
  const dialog = page.getByRole("dialog", {
    name: "Inputs and output for quote",
  });
  await dialog.getByLabel("Component name", { exact: true }).fill("price");
  await dialog
    .getByRole("button", { name: "Preview interface changes", exact: true })
    .click();
  await expect(
    dialog.getByRole("region", { name: "Interface changes" }),
  ).toContainText("checkout");
  await dialog
    .getByRole("button", { name: "Apply to editor and check", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(async () => {
      const runs = (await studio.project(app.service)).runs;
      return runs.some(
        (r) =>
          r.status === "completed" &&
          r.report?.snapshot.files.some((f) => f.text.includes("flow price")) &&
          r.report.consumers?.diagnostics.some((d) =>
            d.span.file.endsWith("/caller.pym"),
          ),
      );
    })
    .toBe(true);
  // The sentence above the text says it, and leads to them.
  await page
    .getByRole("button", { name: /found in files that use this one$/ })
    .click();
  await page.locator(".consumer-findings > summary").click();
  await page.locator(".consumer-findings [data-row*=quote]").first().click();
  await expect(page.locator(".finding-detail")).toContainText("quote");
  // Followed there, the sentence above that text tells of that file.
  await page.getByRole("button", { name: /^Go to / }).click();
  await expect(page.locator(".cm-content")).toContainText("flow checkout");
  await expect(page.locator(".results-head")).toContainText(
    "A check of main.pym found one fault here",
  );
  assert.equal(await readFile(join(root, "main.pym"), "utf8"), source);
  await page.screenshot({
    path: browserEvidence("product-audit/post-eighth/project-caller.png"),
    fullPage: true,
  });
  console.log(
    "Interface preview identifies external checkout; applying the rename displays caller errors while preserving disk source.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
