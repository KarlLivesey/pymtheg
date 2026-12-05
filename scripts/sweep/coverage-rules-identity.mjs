// SPDX-License-Identifier: MIT
// The external identity of an unresolved reference: which library and module
// it names, from stored evidence or the language's own import rules.

import { goImport, goPath, rustDisposition, standardGo, tsGlobalHead, tsPath, tsSpecifier, underlyingReason, workspaceEntryMissing } from "./coverage-rules-language.mjs";

// Reconstructed from 0.1.0 facts: path, import-binding, explicit-trait,
// reference-directive. Stored with a library target (graph schema 4): the
// graph's own evidence kinds, which reuse the last three spellings.
export const externalEvidenceKinds = ["path", "import-binding", "explicit-trait", "reference-directive",
  "import-path", "qualified-path", "declared-builtin", "declaring-owner", "toolchain-declaring-path"];
export const externalGapKinds = ["whole-unit", "intrinsic", "dependency", "unknown",
  "go-external-result", "rust-std-path", "rust-std-receiver", "ts-runtime"];
const identifier = /^[\w$]+$/;
const rustNamePath = /^(?:::)?\w+(?:::\w+)*$/;

function identified(unit, symbol, evidence) {
  return symbol
    ? { level: 2, unit, symbol, evidence, gap: null }
    : { level: 1, unit, evidence, gap: "whole-unit" };
}

function goExternalIdentity(link, evidence, project) {
  const { data = {}, file, kind, targetName } = link;
  const external = (path) => goImport(path, project, file) === "outside";
  if (kind === "imports") {
    const path = data.path ?? targetName;
    return external(path) ? identified(path, null, "path") : null;
  }
  const packageOf = (alias) => {
    const path = evidence.goImports.get(alias);
    // The path basename does not establish a third-party package's declared
    // name. The stored explicit alias or the standard package spelling does.
    return path && external(path) && (evidence.goExplicitAliases?.has(alias) ||
      standardGo.has(path.split("/")[0])) ? path : null;
  };
  if (data.t?.q && identifier.test(data.t.n ?? "")) {
    const path = packageOf(data.t.q);
    if (path) return identified(path, data.t.n, "import-binding");
  }
  const expr = data.expr?.k === "inst" ? data.expr.x : data.expr;
  if (expr?.k !== "sel" || !identifier.test(expr.n ?? "")) return null;
  const receiver = expr.x;
  if (receiver?.k === "name") {
    const path = packageOf(receiver.n);
    if (path) return identified(path, expr.n, "import-binding");
  }
  // Go selectors can promote a member of an embedded type. A receiver's
  // written type supplies neither the declaring type nor its package.
  return null;
}

function rustExternalIdentity(link, evidence, project) {
  const { data = {}, file, kind, targetName } = link;
  const externalPath = (path, via, method) => {
    const glob = path?.endsWith("::*");
    const literal = glob ? path.slice(0, -3) : path;
    if (!rustNamePath.test(literal ?? "") || rustDisposition(literal, project, file) !== "outside") return null;
    const [unit, ...parts] = literal.replace(/^::/, "").split("::");
    if (method) parts.push(method);
    return identified(glob ? literal : unit, glob ? null : parts.join("::"), via);
  };
  if (kind === "imports" || data.externCrate) return externalPath(targetName, "path");
  if (data.blocked || data.stdFallbackBlocked || data.stdFallbackConditional || data.stdFallbackReceiverUnknown) return null;
  // A dot call supplies a receiver, which may use an alias, deref to a
  // different type, or select a trait from a different crate.
  if (kind === "calls" && data.method) return null;
  if (!["calls", "types", "values", "macros", "patterns", "implements"].includes(kind)) return null;
  const path = data.pathSyntax ?? targetName;
  const traitCall = kind === "calls" && /^<.+\bas\s+((?:::)?\w+(?:::\w+)*)\s*>\s*::\s*(\w+)$/s.exec(path);
  if (traitCall) {
    const [, trait, method] = traitCall;
    const [head, ...parts] = trait.split("::");
    const alias = evidence.rustImports.get(head);
    if (alias) return externalPath([alias, ...parts].join("::"), "explicit-trait", method);
    return evidence.rustImports.has(head) ? null : externalPath(trait, "explicit-trait", method);
  }
  if (!rustNamePath.test(path)) return null;
  const [head, ...parts] = path.replace(/^::/, "").split("::");
  const alias = !path.startsWith("::") && evidence.rustImports.get(head);
  if (alias) return externalPath([alias, ...parts].join("::"), "import-binding");
  if (parts.length && !evidence.rustImports.has(head)) return externalPath(path, "path");
  return null;
}

function tsExternalIdentity(link, evidence, project, disposition) {
  const { data = {}, file, kind, targetName, range } = link;
  const external = (specifier) => tsPath(specifier, project, file) === "outside";
  if (data.specifier && external(data.specifier)) return identified(data.specifier, null, "path");
  if (disposition === "outside" && ["lib", "types"].includes(data.reference)) {
    return identified(data.reference === "lib" ? "typescript/lib/" + targetName : "@types/" + targetName,
      null, "reference-directive");
  }
  if (["imports", "exports"].includes(kind)) {
    const path = evidence.tsSpecifierAt?.(range?.start);
    if (evidence.tsSpecifiers.has(path) && external(path)) {
      return identified(path, identifier.test(targetName) ? targetName : null, "import-binding");
    }
    // An import binding's stored span must select the enclosing declaration.
    // Falling back to a same-named binding could pick the preceding import.
    return null;
  }
  const name = tsGlobalHead(targetName);
  const binding = name && evidence.tsImportMember?.(name);
  if (!binding || !external(binding.specifier)) return null;
  const suffix = targetName.replace(/^new\s+/, "").replaceAll("?.", ".").split(".").slice(1);
  const path = [binding.member === "*" ? null : binding.member, ...suffix].filter(Boolean);
  return identified(binding.specifier, path.join("."), "import-binding");
}

/**
 * A stored library target (graph schema 4) is credited as stored: level 2
 * with a symbol, level 1 for the unit alone. Links without one, which is
 * every link in a 0.1.0 graph, can fall back to reconstruction from stored
 * facts. Rust module 29 and newer make their own library decisions.
 */
export function storedLibraryIdentity(link) {
  const target = link.library;
  if (link.resolution !== "library" || !target?.unit || !externalEvidenceKinds.includes(target.evidence)) {
    throw Error(`Library link without a stored target at ${link.file}`);
  }
  return identified(target.unit, target.symbol ?? null, target.evidence);
}

/**
 * D20 (22 November 2026): a link whose referent is a library module or
 * package, and which names that library unit, is complete without a symbol.
 * It counts at Level 2 as a separately reported part, "library module links".
 * In the stored inventory these are import links (`[module, "imports",
 * "library", reasons, count]`) with no stored reason: a TypeScript module
 * specifier or a whole-module binding (`import * as x`), a Go `import "pkg"`,
 * a Rust whole-crate `use`/`extern crate`. A member link that names only the
 * package (a call or reference, such as `vi.fn`) has a symbol to name and
 * stays Level 1.
 */
export function libraryModuleRow([, kind, outcome, reasons]) {
  return kind === "imports" && outcome === "library" && reasons.length === 0;
}

/** Library module links of one language in a set of refresh repos (D20). */
export function libraryModuleLinks(repos, module, own = false) {
  let links = 0;
  for (const repo of repos) {
    if (!repo.counts || (own && repo.language !== module)) continue;
    for (const row of repo.inventory ?? [])
      if (row[0] === module && libraryModuleRow(row)) links += row[4];
  }
  return links;
}

/**
 * D23 (C-42): a merged environment global counts at Level 2 as proven.
 * The TypeScript module marks a candidate set `mergedGlobal` when its
 * library candidates are the declarations, in several library units, of one
 * global compiler symbol (for example `console.log`, declared by the DOM
 * library and by `@types/node`). Such a link names the symbol and every
 * declaring unit, and counts at Level 2 when it has no checkout candidate and
 * at least two library candidates from different units, each naming a symbol.
 */
export function mergedGlobalLevel2(data, libraryCandidates, checkoutCandidates) {
  return data?.mergedGlobal === true && checkoutCandidates === 0 && libraryCandidates.length >= 2 &&
    libraryCandidates.every(({ unit, symbol }) => !!unit && !!symbol) &&
    new Set(libraryCandidates.map(({ ecosystem, unit }) => `${ecosystem}\0${unit}`)).size >= 2;
}

/** Identity already expressible using the released link and its stored facts. */
export function externalIdentity(link, evidence, project, disposition) {
  if (link.resolution === "library") return storedLibraryIdentity(link);
  if (link.resolution !== "unresolved") return null;
  const data = link.data ?? {};
  if (data.cause || link.module === "typescript" && workspaceEntryMissing(underlyingReason(data))) return null;
  const observed = link.module === "go" ? evidence.goStoredTargets ? null : goExternalIdentity(link, evidence, project)
    : link.module === "rust" ? evidence.rustStoredTargets ? null : rustExternalIdentity(link, evidence, project)
      : Number.parseInt(link.moduleVersion, 10) >= 23 ? null
        : tsExternalIdentity(link, evidence, project, disposition);
  if (observed || disposition !== "outside") return observed;
  let gap = "unknown";
  if (link.module === "go") {
    if (data.builtin) gap = "intrinsic";
    else if (goPath(link, evidence.goImports)) gap = "dependency";
    else if (data.expr) gap = "go-external-result";
  }
  if (link.module === "rust" && !data.blocked && !data.stdFallbackReceiverUnknown) {
    if (["types", "macros"].includes(link.kind)) gap = "rust-std-path";
  }
  if (link.module === "typescript") {
    gap = tsSpecifier(link, evidence) ? "dependency" : "ts-runtime";
  }
  return { level: 0, evidence: null, gap };
}
