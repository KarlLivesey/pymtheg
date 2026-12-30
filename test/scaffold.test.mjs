// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { analyseFile } from "../dist/analysis/index.js";
import { scaffold } from "../dist/contracts/scaffold.js";
import { spawnSync } from "node:child_process";
import { contractDocument } from "../dist/contracts/document.js";
import { typeScriptHelpers } from "../dist/contracts/typescript-body.js";
import { emitImplementationCheck } from "../dist/contracts/implementation-check.js";
import { readContractManifest } from "../dist/contracts/manifest.js";

test("scaffold contains real typed declarations and explicitly selected empty function bodies", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-scaffold-"));
  try {
    const file = join(root, "source.pym");
    await writeFile(
      file,
      'type Receipt = { id: String }; type Error = Declined; op pay(amount: Nat) -> Result<Receipt, Error> effects(remote.Payment); rule positive(n: Nat) -> Bool = n > 0; rule half(n: Nat) -> Nat requires n > 0 = n / 2 + n % 3; op wait(d: Duration) -> Unit; rule longer(a: Duration) -> Bool = a > 5s; rule under(a: Duration, b: Duration) -> Bool = a - b < 1s; rule label(s: String, t: String) -> Bool = (s + t).length <= 160 && s < t; rule horizon(a: Duration) -> Bool = a < 109500d; rule beyond(a: Duration) -> Bool = a < 18446744073709551616ms; rule listed(p: Nat, ps: List<Nat>) -> Bool = p in ps && all(q in ps, q > 0); rule known(s: Set<Nat>, n: Nat) -> Bool = s.has(n) && s.remove(n).size < s.insert(n).size; type Pair = { a: Nat, b: Nat }; rule bump(p: Pair) -> Pair = Pair { a: 1, ..p }; rule inside(p: String, d: String) -> Bool = p.startsWith(d + "/") && p.endsWith(".ts") && p.contains(d); rule rest(id: String) -> String = id.slice(3, id.length); rule joined(a: List<Nat>, b: List<Nat>) -> List<Nat> = a + [1] + b; rule word(b: List<Nat>) -> Nat requires b.count >= 2 = (b[0] << 8) + (b[1] >> 1); rule tail(b: List<Nat>) -> List<Nat> = b[1..]; rule pick<T>(c: Bool, a: T, b: T) -> T = if c { a } else { b };',
    );
    const { ir } = analyseFile(file);
    const result = scaffold(ir, "typescript", "empty");
    assert.deepEqual(result.omitted, []);
    const tree = ts.createSourceFile(
      "scaffold.ts",
      result.source,
      ts.ScriptTarget.Latest,
      true,
    );
    assert.equal(tree.parseDiagnostics.length, 0);
    const functions = tree.statements.filter(ts.isFunctionDeclaration);
    // Main's six, plus label, horizon, beyond, listed, known, bump, inside,
    // rest, joined, word, tail, pick, and the code-point, index and slice
    // helpers.
    assert.equal(functions.length, 21);
    // The empty policy applies to abstract operations; rules keep their design.
    const body = (name) =>
      functions.find((fn) => fn.name.text === name).body.getText(tree);
    assert.equal(
      functions.find((fn) => fn.name.text === "pay").body.statements.length,
      0,
    );
    assert.match(body("positive"), /return \(n > 0n\);/);
    // Division and remainder truncate in both targets (bigint, big.Int);
    // string length and order are by code point.
    assert.match(body("half"), /return \(\(n \/ 2n\) \+ \(n % 3n\)\);/);
    assert.match(body("label"), /BigInt\(\[\.\.\.\(s \+ t\)\]\.length\)/);
    assert.match(body("label"), /pymthegCompareText\(s, t\) < 0/);
    const go = scaffold(ir, "go", "empty").source;
    assert.ok(go.includes("new(big.Int).Quo(n, big.NewInt(2))"), go);
    assert.ok(go.includes("new(big.Int).Rem(n, big.NewInt(3))"), go);
    // A list position outside the list fails in every target (Rust's own
    // indexing panics); shifts take a checked native count.
    assert.match(body("word"), /\(pymthegAt\(b, 0n\) << 8n\)/);
    assert.match(body("tail"), /pymthegSlice\(b, 1n\)/);
    assert.ok(go.includes("new(big.Int).Lsh(b[pymthegInt(big.NewInt(0))]"), go);
    assert.ok(go.includes("pymthegListSlice(b, big.NewInt(1), nil)"), go);
    // Durations: milliseconds in TypeScript, the standard type elsewhere.
    assert.match(body("longer"), /return \(a > 5000\);/);
    assert.match(result.source, /d: number/);
    assert.ok(go.includes('"time"') && go.includes("d time.Duration"), go);
    assert.ok(go.includes("5000 * time.Millisecond"), go);
    const rust = scaffold(ir, "rust", "empty").source;
    // A generic rule is a generic function in every target.
    assert.match(
      result.source,
      /export function pick<T>\(c: boolean, a: T, b: T\): T/,
    );
    assert.ok(go.includes("func Pick[T any](c bool, a T, b T) T {"), go);
    assert.ok(rust.includes("pub fn pick<T: Clone + PartialEq>("), rust);
    // String length and order by code point in every target.
    assert.match(body("label"), /BigInt\(\[\.\.\.\(s \+ t\)\]\.length\)/);
    assert.match(body("label"), /pymthegCompareText\(s, t\) < 0/);
    assert.ok(go.includes("utf8.RuneCountInString("), go);
    assert.ok(rust.includes(".chars().count()"), rust);
    assert.ok(
      rust.includes(
        "b[usize::try_from(num_bigint::BigInt::from(num_bigint::BigInt::from(1u64))).unwrap()..].to_vec()",
      ),
      rust,
    );
    assert.ok(rust.includes('format!("{}{}", s.clone(), t.clone())'), rust);
    assert.ok(rust.includes("d: std::time::Duration"), rust);
    assert.ok(rust.includes("std::time::Duration::from_millis(5000)"), rust);
    // A Duration difference may be negative: TypeScript and Go subtract
    // signed values; Rust's unsigned Duration would panic, so it is withheld.
    assert.match(body("under"), /return \(\(a - b\) < 1000\);/);
    assert.ok(go.includes("((a - b) < 1000 * time.Millisecond)"), go);
    assert.ok(
      rust.includes(
        "Design body not emitted: a Duration difference can be negative",
      ),
      rust,
    );
    // A duration literal the target cannot hold exactly withholds the body:
    // Go's time.Duration ends near 292 years, a number is exact to 2^53 - 1
    // and from_millis takes a u64.
    assert.match(body("horizon"), /return \(a < 9460800000000\);/);
    assert.match(
      result.source,
      /Design body not emitted: the duration 18446744073709551616ms is beyond a TypeScript number/,
    );
    assert.ok(
      go.includes(
        "Design body not emitted: the duration 109500d is beyond Go's time.Duration",
      ),
      go,
    );
    assert.ok(
      rust.includes("std::time::Duration::from_millis(9460800000000)"),
      rust,
    );
    assert.ok(
      rust.includes(
        "Design body not emitted: the duration 18446744073709551616ms is beyond Duration::from_millis",
      ),
      rust,
    );
    // String tests and a code-point slice, in every target.
    assert.ok(
      body("inside").includes(
        'p.startsWith((d + "/")) && p.endsWith(".ts")) && p.includes(d)',
      ),
      body("inside"),
    );
    assert.ok(
      body("rest").includes("pymthegSlice([...id], 3n, "),
      body("rest"),
    );
    assert.ok(go.includes("strings.HasPrefix(p, "), go);
    assert.ok(go.includes("pymthegSlice(id, "), go);
    assert.ok(rust.includes("p.starts_with(("), rust);
    assert.ok(rust.includes("id.chars().collect::<Vec<char>>()["), rust);
    // Membership and quantifiers range over the list's elements.
    assert.ok(
      body("listed").includes(
        "ps.some((item1) => item1 === p) && ps.every((q) => (q > 0n))",
      ),
      body("listed"),
    );
    assert.ok(
      go.includes(
        "pymthegHasInteger(ps, p) && func() bool { for _, q := range ps {",
      ),
      go,
    );
    assert.ok(
      rust.includes("ps.contains(&num_bigint::BigInt::from(p.clone())"),
      rust,
    );
    // Set operations build new sets.
    assert.ok(
      body("known").includes(
        "(s.has(n) && (BigInt(new Set([...s].filter((item) => item !== n)).size) < BigInt(new Set(s).add(n).size)))",
      ),
      body("known"),
    );
    assert.ok(
      go.includes(
        "pymthegSetHas(s, n.String()) && (big.NewInt(int64(len(pymthegMapRemove(s, n.String())))).Cmp(big.NewInt(int64(len(pymthegMapInsert(s, n.String(), struct{}{}))))) < 0)",
      ),
      go,
    );
    // Lists join: the left's elements, then the right's.
    assert.ok(
      body("joined").includes("[...[...a, ...[1n]], ...b]"),
      body("joined"),
    );
    assert.ok(go.includes("slices.Concat(slices.Concat(a, "), go);
    assert.ok(rust.includes("].concat()"), rust);
    // A record update copies the base, then sets the named fields.
    assert.ok(body("bump").includes('{ ...p, "a": 1n }'), body("bump"));
    assert.ok(rust.includes("..p.clone() }"), rust);
    assert.ok(go.includes("A record update is not emitted in Go bodies yet"));
    assert.match(result.source, /amount: bigint/);
    assert.match(result.source, /readonly "id": string/);
    assert.match(result.source, /Effects: remote.Payment/);
    assert.match(result.source, /intentionally left empty/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("generic types, operations and interfaces keep their shape in every target", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-scaffold-"));
  try {
    const file = join(root, "source.pym");
    await writeFile(
      file,
      "type Maybe<T> = Some(T) | Nothing; type Pair<error, errorT, crate, crateT, string, stringT> = { a: error, b: errorT, c: crate, d: crateT, e: string, f: stringT }; type Page<T> = { items: List<T>, next: Maybe<Nat> }; op fetch(cursor: Nat) -> Page<String>; op first<T>(xs: List<T>) -> Maybe<T>; op keep<T>(T: T) -> T; op find(id: Nat) -> Option<String>; op index(m: Map<String, Nat>) -> Nat; op unique(s: Set<Nat>) -> Nat; " +
        "flow sameMap(a: Map<String, Nat>, b: Map<String, Nat>) -> Bool { return a == b; } " +
        "flow tally(m: Map<String, Nat>, k: String) -> Nat { match m.get(k) { Some(n) => { return n; } None => { let more = m.insert(k, 1); return more.size; } } } " +
        "flow sameSet(a: Set<Nat>, b: Set<Nat>) -> Bool { return a == b; } " +
        "flow loops() -> Nat { let mut limit = 1; let mut n = 0; while n < 2 bound limit { n = n + 1; limit = 3; } return n; } " +
        "rule pick(m: Maybe<Nat>) -> Nat = match m { Some(n) => if n > 10 { n } else { 10 }, Nothing => 0 }; " +
        "type Refusal = Shut; flow admit(n: Nat) -> Result<Nat, Refusal> { return if n > 10 { Ok(n) } else { Shut }; } " +
        "interface Sink { op build(size: Nat) -> String; op Build() -> Bool; } type Disk = { root: String }; impl Sink for Disk { op build(size: Nat) -> String; op Build() -> Bool; } op open(s: Sink) -> Unit; " +
        "type Mode = Fast | Slow; impl Sink for Mode { op build(size: Nat) -> String; op Build() -> Bool; } " +
        // Using a concrete value as its interface needs a conversion.
        "flow asSink(d: Disk) -> Sink { return d; } " +
        // A method call on an interface value.
        "flow named(s: Sink) -> String { call s.build(1) as r; return r; } " +
        // Parallel blocks: in turn when nothing suspends, joined otherwise.
        "op label(id: String) -> String; op far(id: String) -> String effects(remote.S); " +
        "flow both(id: String) -> String { parallel { call label(id) as a; call label(id) as b; } return a; } " +
        "flow remote(id: String) -> String effects(remote.S) { parallel { call far(id) as a; call far(id) as b; } return a; } " +
        // A fan-out: the first error is the result.
        "type Fail = Lost; op putOne(id: String) -> Result<Unit, Fail> effects(remote.S); op tagOne(id: String) -> Result<Unit, Fail>; " +
        "flow putAll(ids: List<String>) -> Result<Unit, Fail> effects(remote.S) bound ids <= 4 { parallel for i in ids { call putOne(i) as r; } propagate r; } " +
        "flow tagAll(ids: List<String>) -> Result<Unit, Fail> bound ids <= 4 { parallel for i in ids { call tagOne(i) as r; } propagate r; } " +
        // `?` and a `propagate` in an error arm pass the error on into a
        // Result of another Ok type.
        "flow chain(id: String) -> Result<String, Fail> { call tagOne(id) as r; let u = r?; return Ok(id); } " +
        "flow relay(id: String) -> Result<String, Fail> { call tagOne(id) as r; match r { Ok(u) => { return Ok(id); } _ => { propagate r; } } } " +
        // Branch blocks sharing a bounded channel: send, close, a receiving
        // loop, recv and select.
        "flow piped(ids: List<String>) -> Unit bound ids <= 4 { let q: Channel<String> = channel(2); parallel { branch { for i in ids { send q(i); } close q; } branch { recv q as got; for rest in q { call label(rest); } } branch { select { recv q as x => { } } } } return unit; } " +
        "op ping(id: String) -> Unit; flow pingAll(ids: List<String>) -> Unit bound ids <= 4 { parallel for i in ids { call ping(i) as done; } assert done == unit; } " +
        // Each thread shares the other locals by reference (DB-52).
        "op pair(a: String, b: String) -> Unit; flow pairAll(ids: List<String>, prefix: String) -> Unit bound ids <= 4 { parallel for i in ids { call pair(prefix, i); } } " +
        // Protocol operations: one takes a resource, one is called from a
        // flow that each parallel branch runs.
        "resource Conn { states Open, Closed; initial Open; terminal Closed; Open -> Closed; } machine Desk { state n: Nat in 0..2 = 0; event go when n < 2 { n = n + 1; } invariant ok = n <= 2; } " +
        "op hand(take c: Conn) -> Result<Unit, Fail> effects(remote.S, state.Conn) settles c on (Ok, Lost, Cancelled) protocol Desk { submit go; outcome Ok(unit) when true; outcome Lost when false; }; " +
        "flow handOver(take c: Conn) -> Result<Unit, Fail> effects(remote.S, state.Conn) { call hand(take c) as r; propagate r; } " +
        "op ask(id: String) -> String effects(remote.S) protocol Desk { submit go; outcome id when true; }; " +
        "flow askOne(id: String) -> String effects(remote.S) { call ask(id) as r; return r; } " +
        "flow askBoth(id: String) -> String effects(remote.S) { parallel { call askOne(id) as a; call askOne(id) as b; } return a; }",
    );
    const { ir } = analyseFile(file);
    for (const [target, expected] of [
      [
        "typescript",
        [
          // Renaming a reserved word never collapses two type parameters.
          "export interface Pair<error, errorT, crate, crateT, stringT2, stringT>",
          "export interface Page<T>",
          "fetch(cursor: bigint): Page<string>",
          "first<T>(xs: ReadonlyArray<T>): Maybe<T>",
          "export interface Sink",
          "build(size: bigint): string;",
          "DiskAsSink(self: Disk): Sink",
          "return DiskAsSink(d);",
          "s.build(",
          "none of these calls suspends, so they run in turn",
          "const [a, b] = await Promise.all([far(id), far(id)]);",
          ".map((i) => putOne(i)))",
          '.find((o) => o.tag !== "Ok")',
          // The built-in Option is emitted where the design uses it.
          "find(id: bigint): Option<string>",
          "index(m: ReadonlyMap<string, bigint>): bigint",
          // Two Maps are equal by their entries, not their (empty) own keys.
          "if (a instanceof Map || b instanceof Map) {",
          "unique(s: ReadonlySet<bigint>): bigint",
          "if (a instanceof Set || b instanceof Set)",
          "export type Option<T>",
        ],
      ],
      [
        "go",
        [
          "type Pair[errorT2 any, errorT any, crate any, crateT any, stringT2 any, stringT any] struct",
          "type Page[T any] struct",
          "Fetch(cursor *big.Int) Page[string]",
          "First[T any](xs []T) Maybe[T]",
          // Type and value parameters share one Go namespace.
          "Keep[T any](TValue T) T",
          "type Sink interface",
          "func (self *Disk) Build2(size *big.Int) string",
          "func (self *Disk) Build() bool",
          "var _ Sink = (*Disk)(nil)",
          "type Mode interface { Sink; isMode() }",
          "func (self Mode_Slow) Build() bool",
          "var _ Sink = (Mode)(nil)",
          "return pymthegRef(d)",
          "s.Build2(",
          "var group sync.WaitGroup",
          "a = Far(ctx, id)",
          "groupCtx, cancel := context.WithCancel(ctx)",
          "if err := PutOne(ctx, i); err != nil {",
          "Find(id *big.Int) Option[string]",
          "Index(m map[string]*big.Int) *big.Int",
          // Map lookups build the built-in Option; updates copy the map.
          "if found, ok := m[k]; ok { return Option_Some[*big.Int]{Value: found} }",
          "pymthegMapInsert(m, k, big.NewInt(1))",
          "Unique(s map[string]struct{}) *big.Int",
        ],
      ],
      [
        "rust",
        [
          "pub struct Pair<error, errorT, crateT2, crateT, string, stringT>",
          "pub struct Page<T>",
          "-> Page<std::string::String>",
          "first<T>(xs: std::vec::Vec<T>) -> Maybe<T>",
          "pub trait Sink",
          "impl Sink for Disk",
          "fn build2(&self) -> bool",
          "std::sync::Arc::new(d.clone()) as std::sync::Arc<dyn Sink>",
          "s.build(",
          "s: std::sync::Arc<dyn Sink>",
          "std::thread::scope(|scope| {",
          "need an async runtime's join",
          'let outcome = handle.join().expect("parallel call panicked");',
          "let prefix = &prefix; scope.spawn(move ||",
          "-> Option<std::string::String>",
          "m: std::collections::BTreeMap<std::string::String, num_bigint::BigUint>",
          "std::option::Option::Some(found) => Option::Some(found.clone())",
          "let mut next = m.clone(); next.insert(k.clone(),",
          "s: std::collections::BTreeSet<num_bigint::BigUint>",
        ],
      ],
    ]) {
      const result = scaffold(ir, target, "empty");
      // Only the protocol machine, a specification, has no contract.
      assert.deepEqual(
        result.omitted.map((o) => o.name),
        ["Desk"],
      );
      for (const text of expected)
        assert.ok(result.source.includes(text), text);
      // A loop's bound is read once before the loop, as verification does,
      // in every target (Rust included: no statement is dropped).
      assert.match(
        result.source,
        {
          typescript: /if \(iterations\d*\+\+ >= bound\d*\)/,
          go: /iterations\d*\.Cmp\(bound\d*\) >= 0/,
          rust: /if iterations\d* >= bound\d* \{/,
        }[target],
      );
      // Channels: the target's own bounded queue, branches run at once.
      for (const text of {
        typescript: [
          "export async function piped(",
          "pymthegChannel(2n)",
          "await Promise.all([",
          "await pymthegSend(q, i);",
          "pymthegClose(q);",
          "const got: Option<string> = await pymthegRecv(q);",
          'if (pymthegReady(q, "recv")) {',
        ],
        go: [
          "q := make(chan string, 2)",
          "go func() {",
          "q <- i",
          "close(q)",
          "for rest := range q {",
          "gotReceived, ok := <-q",
          "case xReceived, ok2 := <-q:",
        ],
        rust: [
          "let q: PymthegChannel<std::string::String> = pymtheg_channel(2usize);",
          "std::thread::scope(|scope| {",
          "pymtheg_until(|| pymtheg_try_send(&q, &sent));",
          "pymtheg_close(&q);",
          "pymtheg_until(|| pymtheg_try_recv(&q))",
          "fn pymtheg_try_recv<T>(",
        ],
      }[target])
        assert.ok(result.source.includes(text), text);
      // Each passes the error on, rebuilt in the flow's own result type.
      for (const flow of ["chain", "relay"])
        assert.match(
          result.source,
          {
            typescript: new RegExp(
              `function ${flow}\\(id: string\\): Result<string, Fail> \\{[^]*?case "Lost": \\{\\s*return \\{ tag: "Lost" \\};`,
            ),
            go: new RegExp(
              `func ${flow[0].toUpperCase() + flow.slice(1)}\\(id string\\) \\(string, error\\) \\{[^]*?return \\*new\\(string\\), Fail_Lost\\{\\}`,
            ),
            rust: new RegExp(
              `fn ${flow}\\([^)]*\\) -> std::result::Result<std::string::String, Fail> \\{[^]*?Err\\(Fail::Lost\\) => \\{\\s*return Err\\(Fail::Lost\\);`,
            ),
          }[target],
          flow,
        );
      // `match` and `if` used as values keep the design's arms.
      assert.match(
        result.source,
        {
          typescript:
            /case "Some": \{ const n = matched\d*\.value; return \(\(n > 10n\) \? n : 10n\); \}/,
          go: /func\(\) \*big\.Int \{/,
          rust: /\(match m\.clone\(\) \{ Maybe::Some\(mut n\) => \{ /,
        }[target],
      );
      // A Result chosen by a conditional: Go returns (value, error) per branch.
      if (target === "go")
        assert.match(
          result.source,
          /return n, nil\n\s*\} else \{\n\s*return \*new\(\*big\.Int\), Refusal_Shut\{\}/,
        );
    }
    // A Go interface cannot hold a generic operation, so contracts are incomplete.
    assert.deepEqual(
      scaffold(ir, "go", "empty", "contracts").omitted.map((o) => o.name),
      ["Desk", "first", "keep"],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("a missing body decision preserves a declared signature and its open obligation", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-scaffold-"));
  try {
    const file = join(root, "source.pym");
    await writeFile(
      file,
      // Built-in names in comments and strings add no built-in types.
      '// Option and Map are only words here.\nflow missing() -> Unit { unknown "how does this work? Option?"; } rule independent(n: Nat) -> Bool = n > 0;',
    );
    const { ir } = analyseFile(file);
    const result = scaffold(ir);
    assert.ok(!result.omitted.some((x) => x.name === "missing"));
    assert.match(result.source, /function missing/);
    assert.match(result.source, /Open decision:.*how does this work/);
    assert.match(result.source, /function independent/);
    assert.ok(!/type Option/.test(result.source), result.source);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("an unresolved signature type is still omitted", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-unresolved-output-"));
  try {
    const file = join(root, "main.pym");
    await writeFile(file, "flow broken(x: MissingType) -> Unit {}");
    const output = scaffold(analyseFile(file).ir);
    assert.ok(output.omitted.some((d) => d.name === "broken"));
    assert.doesNotMatch(output.source, /function broken/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const target of ["typescript", "rust", "go"]) {
  test(`${target} defaults to fail-fast for every callable and retains optional empty bodies`, async () => {
    const root = await mkdtemp(join(tmpdir(), "pym-stubs-"));
    try {
      const file = join(root, "source.pym");
      await writeFile(file, "op flag() -> Bool; op finish() -> Unit;");
      const { ir } = analyseFile(file);
      const result = scaffold(ir, target);
      assert.equal(result.implementation, "fail-fast");
      assert.equal(
        result.source.match(
          /(?:throw new Error|todo!|panic)\("Not implemented"\)/g,
        )?.length,
        2,
      );
      const empty = scaffold(ir, target, "empty");
      assert.equal(empty.implementation, "empty");
      assert.doesNotMatch(empty.source, /(?:throw new Error|todo!|panic)\(/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("generated TypeScript fails immediately instead of returning a fabricated value or silently completing Unit", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pym-stub-runtime-"));
  try {
    const file = join(root, "source.pym");
    // `busy` always answers Busy, so a retry runs its whole wait schedule.
    await writeFile(
      file,
      `op enabled() -> Bool; op finish() -> Unit;
type E = Busy;
flow busy() -> Result<Unit, E> effects(remote.S) { return Busy; }
flow spaced() -> Result<Unit, E> effects(remote.S) {
  retry 4 on Busy backoff 1s..2s { call busy() as r; match r { Ok(v) => { return Ok(unit); } Busy => { } } }
  return Busy;
}
flow limited() -> Result<Unit, E> effects(remote.S) {
  retry 10 on Busy backoff 1s..4s within 6s { call busy() as r; match r { Ok(v) => { return Ok(unit); } Busy => { } } }
  return Busy;
}
flow pause() -> Unit {
  retry 2 on Busy backoff 1s { call busy() as r; match r { Ok(v) => { return unit; } Busy => { } } }
  return unit;
}
type Narrow = Lost | Late; type Wide = Lost | Late | Gone;
flow widen(start: Result<Unit, Narrow>) -> Result<Unit, Wide> {
  let mut r = start;
  match r { Ok(v) => { return Ok(unit); } Lost => { r = Late; propagate r; } Late => { propagate r; } }
}
type Signed = Int in 3..7; type Count = Nat in 0..10;
flow falls(start: Result<Signed, Narrow>, rest: Result<Signed, Narrow>) -> Result<Count, Narrow> {
  let mut r = start;
  match r { Ok(v) => { return Ok(v); } Lost => { r = rest; propagate r; } Late => { propagate r; } }
}
flow maybe(start: Result<Signed, Narrow>, c: Bool, d: Bool) -> Result<Count, Narrow> {
  let mut r = start;
  if c { r = Late; }
  for i in 0 { r = Late; }
  if d { r = Lost; } else { for i in 1 { if c { propagate r; } } }
  propagate r;
}
flow only(start: Result<Bool, Narrow>, c: Bool) -> Result<Bool, Wide> {
  let mut r = start;
  if c { r = Late; } else { let v = r?; return Ok(v); }
  let late = match r { Ok(v) => v, Lost => false, Late => true };
  if late { match r { Ok(v) => { r = Lost; propagate r; } Lost => { return Gone; } Late => { propagate r; } } }
  propagate r;
}
type Other = Odd(Nat);
flow twice(a: Result<Bool, Narrow>, b: Result<Nat, Other>, c: Bool) -> Nat {
  if c { let mut r = a; r = Late; match r { Ok(v) => { return 1; } Lost => { return 2; } Late => { return 3; } } }
  else { let r = b; match r { Ok(v) => { return v; } Odd(n) => { return n; } } }
}
flow each(a: Result<Bool, Narrow>, bs: List<Result<Nat, Other>>) -> Nat {
  if bs.count == 0 { let mut r = a; r = Late; let n = match r { Ok(v) => 1, Lost => 2, Late => 3 }; return n; }
  for r in bs { match r { Ok(v) => { return v; } Odd(n) => { return n; } } }
  return 0;
}
type Point = { x: String };
type Shape = Dot(Point) | Row(List<Point>);
flow item(p: Point, q: Point) -> List<Bool> {
  if p.x == "a" { let x = "a"; if x != "a" { return []; } }
  return [p == q, [p] == [q], q in [p], all(x in [p], x == q)];
}
flow nothing(xs: List<Point>) -> List<Point> {
  let e = [];
  if xs == e { return []; }
  return e;
}
flow one<T>(a: T, b: T) -> Bool { return a == b; }
flow keep<T>(v: T) -> T { return v; }
flow kept() -> List<Nat> { call keep([]) as none; return none; }
flow rows() -> Bool {
  let s: Shape = Row([]);
  let d: Shape = Dot(Point { x: "a" });
  call one(s, d) as same;
  if same { return false; }
  return all(x in [s], match x { Dot(p) => false, Row(ps) => true });
}
flow again(s: Shape) -> String {
  match s { Dot(p) => { return p.x; } _ => { } }
  match s { Row(ps) => { return "row"; } Dot(p) => { return "dot"; } }
}
flow append<T>(xs: List<T>, v: T) -> List<T> { return xs + [v]; }
flow first() -> List<Nat> { call append([], 3) as xs; return xs; }
type U8 = Nat in 0..255;
type Positive = Nat in 1..255;
flow addU8(a: U8, b: U8) -> U8 { return a + b; }
flow firstIndex(n: Positive) -> Nat { for i in n { let v: Positive = i; return v; } return n; }
flow cb() -> Unit { call ca(); return unit; }
flow ca() -> Unit { call cc(); call pause(); return unit; }
flow cc() -> Unit { call cb(); return unit; }`,
    );
    const { ir } = analyseFile(file);
    const source = scaffold(ir).source;
    const js = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    }).outputText;
    const generated = await import(
      "data:text/javascript;base64," + Buffer.from(js).toString("base64")
    );
    assert.throws(() => generated.enabled(), /Not implemented/);
    // A ranged result fails when it leaves its range, before any later step.
    assert.deepEqual(
      [
        generated.addU8(254n, 1n),
        (() => {
          try {
            return generated.addU8(255n, 1n);
          } catch (error) {
            return error.message;
          }
        })(),
      ],
      [255n, "The result of + is 256, outside 0..255"],
    );
    // A counted loop's index is a plain Nat: converting it is checked.
    assert.throws(
      () => generated.firstIndex(1n),
      /The value converted to Positive is 0, outside 1\.\.255/,
    );
    // Propagating a value assigned in a match arm passes the new value on,
    // and the generated module type-checks strictly.
    assert.equal(generated.widen({ tag: "Lost" }).tag, "Late");
    // Also an Ok of another type that fits, where it is not known to be an
    // error any more.
    const six = { tag: "Ok", value: 6n };
    assert.deepEqual(generated.falls({ tag: "Lost" }, six), six);
    assert.equal(generated.falls({ tag: "Late" }, six).tag, "Late");
    assert.deepEqual(generated.first(), [3n]);
    // Compared by what they hold, also under the name of something else that
    // is over; and a list of nothing is one of whatever it is used as.
    const [a, b] = [{ x: "a" }, { x: "a" }];
    assert.deepEqual(
      [
        generated.item(a, b),
        generated.item(a, { x: "b" }),
        generated.nothing([a]),
        generated.again({ tag: "Row", value: [] }),
        generated.rows(),
      ],
      [[true, true, true, true], [false, false, false, false], [], "row", true],
    );
    // One name, for two things in two blocks.
    const odd = { tag: "Odd", value: 7n };
    assert.deepEqual(
      [
        generated.twice(six, odd, true),
        generated.twice(six, odd, false),
        generated.each(six, []),
        generated.each(six, [odd]),
      ],
      [3n, 7n, 3n, 7n],
    );
    // What a branch or a loop would have given it, it has only if that ran.
    assert.deepEqual(
      [
        generated.maybe(six, false, false),
        generated.maybe(six, false, true).tag,
        generated.maybe(six, true, false).tag,
        generated.maybe({ tag: "Lost" }, true, false).tag,
      ],
      [six, "Lost", "Late", "Late"],
    );
    const typed = join(root, "generated.ts");
    await writeFile(typed, source);
    const program = ts.createProgram([typed], {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
    });
    assert.deepEqual(
      ts
        .getPreEmitDiagnostics(program)
        .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
      [],
    );
    assert.throws(() => generated.finish(), /Not implemented/);
    // Retries wait their backoff (1s, 2s, 2s) and `within` stops further
    // attempts, on a controlled clock: nothing here really sleeps.
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
    const elapsed = async (run, ms) => {
      let done = false;
      run().then(() => (done = true));
      const settled = [];
      for (let at = 0; at <= ms; at++) {
        for (let i = 0; i < 20; i++) await Promise.resolve();
        settled.push(done);
        if (at < ms) t.mock.timers.tick(1);
      }
      return settled.indexOf(true);
    };
    assert.equal(await elapsed(generated.spaced, 6000), 5000);
    // Waits 1s, 2s and 4s: at 7s no attempt starts, since 6s have passed.
    assert.equal(await elapsed(generated.limited, 9000), 7000);
    t.mock.timers.reset();
    // A woken wait leaves every channel it waited on: a select looping over
    // a busy and an idle channel leaves nothing behind on the idle one.
    const channels = await import(
      "data:text/javascript;base64," +
        Buffer.from(
          ts.transpileModule(
            typeScriptHelpers.pymthegChannel.join("\n") +
              "\nexport { pymthegChannel, pymthegWait, pymthegPut, pymthegTake };",
            {
              compilerOptions: {
                target: ts.ScriptTarget.ES2022,
                module: ts.ModuleKind.ESNext,
              },
            },
          ).outputText,
        ).toString("base64")
    );
    const busy = channels.pymthegChannel(1n),
      idle = channels.pymthegChannel(1n);
    for (let i = 0; i < 3; i++) {
      const woken = channels.pymthegWait([busy, idle]);
      channels.pymthegPut(busy, i);
      await woken;
      channels.pymthegTake(busy);
    }
    assert.deepEqual([busy.waiters.length, idle.waiters.length], [0, 0]);
    // Go and Rust run the same schedule.
    const go = scaffold(ir, "go").source,
      rust = scaffold(ir, "rust").source;
    assert.ok(go.includes("case <-time.After(wait):"), go);
    assert.ok(
      go.includes("if time.Since(started) >= 6000 * time.Millisecond {"),
      go,
    );
    assert.ok(rust.includes("pymtheg_sleep(wait).await;"), rust);
    assert.ok(rust.includes("async fn pymtheg_sleep("), rust);
    // A recursive cycle suspends as a whole when one member waits (cb -> ca
    // -> cc -> cb, ca waits in pause): every member is async, Go passes the
    // caller's context round the cycle, and Rust boxes the recursive call.
    assert.deepEqual(
      [
        ["cb", "ca", "cc"].filter(
          (name) => !source.includes(`export async function ${name}(`),
        ),
        go.includes("context.TODO()"),
        rust.includes("Box::pin(cb()).await"),
      ],
      [[], false, true],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Rust parameter names use collision-safe snake case for stubs and traits", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-rust-params-"));
  try {
    const file = join(root, "source.pym");
    await writeFile(
      file,
      "op charge(orderId: String, order_id: String) -> Bool;",
    );
    const ir = analyseFile(file).ir;
    for (const mode of ["stubs", "contracts"]) {
      const output = scaffold(ir, "rust", "fail-fast", mode).source;
      assert.match(
        output,
        /order_id2: std::string::String, order_id: std::string::String/,
      );
      assert.doesNotMatch(output, /orderId:/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Rust names preserve existing spellings across normalization and stay idiomatic", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-rust-names-"));
  try {
    const file = join(root, "source.pym");
    await writeFile(
      file,
      "type Input = { orderId: String, order_id: String }; op takeOrder(orderId: String, order_id: String) -> Bool; op take_order(order_id: String) -> Bool;",
    );
    for (const mode of ["stubs", "contracts"]) {
      const output = scaffold(
        analyseFile(file).ir,
        "rust",
        "fail-fast",
        mode,
      ).source;
      assert.match(output, /fn take_order2\(/);
      assert.match(output, /fn take_order\(/);
      assert.match(
        output,
        /order_id2: std::string::String, order_id: std::string::String/,
      );
      assert.match(output, /pub order_id2: std::string::String/);
      assert.match(output, /pub order_id: std::string::String/);
      assert.doesNotMatch(output, /(?:pub |fn )orderId|fn takeOrder/);
    }
    await writeFile(
      file,
      "op send(class: String, classValue: String) -> Bool;",
    );
    const tsOutput = scaffold(analyseFile(file).ir, "typescript").source;
    assert.match(tsOutput, /classValue2: string, classValue: string/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const fixture = (name) =>
  resolve("test/fixtures/contracts-mixed-file", name + ".pym");
const options = {
  typescript: {
    target: "typescript",
    contractsModule: "./contracts",
    implementationModule: "./implementation",
    implementationType: "Kettle",
  },
  go: { target: "go", implementationType: "*Kettle" },
  rust: {
    target: "rust",
    contractsModule: "crate::contracts",
    implementationType: "crate::Kettle",
  },
};
const contracts = (name, target) =>
  scaffold(analyseFile(fixture(name)).ir, target, "fail-fast", "contracts");

test("a machine is typed as not contract material; unresolved contracts are not", () => {
  const mixed = contractDocument(analyseFile(fixture("mixed")).ir);
  assert.deepEqual(mixed.declarations.map((d) => d.name).sort(), [
    "BoilError",
    "Reading",
    "boil",
    "readTemperature",
  ]);
  assert.deepEqual(mixed.omitted, [
    {
      name: "Kettle",
      reason:
        "Behavioural machines are specifications, not callable implementation contracts.",
      applicability: "not-contract-material",
    },
  ]);
  const unresolved = contractDocument(analyseFile(fixture("unresolved")).ir);
  const boil = unresolved.omitted.find((o) => o.name === "boil");
  assert.ok(boil, JSON.stringify(unresolved.omitted));
  assert.equal(boil.applicability, undefined);
  assert.equal(
    unresolved.omitted.find((o) => o.name === "Kettle")?.applicability,
    "not-contract-material",
  );
});

test("each target's implementation check names the machine it does not cover, and refuses unresolved contracts", () => {
  for (const target of ["go", "typescript", "rust"]) {
    const output = contracts("mixed", target);
    const check = emitImplementationCheck(output, options[target]);
    assert.equal(check.guarantee, "compiler-input-only");
    assert.deepEqual(
      check.notChecked.map((o) => o.name),
      ["Kettle"],
    );
    assert.match(
      check.source,
      /^\/\/ Not part of this contract check \(behaviour, not interface contracts\): Kettle\.$/m,
    );
    assert.match(check.instructions, /Not part of this contract check: Kettle/);
    assert.equal(output.symbols.length, 4);
    assert.throws(
      () =>
        emitImplementationCheck(
          contracts("unresolved", target),
          options[target],
        ),
      /Generate complete contracts before creating an implementation check\. 1 contract declaration is unresolved or unsupported: boil \(/,
    );
  }
});

test("an omission without the explicit marker refuses, so plugin and legacy omissions fail closed", () => {
  const output = contracts("mixed", "go");
  const withLegacy = {
    ...output,
    omitted: [
      ...output.omitted,
      { name: "Kettle", reason: "Plugin could not represent this." },
    ],
  };
  assert.throws(
    () => emitImplementationCheck(withLegacy, options.go),
    /unresolved or unsupported: Kettle \(Plugin could not represent this\.\)/,
  );
});

test("a machine-only file has no contracts to check and refuses instead of emitting a vacuous check", () => {
  assert.throws(
    () => emitImplementationCheck(contracts("machine-only", "go"), options.go),
    /no interface contracts to check: Kettle describe behaviour/,
  );
});

test("contract baselines keep counting machines as incomplete coverage, in the unchanged v1 shape", () => {
  const manifest = contracts("mixed", "go").contractManifest;
  assert.deepEqual(manifest.omitted, [
    {
      name: "Kettle",
      reason:
        "Behavioural machines are specifications, not callable implementation contracts.",
    },
  ]);
  assert.deepEqual(readContractManifest(manifest), manifest);
  // A plugin manifest that copies the document omission verbatim stays readable.
  readContractManifest({
    ...manifest,
    omitted: [
      { ...manifest.omitted[0], applicability: "not-contract-material" },
    ],
  });
});

test("CLI emits the Go check for a mixed file and refuses the unresolved file", () => {
  const run = (name, json) =>
    spawnSync(
      process.execPath,
      [
        resolve("dist/cli/main.js"),
        "scaffold",
        fixture(name),
        "--mode",
        "contracts",
        "--target",
        "go",
        "--implementation",
        "*Kettle",
        ...(json ? ["--format", "json"] : []),
      ],
      { encoding: "utf8" },
    );
  const ok = run("mixed", true);
  assert.equal(ok.status, 0, ok.stderr);
  // The plain scaffold is complete: the machine is a specification, not an
  // omitted contract.
  const plain = spawnSync(
    process.execPath,
    [resolve("dist/cli/main.js"), "scaffold", fixture("mixed")],
    { encoding: "utf8" },
  );
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(
    plain.stderr,
    /Omitted Kettle: Behavioural machines are specifications/,
  );
  const out = JSON.parse(ok.stdout);
  assert.match(out.source, /var _ PymthegContracts = \(\*Kettle\)\(nil\)/);
  assert.deepEqual(
    out.notChecked.map((o) => o.name),
    ["Kettle"],
  );
  const refused = run("unresolved", false);
  assert.equal(refused.status, 3);
  assert.equal(refused.stdout, "");
  assert.match(refused.stderr, /without errors/);
});
