// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  closeArchitectureStore,
  openArchitectureStore,
  saveStoreCheckpoint,
} from "../dist/architecture/store.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
test("evidence reviewed at earlier revisions is stale only where its target changed", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-evidence-retention-test-"));
  let store, app;
  try {
    store = await openArchitectureStore(root);
    const baselineCount = 3;
    const types = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [
        "T" + i,
        { number: i + 1, fields: "" },
      ]),
    );
    const api = {
      path: "api.json",
      text: JSON.stringify({ functions: [], types }),
    };
    const revisions = [];
    for (let i = 0; i < baselineCount; i++)
      revisions.push(
        (
          await saveStoreCheckpoint(store, "Baseline " + i, "test", [
            api,
            { path: "note.md", text: "Version " + i },
          ])
        ).id,
      );
    const items = revisions.map((id, i) => ({
      ...newPlanItem("R" + i),
      title: "Review " + i,
      status: "reviewed",
      acceptance: "Keep type",
      evidence: "Type was reviewed",
      evidenceRevision: id,
      links: [{ kind: "supports", target: "type:" + (i + 1) }],
    }));
    const changed = structuredClone(types);
    changed.T1.fields = { changed: "Bool" };
    const current = await saveStoreCheckpoint(
      store,
      "Reviewed targets",
      "test",
      [
        {
          path: "api.json",
          text: JSON.stringify({ functions: [], types: changed }),
        },
        {
          path: "plan.json",
          text: JSON.stringify({ schema: "pymtheg.plan/v1", items }),
        },
      ],
    );
    closeArchitectureStore(store);
    store = null;
    app = studio.createStudioService(root);
    const work = await queries.architectureWork(
      app.architecture,
      app.sources,
      current.id,
    );
    assert.deepEqual(
      work.map(({ id, kind }) => ({ id, kind })),
      [{ id: "plan:R1", kind: "stale-evidence" }],
    );
  } finally {
    if (store) closeArchitectureStore(store);
    await (app && studio.close(app));
    await rm(root, { recursive: true, force: true });
  }
});
