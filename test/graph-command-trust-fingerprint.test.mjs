// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import { LanguageRegistry } from "../dist/graph/registry.js";
import { SqliteGraphStore } from "../dist/graph/store.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { revokeTrust, writeLocalTrust } from "../dist/project/local-trust.js";
import { tableModule } from "./fixtures/graph-session/table-module.mjs";

test("effective trust invalidates a route-free checkpoint even without source edits", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-trust-fingerprint-"));
  try {
    await writeFile(join(root, "a.k"), "k=alpha");
    await initializeWorkspace(root, undefined, { trust: "source-only" });
    const registry = new LanguageRegistry([tableModule]);
    const run = (command, noSync = false) =>
      executeGraph(
        {
          command,
          root,
          noSync,
          ...(command === "search" ? { args: ["alpha"] } : {}),
        },
        { registry },
      );
    const checkpoint = () => {
      const store = new SqliteGraphStore(
        join(root, ".pymtheg/rebuildable/graph.sqlite"),
        undefined,
        { readOnly: true },
      );
      try {
        return store.graphCommandState();
      } finally {
        store.close();
      }
    };
    await run("index");
    assert.equal(checkpoint().settings.trust, "source-only");
    let previous = checkpoint().fingerprint;
    for (const trust of ["trusted", "source-only", "unanswered"]) {
      if (trust === "unanswered") await revokeTrust(root);
      else await writeLocalTrust(root, trust);
      const historical = await run("search", true);
      assert.equal(historical.trust, trust);
      assert.equal(historical.toolchain, undefined);
      assert.equal(historical.sync.complete, false);
      const current = await run("search");
      assert.equal(current.trust, trust);
      assert.equal(current.toolchain, undefined);
      assert.equal(current.sync.mode, "updated");
      assert.equal(current.sync.complete, true);
      assert.equal(checkpoint().settings.trust, trust);
      assert.notEqual(checkpoint().fingerprint, previous);
      previous = checkpoint().fingerprint;
      const warm = await run("search");
      assert.equal(warm.sync.mode, "unchanged");
      assert.equal(warm.sync.complete, true);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
