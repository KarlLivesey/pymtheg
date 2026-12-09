// SPDX-License-Identifier: MIT
/**
 * The Rust standard library's API (core, alloc and std): a table generated
 * from the pinned toolchain's own library source by scripts/rust-std and
 * shipped with the package (`std/table.txt.gz`). Read on first use only, so a
 * project without Rust never loads it. It holds API facts (public paths,
 * namespaces, signatures, stability), no source text. The format is
 * described in the generator. Facts that differ between targets are kept
 * only as uncertain names, and an uncertain name answers nothing.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { moduleTable } from "./owned-caches.js";

export const RUST_STD_TABLE = fileURLToPath(
  new URL(
    "../../../../src/graph/languages/rust/std/table.txt.gz",
    import.meta.url,
  ),
);

export type StdUnit = "core" | "alloc" | "std";
/** The minor release that stabilized a fact, or why it has none. */
export type StdSince = number | "unstable" | "unrecorded";
export type StdReceiver =
  | "owned"
  | "shared"
  | "mutable"
  | "other"
  | "none"
  | "type";

/** One item at a public path. */
export interface StdPath {
  /** The generator's kind letter (m module, s struct, f function …). */
  kind: string;
  /** The declaring path, or the primitive's name. */
  key: string;
  since: StdSince;
}

/** An inherent associated function of a type. */
export interface StdMethod {
  owner: string;
  name: string;
  /** The crate whose impl declares it. */
  unit: StdUnit;
  receiver: StdReceiver;
  arity: number;
  since: StdSince;
  /** The impl's parameters in the owner's order, when it covers every instance. */
  universal: string[] | undefined;
  /** The same for an impl that covers every instance under further bounds. */
  bounded: string[] | undefined;
  implType: string;
  returns: string;
  generics: string;
  /** Parameter types other than `self`. */
  params: string[];
}

/** An associated item of a trait. */
export interface StdTraitItem {
  trait: string;
  name: string;
  receiver: StdReceiver;
  arity: number;
  since: StdSince;
  returns: string;
  generics: string;
  /** Parameter types other than `self`. */
  params: string[];
  provided: boolean;
}

export interface StdImpl {
  owner: string;
  trait: string;
  universal: string[] | undefined;
  bounded: string[] | undefined;
  implType: string;
  bindings: string;
  since: StdSince;
}

/** A free function. */
export interface StdFunction {
  key: string;
  unit: StdUnit;
  arity: number;
  returns: string;
  generics: string;
  /** Parameter types other than `self`. */
  params: string[];
}

export interface StdType {
  key: string;
  kind: string;
  generics: string;
  flags: string;
}

export interface RustStdTable {
  /** The toolchain the table was generated from (`rustc 1.N.P (...)`). */
  version: string;
  minor: number;
  paths: Map<string, StdPath[]>;
  methods: Map<string, StdMethod[]>;
  traitItems: Map<string, StdTraitItem[]>;
  impls: Map<string, StdImpl[]>;
  types: Map<string, StdType>;
  functions: Map<string, StdFunction>;
  /** `enum|variant` -> the variant's field types (named ones as `name: type`). */
  variants: Map<string, { tuple: boolean; fields: string[] }>;
  /**
   * struct -> its public fields as `name: type` (a tuple field by index);
   * one not listed is not accessible outside std.
   */
  structFields: Map<string, { shape: string; fields: string[] }>;
  uncertain: Set<string>;
}

const receivers: Record<string, StdReceiver> = {
  o: "owned",
  s: "shared",
  m: "mutable",
  x: "other",
  "-": "none",
  type: "type",
};

const sinceOf = (text: string): StdSince =>
  text === "u" ? "unstable" : text === "-" ? "unrecorded" : Number(text);

const namesAfter = (prefix: string, text: string) =>
  text.startsWith(prefix)
    ? text
        .slice(prefix.length)
        .split(",")
        .filter((p) => p)
    : undefined;
const universalOf = (text: string) => namesAfter("U:", text);
const boundedOf = (text: string) => namesAfter("B:", text);

const paramsOf = (text: string | undefined) => (text ? text.split(" | ") : []);

function push<T>(map: Map<string, T[]>, key: string, value: T) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export function parseRustStdTable(text: string): RustStdTable {
  const table: RustStdTable = {
    version: "",
    minor: 0,
    paths: new Map(),
    methods: new Map(),
    traitItems: new Map(),
    impls: new Map(),
    types: new Map(),
    functions: new Map(),
    variants: new Map(),
    structFields: new Map(),
    uncertain: new Set(),
  };
  for (const line of text.split("\n")) {
    if (!line) continue;
    const f = line.split("\t");
    switch (f[0]) {
      case "#":
        table.version = f[2] ?? "";
        table.minor = Number(/^rustc 1\.(\d+)\./.exec(table.version)?.[1]);
        break;
      case "P":
        push(table.paths, `${f[1]}|${f[2]}`, {
          kind: f[3]!,
          key: f[4]!,
          since: sinceOf(f[5]!),
        });
        break;
      case "M":
        push(table.methods, `${f[1]}|${f[2]}`, {
          owner: f[1]!,
          name: f[2]!,
          unit: f[3] as StdUnit,
          receiver: receivers[f[4]!] ?? "other",
          arity: Number(f[5]),
          since: sinceOf(f[6]!),
          universal: universalOf(f[7]!),
          bounded: boundedOf(f[7]!),
          implType: f[7]!,
          returns: f[8] ?? "",
          generics: f[9] ?? "",
          params: paramsOf(f[10]),
        });
        break;
      case "R":
        push(table.traitItems, `${f[1]}|${f[2]}`, {
          trait: f[1]!,
          name: f[2]!,
          receiver: receivers[f[3]!] ?? "other",
          arity: Number(f[4]),
          since: sinceOf(f[5]!),
          returns: f[6] ?? "",
          generics: f[7] ?? "",
          provided: f[8] === "provided",
          params: paramsOf(f[9]),
        });
        break;
      case "I":
        push(table.impls, f[1]!, {
          owner: f[1]!,
          trait: f[2]!,
          universal: universalOf(f[3]!),
          bounded: boundedOf(f[3]!),
          implType: f[3]!,
          bindings: f[4] ?? "",
          since: sinceOf(f[5]!),
        });
        break;
      case "Y":
        table.types.set(f[1]!, {
          key: f[1]!,
          kind: f[2]!,
          generics: f[3] ?? "",
          flags: f[4] ?? "",
        });
        break;
      case "F":
        table.functions.set(f[1]!, {
          key: f[1]!,
          unit: f[2] as StdUnit,
          arity: Number(f[3]),
          returns: f[4] ?? "",
          generics: f[5] ?? "",
          params: paramsOf(f[6]),
        });
        break;
      case "W":
        table.variants.set(`${f[1]}|${f[2]}`, {
          tuple: f[3] === "tuple",
          fields: paramsOf(f[4]),
        });
        break;
      case "G":
        table.structFields.set(f[1]!, {
          shape: f[2] ?? "",
          fields: paramsOf(f[3]),
        });
        break;
      case "?":
        table.uncertain.add(f.slice(1).join("|"));
        break;
    }
  }
  return table;
}

let loaded: RustStdTable | undefined;
moduleTable(
  "std-table.loaded",
  () => loaded,
  () => (loaded = undefined),
);

export function rustStdTable(): RustStdTable {
  loaded ??= parseRustStdTable(
    gunzipSync(readFileSync(RUST_STD_TABLE)).toString(),
  );
  return loaded;
}

/** The items at a public path of a standard crate; none when uncertain. */
export function stdPathItems(unit: string, path: string): readonly StdPath[] {
  const t = rustStdTable();
  if (t.uncertain.has(`P|${unit}|${path}`)) return [];
  return t.paths.get(`${unit}|${path}`) ?? [];
}

/** A type's inherent associated functions of one name; none when uncertain. */
export function stdMethods(owner: string, name: string): readonly StdMethod[] {
  const t = rustStdTable();
  if (t.uncertain.has(`M|${owner}|${name}`)) return [];
  return t.methods.get(`${owner}|${name}`) ?? [];
}

/** Whether the table cannot say what a type's inherent items of a name are. */
export function stdMethodUncertain(owner: string, name: string): boolean {
  return rustStdTable().uncertain.has(`M|${owner}|${name}`);
}

/** A trait's associated items of one name; none when uncertain. */
export function stdTraitItems(
  trait: string,
  name: string,
): readonly StdTraitItem[] {
  const t = rustStdTable();
  if (t.uncertain.has(`R|${trait}|${name}`)) return [];
  return t.traitItems.get(`${trait}|${name}`) ?? [];
}

/** Whether a fact is available at a compiler floor (`1.N` -> N). */
export function stableBy(since: StdSince, floor: number): boolean {
  return typeof since === "number" && since <= floor;
}

/** A free function's signature; none when uncertain. */
export function stdFunction(key: string): StdFunction | undefined {
  const t = rustStdTable();
  return t.uncertain.has(`F|${key}`) ? undefined : t.functions.get(key);
}

/**
 * Whether a type may implement a trait: a written impl for the type or a
 * blanket impl, whatever its bounds. Unknown (true) when the table is
 * uncertain about one of the type's impls of the trait.
 */
export function stdMayImplement(owner: string, trait: string): boolean {
  const t = rustStdTable();
  if (t.uncertain.has(`I|${owner}|${trait}`)) return true;
  const head = (i: StdImpl) => i.trait.replace(/<.*$/, "");
  return [...(t.impls.get(owner) ?? []), ...(t.impls.get("*") ?? [])].some(
    (i) => head(i) === trait,
  );
}

let members: Map<string, StdTraitItem[]> | undefined;
moduleTable(
  "std-table.members",
  () => members,
  () => (members = undefined),
);
/** A trait's associated items; none when the table is uncertain about one. */
export function stdTraitMembers(trait: string): readonly StdTraitItem[] {
  if (!members) {
    members = new Map();
    for (const list of rustStdTable().traitItems.values())
      for (const item of list) push(members, item.trait, item);
  }
  for (const u of rustStdTable().uncertain)
    if (u.startsWith(`R|${trait}|`)) return [];
  return members.get(trait) ?? [];
}

let stableKeys: Set<string> | undefined;
moduleTable(
  "std-table.stableKeys",
  () => stableKeys,
  () => (stableKeys = undefined),
);
/** Whether some public path names this key as a stable item. */
export function stdKeyStable(key: string): boolean {
  if (!stableKeys) {
    stableKeys = new Set();
    for (const items of rustStdTable().paths.values())
      for (const p of items)
        if (typeof p.since === "number") stableKeys.add(p.key);
  }
  return stableKeys.has(key);
}
