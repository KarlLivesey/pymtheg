// SPDX-License-Identifier: MIT
// Evaluate written qualified call paths against one compilation's facts.
//
// node qualified.mjs <facts.json> <candidates.jsonl> <checkout> [details.jsonl]
//   [definitions-dir]
//
// A candidate names the byte range of a whole written callee path, its
// spelling and the offered checkout declaration. Only a direct call to a
// free function through module path segments can get a receipt, with no
// expansion around it other than its builtin test and compiler desugarings.
// The report prints aggregate counts. The optional fourth argument receives
// one decision per candidate for scratch inspection; it is not evidence.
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
// Only these test-time conditions are known to hold in the selection.
const selectedConditions = new Set(["test"]);
// HIR records no resolution for these path-keyword segments. In a prefix
// they can only name a module or the crate root.
const moduleKeywords = new Set(["crate", "self", "super", "{{root}}"]);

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
const add = (map, place, value) => {
  if (!place?.file) return;
  const k = key(place.file, place.lo, place.hi);
  if (!map.has(k)) map.set(k, []);
  map.get(k).push(value);
};
for (const call of facts.calls) {
  call.path = norm(call.path);
  call.token = norm(call.token);
  for (const segment of call.pathSegments) segment.span = norm(segment.span);
  if (call.target.ident) call.target.ident = norm(call.target.ident);
  add(byPath, call.path, { kind: "resolved", call });
}
for (const call of facts.typeRelativeCalls) {
  call.path = norm(call.path);
  add(byPath, call.path, { kind: "type-relative", call });
}
// Builtin test descriptors, as in receipt.mjs.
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

function decide(candidate) {
  const { file, byteStart: lo, byteEnd: hi } = candidate;
  const failures = [];
  const fail = (reason) => failures.push(reason);
  const out = { aliased: false, inClosure: false, nested: false };
  const text = source(file);
  if (!md5.has(file)) fail("file-not-in-compilation");
  else if (md5.get(file) !== text.md5) fail("compiler-source-digest");
  if (candidate.textSha256 && candidate.textSha256 !== text.sha256)
    fail("captured-source-digest");
  const written = text.bytes.subarray(lo, hi).toString("utf8");
  if (written !== candidate.targetName) fail("written-path");
  // The last written identifier, before any generic arguments.
  const name = /([A-Za-z_][A-Za-z0-9_]*)(?:::<.*>)?$/.exec(written)?.[1];
  const at = name ? written.lastIndexOf(name) : -1;
  const lastStart = lo + Buffer.byteLength(written.slice(0, Math.max(at, 0)));
  const lastEnd = lastStart + Buffer.byteLength(name ?? "");
  const found = byPath.get(key(file, lo, hi)) ?? [];
  if (!found.length)
    fail(
      uses.has(key(file, lastStart, lastEnd))
        ? "no-call-at-written-path"
        : "path-absent-from-hir",
    );
  if (found.length > 1) fail("path-not-unique");
  const [hit] = found;
  if (hit?.kind === "type-relative") fail("associated-call");
  const call = hit?.kind === "resolved" ? hit.call : undefined;
  if (call) {
    const segments = call.pathSegments;
    if (call.qself) fail("qualified-self");
    if (segments.length < 2) fail("not-qualified");
    // The last written identifier is the compiler's last segment, and every
    // segment is used once in HIR.
    const last = segments.at(-1);
    if (
      !name ||
      last.name !== name ||
      last.span.file !== file ||
      last.span.lo !== lastStart ||
      last.span.hi !== lastEnd
    )
      fail("last-segment");
    for (const segment of segments) {
      const { span } = segment;
      if (!span.file || !inside({ file, lo, hi }, span.file, span.lo, span.hi))
        fail("segment-outside-path");
      else if (
        uses.get(key(segment.span.file, segment.span.lo, segment.span.hi)) !== 1
      )
        fail("segment-not-unique");
    }
    for (const segment of segments.slice(0, -1)) {
      if (moduleKeywords.has(segment.name)) {
        if (!["Mod", "Err"].includes(segment.res.kind))
          fail("prefix-not-module");
        continue;
      }
      if (segment.res.kind !== "Mod") {
        fail("prefix-not-module");
        break;
      }
      // A crate root resolves to the empty path; compare its crate name.
      const resolved =
        segment.res.def.path === ""
          ? segment.res.def.crate
          : segment.res.def.path.split("::").at(-1);
      if (resolved !== segment.name) out.aliased = true;
    }
    const target = call.target;
    out.target = target.def ?? null;
    if (target.res === "AssocFn") fail("associated-call");
    else if (target.res?.startsWith("Ctor")) fail("constructor");
    else if (target.res !== "Fn" || target.def?.kind !== "Fn")
      fail("target-not-free-fn");
    // Owner, registration and expansion checks as for unqualified calls.
    let ownerPath = call.owner;
    while (owners.get(ownerPath)?.kind === "Closure")
      ownerPath = ownerPath.replace(/::\{closure#\d+\}$/, "");
    const owner = owners.get(ownerPath);
    out.inClosure = ownerPath !== call.owner;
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
    out.nested = registered !== ownerPath;
    out.test = registered;
    const ownIds = new Set(chain.map(({ id }) => id));
    const enclosing = [];
    for (const expn of facts.expansions)
      if (
        !ownIds.has(expn.id) &&
        expn.rootCallSite?.root &&
        inside(expn.rootCallSite, file, lo, hi) &&
        !/^AstPass\((StdImports|TestHarness)\)$/.test(expn.kind)
      )
        enclosing.push(expn);
    const ids = new Set(enclosing.map(({ id }) => id));
    if (call.markedAncestors.some((id) => !ids.has(id)))
      fail("unaccounted-expansion");
    if (enclosing.some(({ kind }) => !kind.startsWith("Desugaring(")))
      fail("additional-macro");
    out.desugaring = enclosing.some(({ kind }) =>
      kind.startsWith("Desugaring("),
    );
    if (target.res === "Fn") {
      if (!target.ident?.file || target.ident.file.startsWith("/"))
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
      else if (!target.local && !proven?.(target))
        fail("target-definition-unproven");
      out.crossCrate = target.local === false;
    }
    const offers = candidate.offers ?? [];
    if (offers.length !== 1) fail("offer-count");
    else {
      const [offer] = offers;
      if (
        !target.ident?.file ||
        offer.file !== target.ident.file ||
        offer.byteStart > target.ident.lo ||
        target.ident.hi > offer.byteEnd ||
        offer.name !== target.def?.path.split("::").at(-1)
      )
        fail("offer-target-mismatch");
      if (offer.kind !== undefined && offer.kind !== "function")
        fail("offer-not-function");
      if ((offer.conditions ?? []).some((c) => !selectedConditions.has(c)))
        fail("conditional-declaration");
    }
  }
  return {
    candidate: candidate.id ?? `${file}:${lo}`,
    receipt: failures.length === 0,
    failures: [...new Set(failures)],
    target: out.target ?? null,
    aliased: out.aliased,
    inClosure: out.inClosure,
    nestedFn: out.nested,
    desugaring: out.desugaring ?? false,
    crossCrate: out.crossCrate ?? false,
    test: out.test ?? null,
  };
}

const decisions = candidates.map(decide);
const bump = (counts, k) =>
  (counts[k] = (Object.hasOwn(counts, k) ? counts[k] : 0) + 1);
const outcome = {};
const firstFailure = {};
const anyFailure = {};
const shapes = {};
const tests = new Set();
const targets = new Set();
for (const d of decisions) {
  bump(outcome, d.receipt ? "receipt" : "withheld");
  if (d.failures.length) bump(firstFailure, d.failures[0]);
  for (const f of d.failures) bump(anyFailure, f);
  if (d.receipt) {
    tests.add(d.test);
    targets.add(`${d.target.crate}${d.target.path}`);
    for (const flag of [
      "aliased",
      "inClosure",
      "nestedFn",
      "desugaring",
      "crossCrate",
    ])
      if (d[flag]) bump(shapes, flag);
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
      outcome,
      firstFailure,
      anyFailure,
      acceptedShapes: shapes,
      acceptedDistinct: { registeredTests: tests.size, targets: targets.size },
    },
    null,
    2,
  ),
);
