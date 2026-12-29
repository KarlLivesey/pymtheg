// SPDX-License-Identifier: MIT
// What the journeys of a record's code begin with: two records in a version,
// each linked with its code, open in a Studio that follows the files.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupProject } from "../dist/project/setup.js";
import { startStudio } from "../dist/studio/server.js";
import {
  createCodeLinks,
  createRequirement,
} from "../dist/architecture/code-links.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { browserExecutable, browserType } from "./browser-launch.ts";

export async function openRecordCode() {
  const root = await mkdtemp(join(tmpdir(), "pym-record-code-ui-"));
  let app: Awaited<ReturnType<typeof startStudio>> | undefined,
    browser:
      | Awaited<ReturnType<ReturnType<typeof browserType>["launch"]>>
      | undefined;
  /** A journey can close it itself, and see what that leaves. */
  const closeStudio = async () => {
    const open = app;
    app = undefined;
    await open?.close();
  };
  const close = async () => {
    await browser?.close();
    await closeStudio();
    await rm(root, { recursive: true, force: true });
  };
  try {
    await setupProject(
      root,
      "Code of a record UI",
      false,
      new AbortController().signal,
      { trust: "source-only" },
    );
    await writeFile(
      join(root, "app.ts"),
      "export function start(n: number) { return n + 1; }\nexport function total() { return start(1); }\n",
    );
    const options = { root },
      setUp = { root, source: "Set up in the test" };
    await createRequirement({ ...setUp, id: "R1", title: "Start" });
    await createRequirement({ ...setUp, id: "R2", title: "Total" });
    await createCodeLinks({
      ...options,
      links: [
        { record: "R1", selector: "start" },
        { record: "R2", selector: "total" },
      ],
    });
    await changePlanVersion({
      ...setUp,
      action: "start",
      id: "v1",
      items: [{ item: "R1", group: "core" }, { item: "R2" }],
    });
    // Auto-sync keeps the code index current (its daemon leaves with Studio).
    process.env.PYMTHEG_AUTO_SYNC = "1";
    process.env.PYMTHEG_GRAPH_DAEMON_LINGER_MS = "0";
    const studio = await startStudio({ path: root, autoSync: true });
    app = studio;
    browser = await browserType().launch({
      headless: true,
      executablePath: browserExecutable(),
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    await page.goto(studio.url + "&view=plan");
    const linked = page.getByRole("region", { name: "Code", exact: true });
    return {
      root,
      options,
      app: studio,
      page,
      closeStudio,
      close,
      linked,
      /** Its line, by the name that shows its source. */
      codeOf: (name: string) =>
        linked.getByRole("button", {
          name: new RegExp(`source for linked ${name} in`),
        }),
    };
  } catch (error) {
    await close();
    throw error;
  }
}
