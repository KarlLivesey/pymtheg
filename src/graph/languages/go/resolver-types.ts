// SPDX-License-Identifier: MIT
/**
 * The Go resolver's working values: packages and files as names see them,
 * what is known of a value's type, what an expression denotes, and the pure
 * helpers over them that need no resolver state.
 */
import type { GraphSymbol } from "../../types.js";
import {
  stdTable,
  type StdMember,
  type StdNamed,
  type StdType,
} from "./stdlib.js";
import { TYPE_KINDS, type Desc, type FileFact, type TypeRef } from "./model.js";
import type { Identity } from "./type-identity.js";

export const MAX_DEPTH = 12;
export interface Pkg {
  key: string;
  directory: string;
  name: string;
  files: string[];
  importPath?: string;
  symbol?: GraphSymbol;
}
export interface FileInfo {
  path: string;
  directory: string;
  fact: FileFact;
  pkg?: Pkg;
  /** Import name -> project packages (empty for external/unresolved) and import path. */
  imports: Map<string, ImportEntry>;
  dots: ImportEntry[];
}
/**
 * An import as names see it. `pkgs`: the project packages names bind to (empty
 * when outside the project, or when which destination Go uses is uncertain:
 * then names through it are treated like an external package's). `reach`: every
 * project package it may be, for reachability. `uncertain`: more than one
 * possible destination, not all captured in the project.
 */
export interface ImportEntry {
  path: string;
  pkgs: Pkg[];
  reach: Pkg[];
  uncertain?: true;
  /** Every file of the imported package failed: these are the cause. */
  failed?: string[];
}
/**
 * What is known about a value's type. `external`: declared outside the project (its
 * members are not in the graph). `opaque`: known not to be resolvable (local named
 * type, constraint-less type parameter). `unknown`: not syntactically evident.
 */
export type TypeValue =
  | { kind: "project"; syms: GraphSymbol[] }
  /** `shadowable`: a predeclared name in a lossy package (an unseen declaration may shadow it). */
  /**
   * `std` (C-17): the standard-library type the table proves it to be; only
   * library targets use it, every other decision treats the value as external.
   */
  /**
   * `written` (C-67): a type written in project source, whose type arguments
   * (not recorded) may be project types.
   */
  | {
      kind: "external";
      name: string;
      shadowable?: true;
      std?: StdType;
      written?: true;
    }
  | { kind: "cont"; e: Desc; key?: Desc; ch?: boolean; file: string }
  | { kind: "func"; r: Desc[]; file: string }
  | { kind: "tparam"; c?: TypeRef; file: string }
  | { kind: "opaque" }
  | { kind: "unknown" }
  /** It needs code in failed files (`cause`): every link depending on it fails. */
  | { kind: "failed"; cause: string[] };
export type Entity =
  | { e: "pkg"; pkgs: Pkg[]; path: string }
  | { e: "syms"; syms: GraphSymbol[] }
  | { e: "value"; type: TypeValue }
  /**
   * Something declared outside the project (function, type or variable).
   * `std` (C-17): what the standard-library table proves it is.
   */
  | { e: "external"; name: string; std?: StdEntity }
  /**
   * Not knowable: in a lossy package an unseen declaration may own the name.
   * `cause`: the failed files that might declare it (the link is invalid code).
   */
  | { e: "unknown"; cause?: string[] }
  | { e: "none" };
export const NONE: Entity = { e: "none" };
export const UNSEEN: Entity = { e: "unknown" };
export const UNKNOWN: TypeValue = { kind: "unknown" };
/** C-67: a type structure met again while it is being worked out. */
export const CYCLE_VIEW: View = {
  members: () => [],
  embedded: [],
  unknown: true,
};
export const OPAQUE: TypeValue = { kind: "opaque" };
/** Result of Go's selector rule for one name on a type. */
export type Selection =
  /** Exactly one declaration path at the shallowest depth (syms > 1 only for build variants). */
  | { kind: "found"; syms: GraphSymbol[]; pointer: boolean }
  /** Several paths at the shallowest depth: illegal in Go. */
  | { kind: "ambiguous"; syms: GraphSymbol[] }
  | { kind: "none" }
  /** An external or unresolvable embedded type could supply or shadow the name. */
  | { kind: "unknown" }
  /** Unknown because of code in failed files (`cause`): links on it fail. */
  | { kind: "failed"; cause: string[] }
  /**
   * Only when asked for (C-17): the name is a member of a standard-library
   * type embedded in a project type, at the shallowest depth and alone there.
   */
  | { kind: "library"; member: StdMember };
/** A standard-library thing an expression denotes (C-17). */
export type StdEntity =
  /** A value of this type (a variable, constant or field). */
  | { t: "value"; type: StdType }
  /** A function or method value with these result types. */
  | { t: "func"; results: StdType[] }
  /** A named type (a conversion's result). */
  | { t: "type"; type: StdType };
/** The structure of a type, from `view`. */
export interface View {
  /** An interface type: these interfaces' flat method set. */
  iface?: GraphSymbol[];
  /** Fields and methods declared at this level (for non-interfaces). */
  members: (name: string) => GraphSymbol[];
  embedded: { value: TypeValue; pointer: boolean; key: string }[];
  /** The structure cannot be fully determined. */
  unknown?: true;
  /** Methods declared on the type itself: known even when the rest is unknown. */
  declared?: (name: string) => GraphSymbol[];
  /** Only because of a type outside the project (cannot hold project-unexported names). */
  externalOnly?: true;
  /**
   * A type declared in several build variants: a method of this name is
   * declared in a file that may or may not be built with this variant.
   */
  uncertain?: (
    name: string,
    from?: string,
  ) => { method: GraphSymbol; built: false | undefined }[];
}
export interface InterfaceMethod {
  /** Name, plus the declaring package for an unexported name. */
  key: string;
  name: string;
  sig: Identity;
  /** Declaring package of an unexported method (it is a different identifier elsewhere). */
  access?: string | undefined;
}

export const exported = (name: string) => /^\p{Lu}/u.test(name);
export const unique = <T>(items: T[]) => [...new Set(items)];

/** A reassigned local's static type comes from its declaration. */
/** The value an external entity denotes, with its standard-library type. */
export function externalValue(
  entity: Extract<Entity, { e: "external" }>,
): TypeValue {
  return externalType(
    entity.name,
    entity.std?.t === "value" ? entity.std.type : undefined,
  );
}

/** The library can return or hold a caller-supplied checkout type. */
export function externalType(
  name: string,
  std: StdType | undefined,
): TypeValue {
  if (stdProjectParameter(std)) return UNKNOWN;
  return std && std.k !== "unknown"
    ? { kind: "external", name, std }
    : { kind: "external", name };
}

/** A type argument may be a checkout type, including behind one pointer. */
export function stdProjectParameter(type: StdType | undefined): boolean {
  return (
    type?.k === "parameter" || (type?.k === "ptr" && type.e.k === "parameter")
  );
}

/** An element (or with `key`, the key) of a standard-library container. */
export function stdItem(type: StdType, key: boolean): StdType | undefined {
  const item =
    type.k === "map"
      ? key
        ? type.key
        : type.e
      : type.k === "chan" || (type.k === "slice" && !key)
        ? type.e
        : undefined;
  return item && item.k !== "unknown" ? item : undefined;
}

/** The named type whose members a value of this type has (through one pointer). */
export function stdNamedOf(type: StdType): StdNamed | undefined {
  const pointer = type.k === "ptr";
  const inner = pointer ? type.e : type;
  if (inner.k !== "named") return undefined;
  const named = stdTable().named(inner.pkg, inner.name);
  // A pointer to an interface has no methods.
  return named && !(pointer && named.shape === "i") ? named : undefined;
}

export function staticDesc(desc: Desc): Desc {
  return desc.k === "var" ? desc.d : desc;
}
export function isTypeSymbol(symbol: GraphSymbol): boolean {
  return TYPE_KINDS.has(symbol.kind);
}

/**
 * One answer from the answers of every configuration. A configuration that
 * finds nothing is one in which the referencing code does not compile, so it
 * does not count. Of the rest: definite only when all find the same
 * declarations; all found but different: the set of their answers (build
 * variants are candidates); any unknown or failed: that; any ambiguous:
 * ambiguous.
 */
export function combineVariants(all: Selection[]): Selection {
  const results = all.filter((item) => item.kind !== "none");
  if (!results.length) return { kind: "none" };
  if (results.length === 1) return results[0]!;
  const causes = results.flatMap((item) =>
    item.kind === "failed" ? item.cause : [],
  );
  if (causes.length) return { kind: "failed", cause: unique(causes).sort() };
  if (results.some((item) => item.kind === "unknown"))
    return { kind: "unknown" };
  // A standard-library member (C-17): only when every configuration selects
  // the same one.
  const libraries = results.flatMap((item) =>
    item.kind === "library" ? [item.member] : [],
  );
  if (libraries.length) {
    const key = (member: StdMember) =>
      `${member.ownerPkg}\u0000${member.ownerType}\u0000${member.name}`;
    return libraries.length === results.length &&
      libraries.every((member) => key(member) === key(libraries[0]!))
      ? { kind: "library", member: libraries[0]! }
      : { kind: "unknown" };
  }
  const syms = unique(
    results.flatMap((item) =>
      item.kind === "found" || item.kind === "ambiguous" ? item.syms : [],
    ),
  );
  if (!syms.length) return { kind: "none" };
  if (results.every((item) => item.kind === "found"))
    return {
      kind: "found",
      syms,
      pointer: results.some((item) => item.kind === "found" && item.pointer),
    };
  return { kind: "ambiguous", syms };
}
