// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyseFile } from "../dist/analysis/index.js";
import { filesAfter } from "../dist/studio/state.js";
import { unsavedBuffers } from "../dist/studio/unsaved-buffers.js";

// ---- buffers
test("unsaved buffers use the real compiler without overwriting disk", () => {
  const dir = mkdtempSync(join(tmpdir(), "pym-buffers-"));
  try {
    const file = join(dir, "main.pym"),
      source =
        "op tick() -> Unit cost calls exact 1; flow f() -> Unit { call tick(); }";
    writeFileSync(file, source);
    const saved = analyseFile(file);
    const edited = analyseFile(file, () => {}, {
      root: dir,
      buffers: {
        [file]: source.replace("call tick();", "call tick(); call tick();"),
      },
    });
    assert.equal(readFileSync(file, "utf8"), source);
    assert.notEqual(saved.ir.snapshot.id, edited.ir.snapshot.id);
    assert.equal(
      edited.report.results.find((r) => r.propertyId.includes("#f/cost/"))
        .witnessOrDerivation.maximum,
      "2",
    );
    assert.equal(edited.ir.snapshot.measurements.parses, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("project root rejects imports outside its boundary", () => {
  const dir = mkdtempSync(join(tmpdir(), "pym-root-"));
  try {
    const file = join(dir, "main.pym");
    writeFileSync(file, 'import "../secret.pym"; flow f() -> Unit {}');
    const x = analyseFile(file, () => {}, {
      root: dir,
      buffers: {
        [join(dir, "..", "secret.pym")]: "rule secret() -> Bool = true;",
      },
    });
    assert.ok(x.report.diagnostics.some((d) => d.code === "L001"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- unsaved-buffers
test("cached unchanged source stays on disk while edited, recovered, new and deleted sources retain their buffers", () => {
  const buffers = {
    "same.pym": "same",
    "edited.pym": "changed",
    "unloaded.pym": "recovered",
    "new.pym": "",
    "deleted.pym": "old",
  };
  const files = [
    { path: "same.pym", text: "same" },
    { path: "edited.pym", text: "old" },
    { path: "unloaded.pym", text: "", loaded: false },
    { path: "deleted.pym", text: "old", exists: false },
  ];
  assert.deepEqual(unsavedBuffers(buffers, files), {
    "edited.pym": "changed",
    "unloaded.pym": "recovered",
    "new.pym": "",
    "deleted.pym": "old",
  });
});

test("matching ten thousand cached sources does one path-index pass, independent of computer speed", () => {
  let pathReads = 0;
  const files = Array.from({ length: 10000 }, (_, i) => ({
    get path() {
      pathReads++;
      return `${i}.pym`;
    },
    text: String(i),
  }));
  const buffers = Object.fromEntries(
    Array.from({ length: 10000 }, (_, i) => [`${i}.pym`, String(i)]),
  );
  assert.deepEqual(unsavedBuffers(buffers, files), {});
  assert.equal(pathReads, 10000);
});

// ---- what is known of the disk
test("in whatever order answers and events come, the newest seen of a file is what is known", () => {
  const file = (text, seen, more) => ({
    path: "a.pym",
    text,
    hash: "hash of " + text,
    seen,
    ...more,
  });
  const orders = (all) =>
    all.length < 2
      ? [all]
      : all.flatMap((one, i) =>
          orders(all.toSpliced(i, 1)).map((rest) => [one, ...rest]),
        );
  const other = { path: "b.pym", text: "b", hash: "b", seen: 1 };
  for (const [what, told, text] of [
    ["a late comparison", [file("1", 1), file("2", 2), file("3", 3)], "3"],
    // The same text again is news too: what lies between is old.
    [
      "saved, saved over, and back",
      [file("0", 1), file("1", 2), file("0", 3)],
      "0",
    ],
    [
      "an event and the answer of one save",
      [file("1", 2), file("1", 2), file("0", 1)],
      "1",
    ],
    [
      "a list with only the path",
      [file("1", 1), { path: "a.pym", text: "", hash: "", loaded: false }],
      "1",
    ],
  ])
    for (const order of orders(told)) {
      const files = order.reduce(
        (known, one) => filesAfter(known, [one]),
        [other],
      );
      const label = `${what}: ${order.map((f) => `${f.text}@${f.seen}`)}`;
      assert.deepEqual(
        files.map((f) => f.path),
        ["a.pym", "b.pym"],
        label,
      );
      assert.equal(files[0].text, text, label);
      assert.equal(files[1], other, label);
      assert.deepEqual(filesAfter([other], order), files, label);
    }
  // Made again after it was deleted; an answer from before says nothing.
  const gone = file("1", 2, { exists: false });
  assert.equal(filesAfter([gone], [file("1", 1)])[0], gone);
  assert.equal(filesAfter([gone], [file("2", 3)])[0].text, "2");
});
