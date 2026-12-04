// SPDX-License-Identifier: MIT
// Classify written `Type::name(..)` calls by the compiler's resolution and
// try the receipt for concrete inherent associated functions.
//
// node inherent.mjs <facts.json> <candidates.jsonl> <checkout> <definitions-dir>
//   [details.jsonl]
//
// Candidates are written qualified paths, as for qualified.mjs. Only those
// whose whole range is a type-relative call are classified. A receipt
// needs a directly written inherent associated fn, a written self type that
// names a nominal type, one use of every path token, the native-test proof,
// no macro, definition facts, and one matching unconditional graph offer.
// The report prints aggregate counts. Details are for scratch inspection.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { loadDefinitions } from "./definitions.mjs";

const [factsPath, candidatesPath, checkout, definitionsDir, detailsPath] =
  process.argv.slice(2);
assert.ok(definitionsDir, "definition facts are required");
const proven = loadDefinitions(definitionsDir, checkout);
const facts = JSON.parse(readFileSync(factsPath, "utf8"));
const candidates = readFileSync(candidatesPath, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line));
assert.equal(facts.compiler, "1.98.1 (48a229cea 2026-09-01)");
assert.equal(facts.test, true);

const builtinTest = (expn) =>
  expn?.kind === "Macro(Attr, test)" &&
  expn.macro?.crate === "core" &&
  expn.macro.path === "::macros::builtin::test";
const norm = (place) =>
  place?.file && !place.file.startsWith("/")
    ? { ...place, file: posix.normalize(place.file) }
    : place;
const key = (file, lo, hi) => `${file}\u0000${lo}\u0000${hi}`;
const inside = (outer, file, lo, hi) =>
  outer?.file === file && outer.lo <= lo && hi <= outer.hi;
const selectedConditions = new Set(["test"]);
const moduleKeywords = new Set(["crate", "self", "super", "{{root}}"]);
const nominal = new Set(["Struct", "Enum", "Union"]);

const md5 = new Map();
for (const { file, hash } of facts.files) {
  const match = /kind: (\w+), value: \[([0-9, ]+)\]/.exec(hash);
  if (!match || file.startsWith("/")) continue;
  assert.equal(match[1], "Md5", file);
  const bytes = match[2].split(", ").map(Number);
  md5.set(
    posix.normalize(file),
    Buffer.from(bytes.slice(0, 16)).toString("hex"),
  );
}
const uses = new Map();
for (const [file, lo, hi, count] of facts.segmentUses) {
  const k = key(posix.normalize(file), lo, hi);
  uses.set(k, (uses.get(k) ?? 0) + count);
}
const owners = new Map(facts.owners.map((owner) => [owner.owner, owner]));
for (const owner of facts.owners) owner.span = norm(owner.span);
for (const expn of facts.expansions)
  expn.rootCallSite = norm(expn.rootCallSite);
const byPath = new Map();
const add = (place, value) => {
  if (!place?.file) return;
  const k = key(place.file, place.lo, place.hi);
  if (!byPath.has(k)) byPath.set(k, []);
  byPath.get(k).push(value);
};
for (const call of facts.calls) add(norm(call.path), { kind: "resolved" });
for (const call of facts.typeRelativeCalls) {
  call.path = norm(call.path);
  call.token = norm(call.token);
  if (call.target?.ident) call.target.ident = norm(call.target.ident);
  if (call.qself.kind === "path")
    for (const segment of call.qself.segments)
      segment.span = norm(segment.span);
  add(call.path, { kind: "type-relative", call });
}
const registrations = new Map();
for (const call of facts.calls) {
  if (!/::\{closure#\d+\}$/.test(call.owner) || !call.target.def) continue;
  const descriptor = owners.get(call.owner.replace(/::\{closure#\d+\}$/, ""));
  const fn = owners.get(call.target.def.path);
  if (
    descriptor?.kind.startsWith("Const") &&
    fn?.kind === "Fn" &&
    builtinTest(descriptor.definitionChain[0]) &&
    descriptor.definitionChain[0].id === fn.definitionChain[0]?.id
  )
    registrations.set(
      call.target.def.path,
      (registrations.get(call.target.def.path) ?? 0) + 1,
    );
}
const sources = new Map();
function source(file) {
  if (!sources.has(file)) {
    const bytes = readFileSync(join(checkout, file));
    sources.set(file, {
      bytes,
      md5: createHash("md5").update(bytes).digest("hex"),
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  return sources.get(file);
}

// The compiler's resolution class, before any receipt check.
function resolution(call) {
  const target = call.target;
  if (!target) return "unresolved";
  if (target.res !== "AssocFn") return `associated ${target.res}`;
  if (target.container === "trait") return "trait selection";
  if (target.container !== "inherent-impl") return target.container;
  const qself = call.qself;
  if (qself.kind !== "path") return "inherent, written self type not a path";
  const res = qself.res.kind;
  if (res === "TyParam" || res.startsWith("SelfTy"))
    return "inherent, generic or Self receiver";
  if (res === "TyAlias") return "inherent, through a type alias";
  if (!nominal.has(res)) return `inherent, self type ${res}`;
  return "concrete inherent";
}

function decide(candidate) {
  const { file, byteStart: lo, byteEnd: hi } = candidate;
  const found = byPath.get(key(file, lo, hi)) ?? [];
  const relative = found.filter(({ kind }) => kind === "type-relative");
  if (!relative.length) return null;
  const { call } = relative[0];
  const failures = [];
  const fail = (reason) => failures.push(reason);
  if (found.length > 1) fail("path-not-unique");
  const out = { class: resolution(call) };
  const text = source(file);
  if (md5.get(file) !== text.md5) fail("compiler-source-digest");
  if (candidate.textSha256 && candidate.textSha256 !== text.sha256)
    fail("captured-source-digest");
  const written = text.bytes.subarray(lo, hi).toString("utf8");
  if (written !== candidate.targetName) fail("written-path");
  if (out.class !== "concrete inherent") fail("not-concrete-inherent");
  const target = call.target;
  out.target = target?.def ?? null;
  // Every written token: the self-type path segments and the name.
  const qself = call.qself;
  if (qself.kind === "path") {
    if (qself.segments.some(({ args }) => args)) fail("written-type-arguments");
    for (const segment of qself.segments.slice(0, -1))
      if (
        moduleKeywords.has(segment.name)
          ? !["Mod", "Err"].includes(segment.res.kind)
          : segment.res.kind !== "Mod"
      )
        fail("prefix-not-module");
    for (const { span } of [...qself.segments, { span: call.token }])
      if (!span?.file || !inside({ file, lo, hi }, span.file, span.lo, span.hi))
        fail("segment-outside-path");
      else if (uses.get(key(span.file, span.lo, span.hi)) !== 1)
        fail("segment-not-unique");
  }
  if (call.segmentArgs) fail("written-fn-arguments");
  if (
    call.token.file !== file ||
    call.token.hi !== hi ||
    text.bytes.subarray(call.token.lo, call.token.hi).toString() !== call.name
  )
    fail("last-segment");
  // Owner, registration and expansions, as for direct calls.
  let ownerPath = call.owner;
  while (owners.get(ownerPath)?.kind === "Closure")
    ownerPath = ownerPath.replace(/::\{closure#\d+\}$/, "");
  const owner = owners.get(ownerPath);
  const chain = owner?.definitionChain ?? [];
  if (owner?.kind !== "Fn") fail("owner-not-fn");
  if (!builtinTest(chain[0])) fail("owner-not-builtin-test");
  if (chain.length !== 1) fail("owner-expansion-stack");
  if (
    candidate.owner &&
    (owner?.span.file !== file ||
      owner.span.lo !== candidate.owner.byteStart ||
      owner.owner.split("::").at(-1).replace(/#\d+$/, "") !==
        candidate.owner.name)
  )
    fail("owner-mismatch");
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
  out.test = registered;
  const ownIds = new Set(chain.map(({ id }) => id));
  const enclosing = facts.expansions.filter(
    (expn) =>
      !ownIds.has(expn.id) &&
      expn.rootCallSite?.root &&
      inside(expn.rootCallSite, file, lo, hi) &&
      !/^AstPass\((StdImports|TestHarness)\)$/.test(expn.kind),
  );
  const ids = new Set(enclosing.map(({ id }) => id));
  if (call.markedAncestors.some((id) => !ids.has(id)))
    fail("unaccounted-expansion");
  if (enclosing.some(({ kind }) => !kind.startsWith("Desugaring(")))
    fail("additional-macro");
  // The declaration: written, with its impl, in the checkout.
  if (target?.res === "AssocFn") {
    out.genericImpl = (target.impl?.generics ?? 0) > 0;
    out.crossCrate = !target.local;
    if (!target.ident?.file || target.ident.file.startsWith("/"))
      fail("target-not-in-checkout");
    else if (!target.ident.root) fail("target-generated");
    else if (target.local) {
      if (target.definitionChain.length || target.impl?.definitionChain.length)
        fail("target-generated");
    } else if (!proven(target, "AssocFn")) fail("target-definition-unproven");
  }
  // The graph anchor.
  const offers = candidate.offers ?? [];
  if (!offers.length) fail("anchor-absent");
  else if (offers.length > 1) fail("anchor-ambiguous");
  else {
    const [offer] = offers;
    if ((offer.conditions ?? []).some((c) => !selectedConditions.has(c)))
      fail("cfg-alternative");
    if (
      !target?.ident?.file ||
      offer.file !== target.ident.file ||
      offer.byteStart > target.ident.lo ||
      target.ident.hi > offer.byteEnd ||
      offer.name !== call.name
    )
      fail("anchor-mismatch");
  }
  return {
    candidate: candidate.id ?? `${file}:${lo}`,
    class: out.class,
    receipt: failures.length === 0,
    failures: [...new Set(failures)],
    target: out.target,
    genericImpl: out.genericImpl ?? false,
    crossCrate: out.crossCrate ?? false,
    test: out.test,
  };
}

const bump = (counts, k) =>
  (counts[k] = (Object.hasOwn(counts, k) ? counts[k] : 0) + 1);
const decisions = candidates.map(decide).filter(Boolean);
const classes = {};
const outcome = {};
const firstFailure = {};
const anyFailure = {};
const concrete = {};
const shapes = {};
const tests = new Set();
const targets = new Set();
for (const d of decisions) {
  bump(classes, d.class);
  bump(outcome, d.receipt ? "receipt" : "withheld");
  if (d.failures.length) bump(firstFailure, d.failures[0]);
  for (const f of d.failures) bump(anyFailure, f);
  if (d.class === "concrete inherent")
    for (const f of d.failures.length ? d.failures : ["receipt"])
      bump(concrete, f);
  if (d.receipt) {
    tests.add(d.test);
    targets.add(`${d.target.crate}${d.target.path}`);
    if (d.genericImpl) bump(shapes, "genericImpl");
    if (d.crossCrate) bump(shapes, "crossCrate");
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
      typeRelativeCandidates: decisions.length,
      compilerResolution: classes,
      outcome,
      firstFailure,
      anyFailure,
      concreteInherentFailures: concrete,
      acceptedShapes: shapes,
      acceptedDistinct: { registeredTests: tests.size, targets: targets.size },
    },
    null,
    2,
  ),
);
