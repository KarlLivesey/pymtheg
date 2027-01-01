// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyseFile } from "../dist/analysis/index.js";
import {
  designsLayout,
  isTyping,
  openOver,
  placeAfter,
  sideSeen,
} from "../dist/studio/designs-layout.js";
import { chosenRun, filesAfter, runToShow } from "../dist/studio/state.js";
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
  const listed = (stamp, seen) => file("", seen, { loaded: false, stamp });
  const gone = (seen) => file("0", seen, { exists: false });
  const said = (known) =>
    known.exists === false
      ? "not there"
      : known.loaded === false
        ? "not known"
        : known.text;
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
      "listed without its text, and not written since",
      [file("1", 1, { stamp: "i" }), listed("i", 2)],
      "1",
    ],
    [
      "listed without its text, and written by another since",
      [file("1", 1, { stamp: "i" }), listed("ii", 2)],
      "not known",
    ],
    [
      "listed, then read",
      [file("1", 1, { stamp: "i" }), listed("ii", 2), file("2", 3)],
      "2",
    ],
    ["saved, then deleted", [file("0", 1), file("1", 2), gone(3)], "not there"],
    ["deleted, then made again", [file("0", 1), gone(2), file("1", 3)], "1"],
    [
      "deleted, then listed again",
      [file("1", 1, { stamp: "i" }), gone(2), listed("ii", 3)],
      "not known",
    ],
  ])
    for (const order of orders(told)) {
      const files = order.reduce(
        (known, one) => filesAfter(known, [one]),
        [other],
      );
      const label = `${what}: ${order.map((f) => `${said(f)}@${f.seen}`)}`;
      assert.deepEqual(
        files.map((f) => f.path),
        ["a.pym", "b.pym"],
        label,
      );
      assert.equal(said(files[0]), text, label);
      assert.equal(files[1], other, label);
      assert.deepEqual(filesAfter([other], order), files, label);
    }
});

// ---- the run that is shown
test("while a run goes on, the last one of the same file that ended is shown", () => {
  const run = (status, file = "a.pym", report = {}) => ({
    status,
    report,
    request: { file },
  });
  const last = run("completed");
  for (const [now, before, isLast] of [
    [run("running"), last, true],
    [run("running", "b.pym"), last, false],
    [run("superseded"), last, true],
    [run("running"), null, false],
    [run("running"), run("failed", "a.pym", null), false],
    [run("completed"), last, false],
    [run("cancelled"), last, false],
    [run("cancelled", "a.pym", null), last, true],
    [null, last, false],
  ])
    assert.equal(runToShow(now, before), isLast ? before : now);
  // Another file was looked at in between: the newest of this one that is kept.
  const other = run("completed", "b.pym"),
    halted = run("cancelled", "a.pym", null),
    kept = [halted, other, run("running"), last, run("completed")];
  assert.equal(runToShow(halted, other, kept), last);
  assert.equal(runToShow(halted, other, [halted, other]), halted);
});

test("no file is given the result of another, unless that was chosen since", () => {
  const run = (id, file, status = "completed", report = {}) => ({
    ...{ id, status, report },
    request: { file, clientId: id === "sent" ? "imported" : "me" },
  });
  const runs = [
    run("clean", "clean.pym"),
    run("lost", "faulty.pym", "failed", null),
    run("sent", "faulty.pym"),
    run("fault", "faulty.pym"),
  ];
  for (const [choice, id] of [
    // It was picked, or a finding of it leads to another file.
    [{ run: "clean", isPicked: true, of: "faulty.pym" }, "clean"],
    [{ run: "sent", isPicked: true, of: "faulty.pym" }, "sent"],
    // The other file was opened or checked since.
    [{ run: "clean", of: "faulty.pym" }, "fault"],
    [{ run: "clean", of: "never.pym" }, undefined],
    [{ run: "lost", of: "faulty.pym" }, "lost"],
    // Nothing was chosen, or it is no longer kept.
    [{ run: "" }, undefined],
    [{ run: "gone", isPicked: true, of: "faulty.pym" }, "fault"],
  ])
    assert.equal(chosenRun(runs, choice)?.id, id);
  const now = run("now", "faulty.pym", "running", null);
  assert.equal(chosenRun([now, ...runs], { run: "", of: "faulty.pym" }), now);
});

// ---- Designs by the width of the window
test("Designs shows both sides where there is room, and else the one that was asked for", () => {
  for (const [width, sides, list] of [
    [320, "one", "behind"],
    [700, "one", "behind"],
    [701, "one", "beside"],
    [920, "one", "beside"],
    [921, "both", "beside"],
    [1440, "both", "beside"],
  ])
    assert.deepEqual(designsLayout(width), { sides, list }, `${width} px`);
  for (const [what, width, height, hasTextFocus, typing] of [
    ["a phone and its keyboard", 390, 508, true, true],
    ["a phone, a real keyboard", 390, 844, true, false],
    ["a phone, its keyboard for a search", 390, 508, false, false],
    ["a phone on its side and its keyboard", 844, 190, true, true],
    ["a phone on its side, a real keyboard", 844, 390, true, true],
    ["a tablet and its keyboard", 820, 760, true, false],
    ["a low window with both sides", 1280, 500, true, false],
  ])
    assert.equal(isTyping({ width, height, hasTextFocus }), typing, what);
  const narrowed = (isFindingOpen, hadFocus) => ({
    narrowed: { isFindingOpen, hadFocus },
  });
  // What lies over a design is open only where its place is in sight.
  for (const [over, width, side, form, open] of [
    ["block", 1024, "results", "text", true],
    ["block", 768, "results", "text", false],
    ["interface", 390, "text", "text", true],
    ["interface", 1024, "text", "blocks", false],
    ["actions", 390, "results", "text", true],
    ["actions", 1024, "results", "text", true],
    ["list", 768, "text", "text", false],
    [null, 390, "text", "text", false],
  ])
    assert.equal(
      openOver(over, designsLayout(width), { side, form, view: "findings" }),
      open ? over : null,
      JSON.stringify([over, width, side, form]),
    );
  // The text and the steps have all the room until one asks for the results.
  for (const [width, side, form, seen] of [
    [1440, "text", "text", "text"],
    [1440, "results", "text", "both"],
    [1440, "text", "blocks", "text"],
    [1440, "results", "blocks", "both"],
    [390, "text", "blocks", "text"],
    [390, "results", "text", "results"],
  ])
    assert.equal(
      sideSeen({ side, form, view: "findings" }, designsLayout(width)),
      seen,
      JSON.stringify([width, side, form]),
    );
  assert.equal(
    placeAfter(
      { side: "results", view: "findings", form: "blocks" },
      "line",
      "both",
    ).side,
    "results",
  );
  // Where one is at the trace, with the blocks in front, on a phone.
  const now = { side: "text", view: "trace", form: "blocks" };
  for (const [asked, side, view, form, sides = "one"] of [
    ["results", "results", "trace", "blocks"],
    [{ view: "findings" }, "results", "findings", "blocks"],
    ["line", "text", "trace", "text"],
    ["line", "text", "trace", "blocks", "both"],
    ["text", "text", "trace", "text"],
    ["blocks", "text", "trace", "blocks"],
    ["new-design", "text", "findings", "blocks"],
    [{ behind: { view: "findings" } }, "text", "findings", "blocks"],
    [{ was: { side: "results" } }, "results", "trace", "blocks"],
    [narrowed(false, null), "text", "trace", "blocks"],
    [narrowed(true, "results"), "text", "trace", "blocks"],
  ])
    assert.deepEqual(
      placeAfter(now, asked, sides),
      { side, view, form },
      JSON.stringify([asked, sides]),
    );
  // The results stay open beside what one goes to, until one closes them.
  for (const [asked, sides, side] of [
    ["line", "both", "results"],
    ["blocks", "both", "results"],
    [{ behind: { form: "blocks" } }, "both", "results"],
    ["blocks", "one", "text"],
    ["alone", "both", "text"],
  ])
    assert.equal(
      placeAfter(
        { side: "results", view: "findings", form: "text" },
        asked,
        sides,
      ).side,
      side,
      JSON.stringify([asked, sides]),
    );
  // Where the results were seen too, by what one was at.
  for (const [asked, side] of [
    [narrowed(false, null), "results"],
    [narrowed(false, "text"), "text"],
    [narrowed(true, "text"), "results"],
  ])
    assert.equal(
      placeAfter({ ...now, side: "results" }, asked, "one").side,
      side,
      JSON.stringify(asked),
    );
});
