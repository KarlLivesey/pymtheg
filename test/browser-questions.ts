// SPDX-License-Identifier: MIT
// What the journeys of questions begin with: a project with two records to ask
// about, one of them part of the other, open in Studio.
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { askQuestion } from "../dist/architecture/questions-change.js";
import { browserExecutable, browserType } from "./browser-launch.ts";

export const claude = { name: "Claude", is: "agent" } as const,
  sam = { name: "Sam", is: "person" } as const,
  source = "Asked in the test";

export async function openQuestions() {
  const root = await mkdtemp(join(tmpdir(), "pym-questions-ui-"));
  let app: Awaited<ReturnType<typeof startStudio>> | undefined,
    browser:
      | Awaited<ReturnType<ReturnType<typeof browserType>["launch"]>>
      | undefined;
  const close = async () => {
    await browser?.close();
    await app?.close();
    await rm(root, { recursive: true, force: true });
  };
  try {
    app = await startStudio({ path: root });
    let revision = "";
    for (const fields of [
      {
        title: "Keep accepted writes",
        owner: "storage",
        status: "accepted",
        detail: "A power failure must not discard an acknowledged write.",
        acceptance: "Restart and read the same value.",
      },
      {
        title: "Cart store",
        kind: "data-store",
        owner: "storage",
        parent: "plan:R1",
        location: { path: "src/cart.ts" },
        links: [{ kind: "calls", target: "plan:R1" }],
      },
    ])
      ({ id: revision } = await studio.savePlanItem(
        app.service,
        revision,
        { ...newPlanItem(""), ...fields },
        `Add: ${fields.title}`,
        new AbortController().signal,
        undefined,
        "Set up in the test",
      ));
    browser = await browserType().launch({
      headless: true,
      executablePath: browserExecutable(),
    });
    const context = await browser.newContext({
      viewport: { width: 1500, height: 1050 },
    });
    return { root, app, page: await context.newPage(), close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Claude asks; whoever it is for, if anyone, is in `more`. */
export const askedIn =
  (root: string) =>
  (title: string, more: object = {}) =>
    askQuestion({
      root,
      source,
      by: claude,
      ask: { title, situation: "", ...more },
    });
