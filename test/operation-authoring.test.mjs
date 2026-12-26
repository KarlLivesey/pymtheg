// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { analyseFile } from "../dist/analysis/index.js";
import { createDeclaration } from "../dist/editing/declaration-authoring.js";
import { declarationDraftSchema } from "../dist/editing/declaration-data.js";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  sourceCatalogue,
  affectedSourceContracts,
} from "../dist/architecture/source-contracts.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";

// ---- operation-authoring
const file = "/tmp/pym-operation-rules.pym";
const original =
  "// Retain this design.\nflow main() -> Unit { return unit; }\n";
const analyse = (text) =>
  analyseFile(file, () => {}, { buffers: { [file]: text } });
const operation = {
  kind: "operation",
  signature: {
    name: "reserve",
    inputs: [{ name: "amount", type: "Nat" }],
    output: "Nat",
    effects: [],
  },
  requires: ["amount > 0"],
  ensures: ["result >= amount"],
};
function preview(edit = operation) {
  const { ir } = analyse(original);
  return createDeclaration(ir, file, edit, ir.snapshot.sources[0].hash);
}

test("authored operation rules produce real caller findings and retain environmental assumptions", () => {
  const result = preview();
  assert.ok(result.text.startsWith(original));
  assert.deepEqual(analyse(result.text).report.diagnostics, []);
  const bad = analyse(
    result.text +
      "\nflow bad() -> Unit { call reserve(0) as value; return unit; }\n",
  );
  assert.ok(bad.report.diagnostics.some((d) => d.code === "C004"));
  const good = analyse(
    result.text +
      "\nflow good(n: Nat) -> Unit { if n > 0 { call reserve(n) as value; } return unit; }\n",
  );
  const call = good.report.results.find(
    (r) => r.analysisKind === "call-contract",
  );
  assert.equal(call.outcome, "established");
  assert.ok(
    call.assumptions.some((a) => /Trusted abstract postconditions/.test(a)),
  );
  assert.ok(result.notices.some((n) => /assumptions/.test(n)));
});

test("blank rules remain unresolved and incomplete drafts survive schema validation", () => {
  const draft = declarationDraftSchema.parse({
    file,
    declaration: { ...operation, requires: [""], ensures: ["result >="] },
  });
  assert.equal(draft.declaration.ensures[0], "result >=");
  for (const kind of ["requires", "ensures"]) {
    const result = preview({
      ...operation,
      requires: [],
      ensures: [],
      [kind]: [""],
    });
    assert.match(result.text, /unknown/);
    const checked = analyse(
      result.text +
        "\nflow caller() -> Unit { call reserve(1) as value; return unit; }\n",
    );
    assert.ok(
      checked.report.results.some((r) => r.completion === "incomplete"),
      kind,
    );
  }
});

test("operation expression fields refuse extra declarations and metadata before applying", () => {
  for (const expression of [
    "true; flow injected() -> Unit {}",
    "true ensures false",
    "amount >",
  ]) {
    assert.throws(
      () => preview({ ...operation, requires: [expression] }),
      /one expression/,
    );
  }
  assert.throws(() =>
    preview({ ...operation, requires: Array(21).fill("true") }),
  );
  assert.throws(() => preview({ ...operation, ensures: ["x".repeat(1001)] }));
});

// ---- operation-authoring-project
test("an authored operation-rule change reaches every imported caller and their plans without tainting an independent plan", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-operation-project-"));
  const shared = join(root, "shared.pym");
  const entry = join(root, "main.pym");
  const base = "// The shared rule is deliberately in its own file.\n";
  const service = studio.createStudioService(root);
  const signal = new AbortController().signal;
  try {
    await writeFile(shared, base);
    const generate = (bound) => {
      const { ir } = analyseFile(shared, () => {}, {
        root,
        buffers: { [shared]: base },
      });
      return createDeclaration(
        ir,
        shared,
        {
          kind: "operation",
          signature: {
            name: "reserve",
            inputs: [{ name: "amount", type: "Nat" }],
            output: "Nat",
            effects: [],
          },
          requires: [`amount > ${bound}`],
          ensures: ["result >= amount"],
        },
        ir.snapshot.sources[0].hash,
      ).text;
    };
    const paths = Array.from(
      { length: 3 },
      (_, i) => `call-${String(i).padStart(3, "0")}.pym`,
    );
    await writeFile(shared, generate(0));
    await Promise.all(
      paths.map((path, i) =>
        writeFile(
          join(root, path),
          `import "./shared.pym";\nflow work${i}() -> Nat { call reserve(1) as value; return value; }\n`,
        ),
      ),
    );
    await writeFile(
      entry,
      paths.map((path) => `import "./${path}";`).join("\n") +
        "\nflow independent() -> Bool { return true; }\n",
    );
    const before = analyseFile(entry, () => {}, { root });
    assert.equal(
      before.report.diagnostics.filter((d) => d.severity === "error").length,
      0,
    );
    const beforeCatalogue = sourceCatalogue(before.ir, root);
    let revision;
    for (const [id, target] of [
      ["R1", "source:call-000.pym#work0"],
      ["R2", "source:main.pym#independent"],
    ]) {
      revision = await studio.savePlanItem(
        service,
        revision?.id ?? "",
        {
          ...newPlanItem(id),
          title: id === "R1" ? "Reserve an amount" : "Independent work",
          acceptance: "Keep the declared contract",
          links: [{ kind: "depends-on", target }],
        },
        "Retain contract expectations",
        signal,
      );
    }
    await writeFile(shared, generate(1));
    const after = analyseFile(entry, () => {}, { root });
    assert.equal(
      after.report.diagnostics.filter((d) => d.code === "C004").length,
      3,
    );
    const affected = affectedSourceContracts(
      beforeCatalogue,
      sourceCatalogue(after.ir, root),
    );
    assert.equal(affected.size, 4);
    for (let i = 0; i < 3; i++)
      assert.ok(affected.has(`source:${paths[i]}#work${i}`));
    assert.ok(!affected.has("source:main.pym#independent"));
    const work = await queries.architectureWork(
      service.architecture,
      service.sources,
      revision.id,
      signal,
    );
    assert.ok(
      work.some(
        (item) =>
          item.id === "plan:R1" &&
          item.kind === "changed-target" &&
          item.target === "source:shared.pym#reserve",
      ),
    );
    assert.ok(
      !work.some(
        (item) =>
          item.id === "plan:R2" &&
          ["changed-target", "unknown-link-review"].includes(item.kind),
      ),
    );
  } finally {
    await studio.close(service);
    await rm(root, { recursive: true, force: true });
  }
});
