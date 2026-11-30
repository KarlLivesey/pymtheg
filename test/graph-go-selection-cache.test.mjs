// SPDX-License-Identifier: MIT
// C-73: selector memo eviction is a storage bound, never a semantic budget.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  LanguageRegistry,
  SqliteGraphStore,
  indexProject,
} from "../dist/graph/index.js";
import go from "../dist/graph/languages/go/index.js";
import { lookupProbe } from "../dist/graph/languages/go/resolve.js";
import { graphWork, resetGraphWork } from "../dist/graph/work.js";
import { compareRows, storeRows } from "../scripts/reindex/dump.mjs";

test("selector cache eviction preserves all rows across structural scans, edits and warm indexes", async () => {
  const base = mkdtempSync(join(tmpdir(), "go-selection-cache-"));
  const root = join(base, "tree");
  mkdirSync(root);
  writeFileSync(join(root, "go.mod"), "module example.com/m\n\ngo 1.22\n");
  // A package with an untrusted non-test file also exercises the lossless
  // shadow resolver used to distinguish the reasons for open dispatch sets.
  mkdirSync(join(root, "lossy"));
  writeFileSync(join(root, "lossy/a.go"), "package lossy\nvar Value = 1\n");
  writeFileSync(
    join(root, "lossy/b.go"),
    "package lossy_test\nvar Value = 2\n",
  );
  const source = (body) => `package p
import "io"

type Base struct{}
func (Base) M() int { return ${body} }
func (Base) hidden() {}
type Embedded struct{ Base }
type Alias = Embedded
type Contract interface{ M() int; hidden() }
type External struct{ io.Reader }

${Array.from({ length: 12 }, (_, i) => `type I${i} interface{ Missing${i}() }`).join("\n")}
${Array.from({ length: 12 }, (_, i) => `type T${i} struct{ Base }`).join("\n")}

type CycleA struct{ *CycleB }
type CycleB struct{ *CycleA; Base }

func Use(x Alias, y Contract, z CycleA) int {
  y.M()
  return x.M() + z.M()
}
`;
  try {
    const run = async (label, capacity, reverse = false) => {
      lookupProbe.selectionCapacity = capacity;
      lookupProbe.reverse = reverse;
      const path = join(base, `${label}.sqlite`);
      const store = new SqliteGraphStore(path, "selection-cache");
      const snapshots = [];
      let resets = 0;
      let shadows = 0;
      try {
        for (const body of [1, 2, 2]) {
          writeFileSync(join(root, "p.go"), source(body));
          resetGraphWork();
          const report = await indexProject(
            root,
            new LanguageRegistry([go]),
            store,
          );
          assert.deepEqual(report.errors, []);
          assert.deepEqual(report.analysisErrors, []);
          assert.deepEqual(report.resolutionErrors, []);
          resets += graphWork.counts["go.memoCapacityResets"] ?? 0;
          shadows += graphWork.counts["go.shadowResolvers"] ?? 0;
          snapshots.push(storeRows(path));
        }
      } finally {
        store.close();
      }
      assert.ok(shadows > 0, `${label} exercises the lossless resolver`);
      return { snapshots, resets };
    };
    const reference = await run("reference", Infinity);
    assert.equal(reference.resets, 0);
    for (const [label, capacity, reverse] of [
      ["tiny", 2, false],
      ["reverse", 2, true],
      ["default", undefined, false],
    ]) {
      const result = await run(label, capacity, reverse);
      if (capacity === 2) assert.ok(result.resets > 0, label);
      for (let i = 0; i < reference.snapshots.length; i++)
        assert.deepEqual(
          compareRows(reference.snapshots[i], result.snapshots[i]),
          [],
          `${label} step ${i}`,
        );
    }
  } finally {
    delete lookupProbe.selectionCapacity;
    delete lookupProbe.reverse;
    rmSync(base, { recursive: true, force: true });
  }
});
