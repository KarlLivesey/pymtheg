// SPDX-License-Identifier: MIT
// Evaluate written call tokens against one compilation's driver facts.
//
// node receipt.mjs <facts.json> <candidates.jsonl> <checkout> [details.jsonl]
//   [definitions-dir]
//
// A candidate names a file relative to the Cargo workspace root, the byte
// range of one written callee token, its spelling, and the offered checkout
// declaration (file, byte range and name). The report prints aggregate
// counts. The optional fourth argument receives one decision per candidate
// for scratch inspection; it can contain corpus paths and is not evidence.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { loadDefinitions } from "./definitions.mjs";

const [factsPath, candidatesPath, checkout, detailsPath, definitionsDir] =
  process.argv.slice(2);
// Optional: definition facts from the defining crates' own compilations.
const proven = definitionsDir
  ? loadDefinitions(definitionsDir, checkout)
  : undefined;
const facts = JSON.parse(readFileSync(factsPath, "utf8"));
const candidates = readFileSync(candidatesPath, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line));
assert.equal(facts.compiler, "1.98.1 (48a229cea 2026-09-01)");
assert.equal(facts.test, true);

const builtinTest = (expn) =>
  expn.kind === "Macro(Attr, test)" &&
  expn.macro?.crate === "core" &&
  expn.macro.path === "::macros::builtin::test";
const standardCrates = new Set(["core", "std", "alloc"]);
// Compiler file names can contain `..` after a `#[path]` module.
const norm = (place) =>
  place?.file && !place.file.startsWith("/")
    ? { ...place, file: posix.normalize(place.file) }
    : place;
const key = (file, lo, hi) => `${file}\u0000${lo}\u0000${hi}`;

const md5 = new Map();
for (const { file, hash } of facts.files) {
  const match = /kind: (\w+), value: \[([0-9, ]+)\]/.exec(hash);
  if (!match || file.startsWith("/")) continue;
  const bytes = match[2].split(", ").map(Number);
  assert.equal(match[1], "Md5", file);
  md5.set(
    posix.normalize(file),
    Buffer.from(bytes.slice(0, 16)).toString("hex"),
  );
}
const segments = new Map();
for (const [file, lo, hi, names] of facts.segments) {
  const k = key(posix.normalize(file), lo, hi);
  segments.set(k, [...(segments.get(k) ?? []), ...names]);
}
for (const call of facts.calls) {
  call.token = norm(call.token);
  if (call.target.ident) call.target.ident = norm(call.target.ident);
}
for (const owner of facts.owners) owner.span = norm(owner.span);
for (const expn of facts.expansions)
  expn.rootCallSite = norm(expn.rootCallSite);
const owners = new Map(facts.owners.map((owner) => [owner.owner, owner]));
const calls = new Map();
const registrations = new Map();
for (const call of facts.calls) {
  if (!call.token.file) continue;
  const k = key(call.token.file, call.token.lo, call.token.hi);
  if (!calls.has(k)) calls.set(k, []);
  calls.get(k).push(call);
  // A builtin test descriptor is a const whose closure calls the retained
  // fn. Both come from the same builtin test expansion.
  if (!/::\{closure#\d+\}$/.test(call.owner) || !call.target.def) continue;
  const descriptor = owners.get(call.owner.replace(/::\{closure#\d+\}$/, ""));
  const fn = owners.get(call.target.def.path);
  if (
    descriptor?.kind.startsWith("Const") &&
    fn?.kind === "Fn" &&
    builtinTest(descriptor.definitionChain[0] ?? {}) &&
    descriptor.definitionChain[0].id === fn.definitionChain[0]?.id
  )
    registrations.set(
      call.target.def.path,
      (registrations.get(call.target.def.path) ?? 0) + 1,
    );
}
const sourceMd5 = new Map();
const sourceSha256 = new Map();
function source(file) {
  if (!sourceMd5.has(file)) {
    const bytes = readFileSync(join(checkout, file));
    sourceMd5.set(file, createHash("md5").update(bytes).digest("hex"));
    sourceSha256.set(file, createHash("sha256").update(bytes).digest("hex"));
  }
  return { md5: sourceMd5.get(file), sha256: sourceSha256.get(file) };
}
const inside = (outer, file, lo, hi) =>
  outer?.file === file && outer.lo <= lo && hi <= outer.hi;

function decide(candidate) {
  const { file, byteStart: lo, byteEnd: hi } = candidate;
  const failures = [];
  const fail = (reason) => failures.push(reason);
  const digest = source(file);
  if (!md5.has(file)) fail("file-not-in-compilation");
  else if (md5.get(file) !== digest.md5) fail("compiler-source-digest");
  if (candidate.textSha256 && candidate.textSha256 !== digest.sha256)
    fail("captured-source-digest");
  const found = calls.get(key(file, lo, hi)) ?? [];
  const uses = segments.get(key(file, lo, hi)) ?? [];
  if (!uses.length) fail("token-absent-from-hir");
  else if (!found.length) fail("no-direct-call-at-token");
  if (found.length > 1 || uses.length > 1) fail("token-not-unique");
  const [call] = found;
  const out = { stack: [], passes: [], target: null };
  if (call) {
    if (call.snippet !== call.name || call.name !== candidate.targetName)
      fail("written-spelling");
    if (call.qself || call.segments !== 1) fail("not-unqualified");
    // The immediate fn owner: a closure belongs to its enclosing fn.
    let ownerPath = call.owner;
    while (owners.get(ownerPath)?.kind === "Closure")
      ownerPath = ownerPath.replace(/::\{closure#\d+\}$/, "");
    const owner = owners.get(ownerPath);
    out.inClosure = ownerPath !== call.owner;
    const chain = owner?.definitionChain ?? [];
    if (owner?.kind !== "Fn") fail("owner-not-fn");
    if (!chain.length || !builtinTest(chain[0])) fail("owner-not-builtin-test");
    if (chain.length !== 1) fail("owner-expansion-stack");
    // The graph's source symbol and the compiler's fn owner start together.
    if (
      candidate.owner &&
      (owner?.span.file !== file ||
        owner.span.lo !== candidate.owner.byteStart ||
        owner.owner.split("::").at(-1).replace(/#\d+$/, "") !==
          candidate.owner.name)
    )
      fail("owner-mismatch");
    // The registered test fn is the owner or an enclosing fn produced by
    // the same builtin test expansion. Nested fns stay inside its tokens.
    let registered = ownerPath;
    while (registered && registrations.get(registered) === undefined) {
      const parent = registered.replace(/::[^:]+$/, "");
      if (parent === registered) break;
      registered = parent;
    }
    const test = owners.get(registered);
    if (
      registrations.get(registered) !== 1 ||
      test?.kind !== "Fn" ||
      test.definitionChain.length !== 1 ||
      test.definitionChain[0].id !== chain[0]?.id
    )
      fail("test-registration");
    out.nested = registered !== ownerPath;
    out.test = registered;
    // Every expansion invoked at a source site enclosing the token, other
    // than the owner's own builtin test expansion.
    const ownIds = new Set(chain.map(({ id }) => id));
    const enclosing = out.stack;
    for (const expn of facts.expansions)
      if (
        !ownIds.has(expn.id) &&
        inside(expn.rootCallSite, file, lo, hi) &&
        expn.rootCallSite.root
      ) {
        // The pinned standard-import and test-harness passes add items and
        // re-mark test names. They do not rewrite function bodies.
        if (/^AstPass\((StdImports|TestHarness)\)$/.test(expn.kind))
          out.passes.push(expn.kind);
        else enclosing.push(expn);
      }
    const enclosingIds = new Set(enclosing.map(({ id }) => id));
    if (call.markedAncestors.some((id) => !enclosingIds.has(id)))
      fail("unaccounted-expansion");
    const nonStandard = enclosing.filter(
      (expn) =>
        !expn.kind.startsWith("Desugaring(") &&
        !standardCrates.has(expn.macro?.crate),
    );
    if (nonStandard.length) fail("non-standard-macro-in-stack");
    const target = call.target;
    out.target = target.def ?? null;
    if (target.res !== "Fn" || target.def?.kind !== "Fn")
      fail("target-not-free-fn");
    else if (!target.ident?.file || target.ident.file.startsWith("/"))
      fail("target-not-in-checkout");
    else if (
      !target.ident.root ||
      (target.definitionChain.length &&
        !(
          target.definitionChain.length === 1 &&
          target.definitionChain[0].id === chain[0]?.id
        ))
    )
      fail("target-generated");
    // Metadata omits a function's defining expansion, so a target in
    // another crate needs that crate's own definition facts.
    else if (proven && !target.local && !proven(target))
      fail("target-definition-unproven");
    out.crossCrate = target.local === false;
    // A fn defined by the owner's own builtin test expansion is a written
    // item nested in the retained test fn: that expansion emits only the
    // input item, a descriptor const and an `extern crate test`.
    out.targetInTest = target.definitionChain?.length === 1;
    const offers = candidate.offers ?? [];
    if (offers.length !== 1) fail("offer-count");
    else if (
      !target.ident?.file ||
      offers[0].file !== target.ident.file ||
      offers[0].byteStart > target.ident.lo ||
      target.ident.hi > offers[0].byteEnd ||
      offers[0].name !== target.def?.path.split("::").at(-1)
    )
      fail("offer-target-mismatch");
  }
  const macros = out.stack.filter(({ kind }) => kind.startsWith("Macro("));
  const tier = failures.length
    ? null
    : macros.length
      ? "standard-macro-stack"
      : "plain";
  return {
    candidate: candidate.id ?? `${file}:${lo}`,
    tier,
    failures,
    stack: out.stack.map(({ kind, macro }) =>
      macro ? `${macro.crate}${macro.path}` : kind,
    ),
    target: out.target,
    inClosure: out.inClosure ?? false,
    nestedFn: out.nested ?? false,
    targetInTest: out.targetInTest ?? false,
    crossCrate: out.crossCrate ?? false,
    test: out.test ?? null,
    desugaring: out.stack.some(({ kind }) => kind.startsWith("Desugaring(")),
  };
}
const decisions = candidates.map(decide);
const bump = (counts, k) => (counts[k] = (counts[k] ?? 0) + 1);
const tiers = {};
const firstFailure = {};
const anyFailure = {};
const stacks = {};
const acceptedShapes = {};
const acceptedTests = new Set();
const acceptedTargets = new Set();
for (const d of decisions) {
  bump(tiers, d.tier ?? "withheld");
  if (d.failures.length) bump(firstFailure, d.failures[0]);
  for (const f of new Set(d.failures)) bump(anyFailure, f);
  if (d.tier) {
    bump(stacks, d.stack.join(" > ") || "(none)");
    acceptedTests.add(d.test);
    acceptedTargets.add(`${d.target.crate}${d.target.path}`);
    for (const flag of ["inClosure", "nestedFn", "targetInTest", "desugaring"])
      if (d[flag]) bump(acceptedShapes, flag);
    if (proven && d.crossCrate) bump(acceptedShapes, "crossCrateProven");
  }
}
if (detailsPath)
  writeFileSync(
    detailsPath,
    decisions.map((d) => JSON.stringify(d)).join("\n") + "\n",
  );
console.log(
  JSON.stringify(
    {
      compiler: facts.compiler,
      crate: facts.crate,
      candidates: decisions.length,
      tiers,
      firstFailure,
      anyFailure,
      acceptedStacks: stacks,
      acceptedShapes,
      acceptedDistinct: {
        registeredTests: acceptedTests.size,
        targets: acceptedTargets.size,
      },
      compiledFiles: md5.size,
      hirCalls: facts.calls.length,
      expansions: facts.expansions.length,
    },
    null,
    2,
  ),
);
