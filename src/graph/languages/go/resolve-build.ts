// SPDX-License-Identifier: MIT
import type { GraphSymbol } from "../../types.js";
import { moduleOf } from "./gomod.js";
import {
  fileConstraint,
  type Formula,
  impliesAnyTags,
  satisfiableAnyTags,
  satisfiableOrdinary,
} from "./constraints.js";
import { pkgOf } from "./resolve-scope.js";
import type { GoResolver } from "./resolve.js";

/**
 * The declarations a call of a name declared in several build variants can
 * reach from `from`: each one that is the only declaration of the name in
 * some build of `from` (two in one build do not compile), every name a free
 * tag (`-tags=freebsd` on Linux), so false is proof. Undefined unless some
 * declaration is built in every ordinary build of `from` (a real port,
 * real cgo on or off, any custom tags: one without would not have this
 * call) and every constraint is readable.
 * The caller's answer is definite only when the results then agree.
 */
export function calledVariants(
  r: GoResolver,

  syms: GraphSymbol[],
  from: string,
): GraphSymbol[] | undefined {
  // Several declarations of one name in one package are build variants;
  // anything else (the values a reassigned func local may hold) is not.
  const pkg = pkgOf(r, syms[0]!)?.key;
  if (
    syms.length < 2 ||
    !syms.every(
      (symbol) =>
        symbol.name === syms[0]!.name && pkgOf(r, symbol)?.key === pkg,
    )
  )
    return syms;
  // Many names are declared in the same set of platform files: one answer.
  const key = [from, ...syms.map((symbol) => symbol.file)]
    .map((path) => constraintId(r, path))
    .join(",");
  if (!r.variantMemo.has(key))
    r.variantMemo.set(
      key,
      reachedVariants(
        constraintOf(r, from),
        syms.map((symbol) => constraintOf(r, symbol.file)),
        syms.map((symbol) => includedWith(r, from, symbol.file)),
      ),
    );
  const reached = r.variantMemo.get(key);
  return reached && syms.filter((_, index) => reached[index]);
}

/**
 * For each declaration's constraint, whether a build of `caller` has it
 * alone; `included`: whether every build of `caller` has it.
 */
function reachedVariants(
  caller: Formula | undefined,
  declared: (Formula | undefined)[],
  included: boolean[],
): boolean[] | undefined {
  if (!caller || declared.some((item) => !item)) return undefined;
  const not = (formula: Formula): Formula => ({ k: "not", x: formula });
  // Coverage counts ordinary builds of the caller only: a build that
  // exists only because a reserved name (a GOOS or GOARCH name, `cgo`) is
  // set by hand, and has no declaration, does not compile there, so no
  // build has another answer (pebble's `manual.New` with `-tags=cgo` and
  // cgo disabled). Which declarations are reached counts every build.
  const always = included.filter(Boolean).length;
  const covered =
    always > 0 ||
    satisfiableOrdinary([caller, ...declared.map((item) => not(item!))]) ===
      false;
  if (!covered) return undefined;
  // One that every build has leaves no build to the others alone.
  const reached = declared.map(
    (own, index) =>
      (!always || (always === 1 && included[index]!)) &&
      satisfiableAnyTags([
        caller,
        own!,
        ...declared
          .filter((_, other) => other !== index)
          .map((item) => not(item!)),
      ]) !== false,
  );
  return reached.includes(true) ? reached : undefined;
}

/** Each retained declaration must be the sole one in some ordinary build
 * of the caller. A missing constraint or an inconclusive search proves nothing. */
export function eachVariantReachable(
  r: GoResolver,
  from: string,
  members: GraphSymbol[],
  retained: GraphSymbol[],
): boolean {
  const caller = constraintOf(r, from);
  if (!caller) return false;
  const excluded: Formula[] = [];
  for (const symbol of members) {
    const constraint = constraintOf(r, symbol.file);
    if (!constraint) return false;
    excluded.push({ k: "not", x: constraint });
  }
  return retained.every((symbol) => {
    const only = excluded.slice();
    only[members.indexOf(symbol)] = constraintOf(r, symbol.file)!;
    return satisfiableOrdinary([caller, ...only]) === true;
  });
}

/** A file's build constraint (TRUE: none); undefined when not readable. */
export function constraintOf(r: GoResolver, path: string): Formula | undefined {
  if (!r.constraints.has(path)) {
    const info = r.files.get(path);
    // The go command ignores files whose names begin with `_` or `.`.
    const ignored = /^[_.]/.test(path.slice(path.lastIndexOf("/") + 1));
    const formula = !info
      ? undefined
      : ignored
        ? ({ k: "not", x: { k: "t" } } as Formula)
        : fileConstraint(info.fact);
    r.constraints.set(
      path,
      formula && info ? releaseFloor(r, formula, info.directory) : formula,
    );
  }
  return r.constraints.get(path);
}

/** The same number for files with the same constraint. */
function constraintId(r: GoResolver, path: string): number {
  const { byFile, byText } = r.constraintIds;
  let id = byFile.get(path);
  if (id === undefined) {
    const text = JSON.stringify(constraintOf(r, path)) ?? "";
    id = byText.get(text) ?? byText.size;
    byText.set(text, id);
    byFile.set(path, id);
  }
  return id;
}

/**
 * Every member lookup asks these questions again, and their formulas can
 * name every platform file of a package: an answer is found by the numbers
 * of the constraints, without building the formula.
 */
function remembered(
  r: GoResolver,
  key: string,
  compute: () => boolean | undefined,
): boolean | undefined {
  if (r.buildMemo.has(key)) return r.buildMemo.get(key);
  const answer = compute();
  r.buildMemo.set(key, answer);
  return answer;
}

/**
 * Since Go 1.21 a toolchain builds a module only when it is at least the
 * module's `go` version, so every build of its files has the release tags
 * up to that version (a release tag set by hand with `-tags` adds to them,
 * it never removes one). Added for the release tags the constraint names.
 */
export function releaseFloor(
  r: GoResolver,
  formula: Formula,
  directory: string,
): Formula {
  const version = /^1\.(\d+)/.exec(moduleOf(r.layout, directory)?.go ?? "");
  const minor = version ? Number(version[1]) : 0;
  if (minor < 21) return formula;
  const named = new Set<string>();
  const walk = (item: Formula): void => {
    if (item.k === "v") named.add(item.n);
    else if (item.k === "not") walk(item.x);
    else if (item.k === "and" || item.k === "or") {
      walk(item.a);
      walk(item.b);
    }
  };
  walk(formula);
  let out = formula;
  for (const name of [...named].sort()) {
    const release = /^go1\.(\d+)$/.exec(name);
    if (release && Number(release[1]) <= minor)
      out = { k: "and", a: out, b: { k: "v", n: name } };
  }
  return out;
}

/**
 * Is a method declared in `path` part of this declaration of a type (in the
 * builds of `from`, when given), `others` being the files of the type's
 * other declarations? Yes when the declaration's constraint implies the
 * method file's (the same file, an unconstrained one, the same constraint);
 * no when the files are never built together; otherwise not known.
 */
export function buildsWith(
  r: GoResolver,

  path: string,
  type: GraphSymbol,
  others: string[],
  from?: string,
): boolean | undefined {
  if (path === type.file) return true;
  const method = constraintOf(r, path);
  if (method?.k === "t") return true;
  // `others` follows from the type, so it is not part of the key.
  const reader = from === undefined ? "" : constraintId(r, from);
  const key = `m\u0000${type.id}\u0000${constraintId(r, path)}\u0000${reader}`;
  return remembered(r, key, () => {
    let declared = constraintOf(r, type.file);
    // In the builds of the referencing file only.
    if (declared && from !== undefined) {
      const context = constraintOf(r, from);
      declared = context ? { k: "and", a: declared, b: context } : undefined;
    }
    // Without the files of the type's other declarations.
    for (const other of others) {
      if (!declared || other === type.file) continue;
      const excluded = constraintOf(r, other);
      declared = excluded
        ? { k: "and", a: declared, b: { k: "not", x: excluded } }
        : undefined;
    }
    if (!method || !declared) return undefined;
    if (impliesAnyTags(declared, method) === true) return true;
    return satisfiableAnyTags([declared, method]) === false ? false : undefined;
  });
}

/** Is `path` in every build that includes `from`? */
export function includedWith(
  r: GoResolver,
  from: string,
  path: string,
): boolean {
  if (from === path) return true;
  const key = `i\u0000${constraintId(r, from)}\u0000${constraintId(r, path)}`;
  return !!remembered(r, key, () => {
    const x = constraintOf(r, from);
    const y = constraintOf(r, path);
    return !!x && !!y && impliesAnyTags(x, y) === true;
  });
}

/**
 * Can these two files be in one ordinary build (a real port, real cgo,
 * custom tags free; false only when proved not)? A build that exists only
 * because a GOOS or GOARCH name is set by hand does not count.
 */
export function buildTogetherOrdinary(
  r: GoResolver,
  a: string,
  b: string,
): boolean | undefined {
  const x = constraintOf(r, a);
  const y = constraintOf(r, b);
  return x && y ? satisfiableOrdinary([x, y]) : undefined;
}

/** Can these two files be in one build (false only when proved not)? */
export function buildTogether(
  r: GoResolver,
  a: string,
  b: string,
): boolean | undefined {
  const key = `t\u0000${constraintId(r, a)}\u0000${constraintId(r, b)}`;
  return remembered(r, key, () => {
    const x = constraintOf(r, a);
    const y = constraintOf(r, b);
    return x && y ? satisfiableAnyTags([x, y]) : undefined;
  });
}
