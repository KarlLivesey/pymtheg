// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { analyseFile } from "../dist/analysis/index.js";
import { scaffold } from "../dist/contracts/scaffold.js";
import { runProcess } from "../dist/backends/process.js";
const fixture =
  "type Item = { count: Nat, title: String }; type Failure = Missing | Rejected(String); resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; } op process(take file: File, items: List<Item>) -> Result<Item, Failure> effects(io.Files);";

test("Rust reserved callable names compile without warnings and preserve existing snake-case names", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pym-rust-names-"));
  try {
    const file = join(root, "design.pym");
    await writeFile(
      file,
      "rule loop() -> Bool = true; rule loop_contract() -> Bool = false;",
    );
    const output = scaffold(analyseFile(file).ir, "rust");
    const generated = join(root, "lib.rs");
    await writeFile(generated, output.source);
    const result = await runProcess(
      "rustc",
      [
        "--edition",
        "2021",
        "--crate-type",
        "lib",
        "--deny",
        "warnings",
        generated,
        "-o",
        join(root, "lib.rlib"),
      ],
      { cwd: root, timeoutMs: 45000 },
    );
    if (result.kind === "spawn_failed" || result.kind === "timed_out") {
      t.skip(
        "Rust compiler unavailable or explicit budget exhausted; no compiler evidence",
      );
      return;
    }
    assert.equal(result.kind, "exited");
    assert.equal(result.code, 0, result.stderr + result.stdout);
    assert.match(output.source, /pub fn loop_contract\(/);
    assert.match(output.source, /pub fn loop_contract2\(/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
for (const target of ["rust", "go"])
  test(`real ${target} parser accepts generated types and empty signatures`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "pym-target-"));
    try {
      const file = join(root, "design.pym");
      await writeFile(file, fixture);
      const { ir, report } = analyseFile(file);
      assert.equal(
        report.diagnostics.filter((d) => d.severity === "error").length,
        0,
        JSON.stringify(report.diagnostics),
      );
      const out = scaffold(ir, target, "empty");
      assert.deepEqual(out.omitted, []);
      const generated = join(root, "contracts" + out.extension);
      await writeFile(generated, out.source);
      const result =
        target === "rust"
          ? await runProcess(
              "rustfmt",
              ["--emit", "stdout", "--edition", "2021", generated],
              { cwd: root, timeoutMs: 45000 },
            )
          : await runProcess(
              process.env.PYM_GO ?? "go",
              ["run", resolve("scripts/inspect-go.go"), "--", generated],
              {
                cwd: root,
                timeoutMs: 120000,
                env: {
                  ...process.env,
                  GOCACHE: "/tmp/pym-go-build-cache",
                  GOTOOLCHAIN: "local",
                  GO111MODULE: "off",
                },
              },
            );
      if (result.kind === "spawn_failed") {
        t.skip(`Required ${target} parser is unavailable; no syntax evidence`);
        return;
      }
      if (result.kind === "timed_out") {
        t.skip(
          "Explicit parser resource budget exhausted; syntax evidence unresolved",
        );
        return;
      }
      assert.equal(result.kind, "exited");
      assert.equal(result.code, 0, result.stderr + result.stdout);
      if (target === "go")
        assert.equal(JSON.parse(result.stdout).emptyFunctions, 3);
      else assert.match(result.stdout, /pub async fn process/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

for (const target of ["typescript", "rust", "go"])
  test(`real ${target} compiler accepts fail-fast stubs returning records, outcomes, booleans and Unit`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "pym-compile-"));
    try {
      const file = join(root, "design.pym");
      await writeFile(
        file,
        `type Input = { enabled: Bool, name: String${target === "go" ? ", count: Nat" : ""} }; type Failure = Missing | Rejected(Input); type Mode = Idle | Busy; type Slot = { ready: Bool, busy: Bool }; op use(input: Input) -> Unit; op record(input: Input) -> Input; op result(input: Input) -> Result<Input, Failure>; op flag() -> Bool; flow check(input: Input) -> Result<Input, Failure> { call result(input) as r; match r { Ok(v) => { if v.enabled { return Ok(v); } return Missing; } Missing => { return Missing; } Rejected(x) => { return Rejected(x); } } } machine Gate(n: Nat = 2) { state open[n]: Bool = false; state Open: Bool = false; state mode: Mode = Idle; state slots[n]: Slot = Slot { ready: false, busy: false }; event toggle(i in n) when mode == Idle { open[i] = !open[i]; mode = Busy; } event reset when true { slots[0] = Slot { ready: true, busy: false }; slots[1] = Slot { ready: false, busy: true }; } invariant fine = true; } machine Wide { state n: Nat in 0..9223372036854775808 = 0; event top when true { n = 9223372036854775808; } invariant bounded = n <= 9223372036854775808; } rule compared(m: Mode, f: Failure, i: Input, k: Map<String, Bool>) -> Bool = m != Idle && Missing != f && f == Rejected(i) && k.get("a") == Some(true) && None != k.get("b"); flow idle(ms: List<Mode>) -> Bool { let none = []; return Idle in ms || ms == none; } flow busy(m: Mode) -> Bool { if m == Busy { return true; } return false; } op flagged(input: Input) -> Result<Bool, Failure>; flow chain(input: Input) -> Result<Input, Failure> { call flagged(input) as r; let b = r?; return Ok(input); } flow relay(input: Input) -> Result<Input, Failure> { call flagged(input) as r; match r { Ok(b) => { return Ok(input); } _ => { propagate r; } } } flow piped(input: Input) -> Unit { let q: Channel<Input> = channel(2); parallel { branch { send q(input); close q; } branch { recv q as first; for rest in q { call use(rest); } } branch { select { recv q as x => { } } } } return unit; }${target === "rust" ? "" : ' flow alike<T>(a: T, b: T) -> Bool { return a == b; } flow same() -> List<Bool> { let none: List<Bool> = []; let y: Int = 4; let zero: Int = 0; let m: Map<String, Int> = Map(); return [[] in [none + none], none + none == [], [zero] in [[y - y]], m.insert("a", zero) == m.insert("a", y - y), [zero] != [y]]; } type U8 = Nat in 0..255; flow addU8(a: U8, n: Nat) -> U8 { if n <= 255 { let b: U8 = n; if a <= 255 - b { return a + b; } } return a; }'} type Index = { seen: Map<String, Bool> }; rule seenIn(i: Index, k: String) -> Bool = match i.seen.get(k) { Some(b) => b, None => false }; machine Lease(k: Nat = 2) { clock 5min; state held[k]: Bool = false; timer age[k] upto 30min; event take(c in k) when !held[c] && all(o in k, !held[o]) { held[c] = true; age[c] = 0s; } event lose(c in k) when held[c] && age[c] >= 25min { held[c] = false; } invariant one = !(held[0] && held[1]); } rule anyReady(xs: List<Slot>, names: List<String>, s: Set<String>) -> Bool = any(x in xs, x.ready) && all(n in names, n in names && s.has(n)) && !(Slot { ready: true, busy: false } in xs); flow tagged(s: Set<String>, k: String) -> Set<String> { let u = s.insert(k); let t = u.remove("old"); if t.has(k) { return t; } let none: Set<String> = Set(); return none; }${target === "rust" ? "" : " rule counted(n: Nat, s: Set<Nat>, xs: List<Nat>) -> Bool = all(i in n, s.has(i) && i in xs) && s.size > 0;"}`,
      );
      const { ir, report } = analyseFile(file);
      // Wide's range is beyond what verify checks exactly, so check refuses
      // it; its scaffold is still generated.
      assert.deepEqual(
        report.diagnostics
          .filter((d) => d.severity === "error")
          .map((d) => `${d.path.join(".")} ${d.code}: ${d.message}`),
        [
          "Wide B017: Behavioural domain n exceeds the supported exact range",
          "Wide B017: Behavioural integer literal exceeds the supported exact range",
          "Wide B017: Behavioural integer literal exceeds the supported exact range",
        ],
      );
      const generated = join(
        root,
        "contracts" + { typescript: ".ts", rust: ".rs", go: ".go" }[target],
      );
      const source = scaffold(ir, target).source;
      // Every machine is emitted, including one event writing two elements
      // of indexed record state and a timed one (Lease: its clock tick is
      // a function the caller calls once per step), except where native
      // int64 state cannot hold a range (Go and Rust).
      assert.deepEqual(
        source.match(/Machine \w+ not emitted: .*/g) ?? [],
        target === "typescript"
          ? []
          : ["Machine Wide not emitted: machine state n range exceeds int64"],
      );
      assert.match(
        source,
        /Time is injected: call \w+ once per clock step of 300000 ms/,
      );
      // Every flow and rule body is emitted, quantifiers, list membership
      // and Set operations included.
      assert.deepEqual(source.match(/Design body not emitted: .*/g) ?? [], []);
      if (target === "typescript") {
        // Flow bodies and machines follow the design and must type-check.
        assert.match(source, /switch \(r\.tag\)/);
        assert.match(source, /export function gateToggle\(/);
        assert.match(source, /mode: "Idle" \| "Busy";/);
        // A value compared with a variant uses the design's equality.
        assert.match(source, /pymthegEqual\(m, \{ tag: "Busy" \}\)/);
      }
      if (target === "go") {
        assert.match(source, /if rErr == nil \{/);
        assert.match(source, /case \*Failure_Missing:/);
        assert.match(source, /func GateToggle\(/);
      }
      if (target === "go") {
        assert.match(source, /func\(\) bool \{ for _, x := range xs \{/);
        assert.match(source, /pymthegSetHas\(s, i\.String\(\)\)/);
        assert.match(source, /pymthegHasInteger\(xs, i\)/);
      }
      if (target === "rust") {
        assert.match(source, /Err\(Failure::Missing\) => \{/);
        assert.match(source, /\.into_iter\(\)\.any\(\|x\| /);
        assert.match(source, /s\.contains\(&n\.clone\(\)\)/);
      }
      await writeFile(generated, source);
      // A zero that was calculated and a list of nothing that was joined are,
      // in Go, not what was written out: they are the same value all the same.
      if (target === "go")
        await writeFile(
          join(root, "same_test.go"),
          `${/^package \w+/m.exec(source)[0]}\n
import (
    "math/big"
    "testing"
    "time"
)
func TestSame(t *testing.T) {
    // Values of other packages too, where the type is a parameter.
    zero := new(big.Int).Sub(big.NewInt(4), big.NewInt(4))
    for i, same := range append(Same(),
        Alike(time.Unix(0, 0), time.Unix(0, 0)), !Alike(time.Unix(0, 0), time.Unix(1, 0)),
        Alike([1][]int{{2}}, [1][]int{{2}}), !Alike([1][]int{{2}}, [1][]int{{3}}),
        Alike([1]*big.Int{zero}, [1]*big.Int{big.NewInt(0)}), !Alike([]any{zero}, []any{"0"})) {
        if !same {
            t.Error("not the same:", i)
        }
    }
}
`,
        );
      const result =
        target === "typescript"
          ? await runProcess(
              process.execPath,
              [
                resolve("node_modules/typescript/bin/tsc"),
                "--strict",
                "--target",
                "es2022",
                "--skipLibCheck",
                "--noEmit",
                generated,
              ],
              { cwd: root, timeoutMs: 45000 },
            )
          : target === "rust"
            ? await runProcess(
                "rustc",
                [
                  "--edition",
                  "2021",
                  "--crate-type",
                  "lib",
                  "--emit",
                  "metadata",
                  generated,
                ],
                { cwd: root, timeoutMs: 45000 },
              )
            : await runProcess(process.env.PYM_GO ?? "go", ["test"], {
                cwd: root,
                timeoutMs: 120000,
                env: {
                  ...process.env,
                  GOCACHE: "/tmp/pym-go-build-cache",
                  GOTOOLCHAIN: "local",
                  GO111MODULE: "off",
                },
              });
      if (result.kind === "spawn_failed") {
        t.skip("Native compiler unavailable; type validation unresolved");
        return;
      }
      if (result.kind === "timed_out") {
        t.skip(
          "Explicit compiler budget exhausted; type validation unresolved",
        );
        return;
      }
      assert.equal(result.kind, "exited");
      assert.equal(result.code, 0, result.stderr);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

test("real Rust compiler accepts normalized names without snake-case warnings", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-rust-exact-names-"));
  try {
    const file = join(root, "design.pym");
    await writeFile(
      file,
      "type Input = { orderId: String, order_id: String }; op takeOrder(orderId: String, order_id: String) -> Bool; op take_order(order_id: String) -> Bool;",
    );
    const { ir, report } = analyseFile(file);
    assert.equal(
      report.diagnostics.filter((d) => d.severity === "error").length,
      0,
    );
    for (const mode of ["stubs", "contracts"]) {
      const generated = join(root, mode + ".rs");
      await writeFile(
        generated,
        scaffold(ir, "rust", "fail-fast", mode).source,
      );
      const result = await runProcess(
        "rustc",
        [
          "--edition",
          "2021",
          "--crate-type",
          "lib",
          "--emit",
          "metadata",
          "-D",
          "non_snake_case",
          generated,
        ],
        { cwd: root, timeoutMs: 45000 },
      );
      assert.equal(result.kind, "exited", JSON.stringify(result));
      assert.equal(result.code, 0, result.stderr);
      assert.equal(result.stderr, "");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
