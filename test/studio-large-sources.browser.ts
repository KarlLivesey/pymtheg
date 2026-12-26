// SPDX-License-Identifier: MIT
import { browserExecutable, browserType } from "./browser-launch.ts";
import { expect as baseExpect } from "@playwright/test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";
const expect = baseExpect.configure({ timeout: 0 });
const root = await mkdtemp(join(tmpdir(), "pym-large-sources-ui-"));
let app, browser;
try {
  await writeFile(
    join(root, "main.pym"),
    "flow healthy() -> Bool { return true; }",
  );
  await writeFile(
    join(root, "unrelated.pym"),
    "flow broken() -> Bool { return 1; }",
  );
  await writeFile(join(root, "latin1.pym"), Buffer.from([255, 254]));
  for (let i = 0; i < 260; i++) {
    // The deferred file's exact path also matches an earlier search result.
    const name = i === 0 ? "copy-large8.pym" : `file${i}.pym`;
    await writeFile(join(root, name), `flow f${i}() -> Unit {}`);
  }
  const comment = ("//" + "x".repeat(120) + "\n").repeat(8500);
  for (let i = 0; i < 9; i++)
    await writeFile(
      join(root, `large${i}.pym`),
      comment + `flow lazy${i}() -> Bool {return true;}`,
    );
  app = await startStudio({ path: join(root, "main.pym") });
  const { service } = app;
  browser = await browserType().launch({
    headless: true,
    executablePath: browserExecutable(),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(0);
  page.on("response", async (response) => {
    if (response.status() >= 400)
      console.error(response.url(), response.status(), await response.text());
  });
  page.on("pageerror", (error) => console.error("PAGE ERROR", String(error)));
  console.log("Opening large workspace");
  await page.goto(app.url + "&view=editor");
  await expect(page.locator(".where")).toContainText("main.pym");
  await expect(page.locator(".app-shell")).toHaveAttribute(
    "data-connected",
    "true",
  );
  await expect
    .poll(async () => service.runs.some((r) => r.status === "completed"))
    .toBe(true);
  console.log("Initial scoped check completed");
  const initial = service.runs.find((r) => r.status === "completed");
  assert.ok(initial?.report);
  assert.equal(
    initial.report.diagnostics.filter((d) => d.severity === "error").length,
    0,
  );
  assert.equal(initial.report.snapshot.files.length, 1);
  const search = page.getByLabel("Find design files", { exact: true });
  const more = page.getByRole("button", {
    name: "Show 200 more files",
    exact: true,
  });
  await expect(more).toBeVisible();
  await expect(
    page.getByRole("button", { name: "main.pym", exact: true }),
  ).toHaveAttribute("aria-current", "true");
  await search.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.press("Tab");
  await expect(more).toBeFocused();
  await expect(page.locator(".workspace-name")).toContainText(
    "271 design files",
  );
  const lazy = (await studio.project(service)).files
    .filter((f) => f.loaded === false)
    .at(-1);
  assert.ok(lazy);
  await search.fill(lazy.path);
  await expect(page.locator(".file-row")).toHaveCount(2);
  await search.press("Enter");
  await expect(page.locator(".where")).toContainText(lazy.path);
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await expect(page.locator(".cm-content")).toContainText("flow lazy");
  await expect
    .poll(async () =>
      service.runs.some(
        (r) => r.request.file === lazy.path && r.status === "completed",
      ),
    )
    .toBe(true);
  const loaded = service.runs.find(
    (r) => r.request.file === lazy.path && r.status === "completed",
  );
  assert.ok(loaded?.report);
  const [source] = loaded.report.snapshot.files;
  assert.ok(source);
  assert.equal(
    source.text.length,
    comment.length + "flow lazy8() -> Bool {return true;}".length,
  );
  assert.equal(
    loaded.request.buffers[lazy.path],
    undefined,
    "Opening an unchanged lazy source never sends an empty overlay",
  );
  // The list does not tell its text: asked for by name, it is read.
  await writeFile(join(root, lazy.path), "flow outside() -> Unit {}");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Read again/ }).click();
  await expect(page.locator(".cm-content")).toContainText("flow outside");
  console.log(
    "271-file workspace opens connected, isolates unrelated failures, pages its files, and loads a deferred source without an empty overlay.",
  );
} finally {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
