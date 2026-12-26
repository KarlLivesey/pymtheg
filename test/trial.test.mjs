// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyseFile } from "../dist/analysis/index.js";
import { tryFlow } from "../dist/behaviour/trial.js";
import { tryFlowInWorker } from "../dist/behaviour/trial-runner.js";
import { recipeSource, defaultRecipeOptions } from "../dist/editing/recipes.js";

// ---- trial
async function withSource(source, run) {
  const root = await mkdtemp(join(tmpdir(), "pym-trial-"));
  try {
    const file = join(root, "main.pym");
    await writeFile(file, source);
    await run(analyseFile(file).ir);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
test("chosen inputs return actual decisions and reject invalid arguments", () =>
  withSource(recipeSource("decision", defaultRecipeOptions), async (ir) => {
    assert.equal(tryFlow(ir, "main", { age: "17" }).output, false);
    const adult = await tryFlowInWorker(
      ir,
      "main",
      { age: "18" },
      new AbortController().signal,
    );
    assert.equal(adult.completion, "complete");
    assert.equal(adult.output, true);
    assert.equal(tryFlow(ir, "main", { age: "121" }).completion, "unsupported");
    assert.equal(tryFlow(ir, "main", { age: "x" }).completion, "unsupported");
    assert.equal(
      tryFlow(ir, "main", { age: "18", typo: "1" }).completion,
      "unsupported",
    );
  }));
test("example execution preserves large integers and refuses to choose external outcomes", async () => {
  await withSource(
    'flow main(value: Int) -> Int { return value; } flow size(s: String) -> Nat { return (s + "e").length; } flow before(a: String, b: String) -> Bool { return a < b; } flow first(o: Option<Nat>) -> Nat { match o { Some(n) => { return n; } None => { return 0; } } } flow echo(m: Map<Nat, String>) -> Map<Nat, String> bound m <= 2 { return m; } flow same(a: Map<String, Nat>, b: Map<String, Nat>) -> Bool { return a == b; } flow member(s: Set<Nat>, n: Nat) -> Bool { return s.has(n); } flow keep(s: Set<Nat>) -> Set<Nat> { return s; } flow cut(s: String, a: Nat, b: Nat) -> String { return s.slice(a, b); } flow under(p: String, d: String) -> Bool { return p.startsWith(d + "/"); } flow hold<T>(x: T) -> T { return x; } flow held(n: Nat) -> Nat { call hold(n) as h; return h; }',
    (ir) => {
      assert.equal(
        tryFlow(ir, "main", { value: "9007199254740993" }).output,
        "9007199254740993",
      );
      // Strings count, order and slice by code point, not UTF-16 unit.
      assert.equal(tryFlow(ir, "size", { s: "\u{1F600}" }).output, "2");
      // A generic flow runs as a call that fixes its type arguments.
      assert.equal(tryFlow(ir, "held", { n: "5" }).output, "5");
      const generic = tryFlow(ir, "hold", { x: "5" });
      assert.equal(generic.completion, "unsupported");
      assert.match(generic.message, /type parameter T/);
      const cut = (a, b) =>
        tryFlow(ir, "cut", { s: "a\u{1F600}bc", a, b }).output;
      assert.equal(cut("1", "3"), "\u{1F600}b");
      // Bounds outside the String fail, as a list slice's do.
      for (const [a, b] of [
        ["2", "99"],
        ["3", "1"],
      ]) {
        const out = tryFlow(ir, "cut", { s: "a\u{1F600}bc", a, b });
        assert.equal(out.completion, "violated");
        assert.equal(out.violation.code, "index");
      }
      assert.equal(
        tryFlow(ir, "under", { p: "src/a.ts", d: "src" }).output,
        true,
      );
      assert.equal(
        tryFlow(ir, "under", { p: "srcx/a.ts", d: "src" }).output,
        false,
      );
      assert.equal(
        tryFlow(ir, "before", { a: "\uFFFF", b: "\u{1F600}" }).output,
        true,
      );
      // The built-in Option takes tagged inputs like any union.
      assert.equal(
        tryFlow(ir, "first", { o: { tag: "Some", value: "3" } }).output,
        "3",
      );
      assert.equal(tryFlow(ir, "first", { o: "None" }).output, "0");
      // A Map output is in the [key, value] form inputs accept.
      const echoed = tryFlow(ir, "echo", { m: [["1", "one"]] }).output;
      assert.deepEqual(echoed, [["1", "one"]]);
      assert.deepEqual(tryFlow(ir, "echo", { m: echoed }).output, echoed);
      // Keys compare decoded: 1 and "1" are one Nat key, refused, not dropped.
      const twice = tryFlow(ir, "echo", {
        m: [
          [1, "a"],
          ["1", "b"],
        ],
      });
      assert.equal(twice.completion, "unsupported");
      assert.match(twice.message, /keys 1 and "1" are the same key/);
      assert.ok(twice.message.includes("inputs.m example 1 / entry 2 / key"));
      assert.equal(
        tryFlow(ir, "same", { a: [["left", "1"]], b: [["right", "2"]] }).output,
        false,
      );
      // A Set input is a list of distinct elements.
      assert.equal(
        tryFlow(ir, "member", { s: ["2", "5"], n: "5" }).output,
        true,
      );
      // Elements compare decoded, as map keys do: refused, not dropped.
      const repeated = tryFlow(ir, "member", { s: [5, "5"], n: "5" });
      assert.equal(repeated.completion, "unsupported");
      assert.match(repeated.message, /elements 5 and "5" are the same element/);
      // A Set output is its elements, the form inputs accept.
      assert.deepEqual(tryFlow(ir, "keep", { s: ["5", "2"] }).output, [
        "2",
        "5",
      ]);
    },
  );
  await withSource(
    "type E = Bad; op read() -> Result<Unit,E> effects(remote.Store) atomic; flow main() -> Result<Unit,E> effects(remote.Store) { call read() as result; return result; }",
    (ir) => {
      assert.equal(tryFlow(ir, "main", {}).completion, "unsupported");
      // One chosen result per operation makes the example deterministic.
      const chosen = { results: { read: [{ tag: "Ok", value: null }] } };
      assert.equal(
        tryFlow(ir, "main", {}, undefined, chosen).completion,
        "complete",
      );
    },
  );
  await withSource(
    "op size() -> Nat; flow main() -> Nat { call size() as n; return n; }",
    async (ir) => {
      assert.match(tryFlow(ir, "main", {}).message, /finite domain for size/);
      const trial = await tryFlowInWorker(
        ir,
        "main",
        {},
        new AbortController().signal,
        { results: { size: ["7"] } },
      );
      assert.equal(trial.completion, "complete");
      assert.equal(trial.output, "7");
    },
  );
});

// ---- trial-assumptions
for (const returns of ["Unit", "Bool"])
  test(`input trial retains abstract operation assumptions (${returns})`, async () => {
    const root = await mkdtemp(join(tmpdir(), "pym-trial-assumptions-"));
    try {
      const file = join(root, "main.pym");
      await writeFile(
        file,
        `op fetch() -> ${returns} effects(remote.Store) atomic; flow main() -> Bool effects(remote.Store) { call fetch() as value; return true; }`,
      );
      const { ir, report } = analyseFile(file);
      assert.deepEqual(
        report.diagnostics.filter((x) => x.severity === "error"),
        [],
      );
      const result = tryFlow(ir, "main", {});
      assert.equal(
        result.completion,
        returns === "Unit" ? "complete" : "unsupported",
      );
      if (returns === "Unit") assert.equal(result.output, true);
      assert.ok(
        result.assumptions.some(
          (x) =>
            x.includes("#fetch") &&
            x.includes("environment contracts") &&
            x.includes("atomic"),
        ),
        JSON.stringify(result),
      );
      assert.ok(
        result.assumptions.some((x) =>
          x.includes("cancellation is not injected"),
        ),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
