// SPDX-License-Identifier: MIT
// What a file stores so that the values its calls hand over can settle what
// other files leave open: `export function run(plugin) { plugin.start(); }`
// is called from files the checker never reads with it, some of them in
// other projects. Each file describes its own side (handed-extract.ts), found
// by the function it is about; the stage that decides targets joins them
// (handed-join.ts), with no checker.
import type { Json, LibraryTarget } from "../../types.js";

/** A declaration of the checkout: its file and symbol key. */
export type Place = readonly [file: string, key: string];

/** A value, as the file that has it can describe it. Numbers are places in
 * the file's `values`, and in its `types` for a type. */
export type Value =
  | readonly ["type", number]
  | readonly ["function", ...Place]
  /** A parameter of a function of this file, by the function's key. */
  | readonly ["parameter", string, number]
  | readonly ["member", number, string]
  /** What a call gives, with its number of arguments (-1: not known). */
  | readonly ["result", number, number]
  | readonly ["any of", readonly number[]]
  /** What a package's entry source gives by a name (`exportPlace`), where the
   * package's own entry is not there. */
  | readonly ["exported", ...Place]
  /** A value that is not followed. */
  | readonly ["unknown"];

/** Whether a value rests on one that `is` so: itself, or what it is made of. */
export function reaches(
  values: readonly Value[],
  from: number,
  is: (value: Value) => boolean,
): boolean {
  const seen = new Set([from]);
  for (const at of seen) {
    const value = values[at]!;
    if (is(value)) return true;
    if (value[0] === "any of") for (const one of value[1]) seen.add(one);
    else if (value[0] === "member" || value[0] === "result") seen.add(value[1]);
  }
  return false;
}
/** What a call gives with this many arguments: types (-1: one this file does
 * not hand over). */
export type Overload = [least: number, most: number, types: number[]];
/** A member of a type: where it is declared, and what it gives. */
export interface HandedMember {
  /** In the checkout. */
  places?: Place[];
  /** In a library: its unit, of `units`, and symbol. */
  library?: [unit: number, symbol: string][];
  /** Empty: a function, and no overload gives a type this file describes. */
  gives?: Overload[];
  /** The types of a member that is no function (left out: as above). */
  holds?: number[];
}
export interface HandedType {
  /** Its name and what its members say: the same type, handed over by two
   * files, has one id. */
  id: string;
  members: [name: string, member: HandedMember][];
  /** What a call of the value itself gives, as for a member. */
  gives?: Overload[];
}

/** A file's side: `ParseResult.data.handed`, as one text. It is many small
 * lists, which cost more to hand from process to process than to write, and
 * few files' are ever read. */
export interface HandedFacts {
  values: Value[];
  types: HandedType[];
  units: Omit<LibraryTarget, "symbol">[];
  /** The calls without an answer that a value can settle: the link's place in
   * the file's links, the value, and the member called on it (null: the
   * value itself is called). */
  open: [link: number, value: number, member: string | null][];
}

export const writtenFacts = (facts: HandedFacts): string =>
  JSON.stringify(facts);
/** The facts of a file's data. */
export function factsIn(data: Json | undefined): {
  handed: HandedFacts;
  keyed: Record<string, KeyedFacts> | undefined;
} {
  const { handed, keyed } = (data ?? {}) as unknown as {
    handed?: string;
    keyed?: Record<string, KeyedFacts>;
  };
  return {
    handed: handed
      ? (JSON.parse(handed) as HandedFacts)
      : { values: [], types: [], units: [], open: [] },
    keyed,
  };
}

/** What one file says of a function or of an object that holds functions:
 * `ParseResult.data.keyed`, by `factKey`. */
export interface KeyedFacts {
  /** In the function's own file. */
  own?: {
    /** What an argument left out stands for (null: undefined). */
    defaults: (number | null)[];
    /** Left out where the checker gives its calls a type of their own, or
     * one that rests on their arguments. */
    returns?: number[];
  };
  /** Direct calls: the symbol they are in, and a value for each argument (-1
   * for one that is typed). Of an object, the calls of its members. */
  calls?: { in: string; args: number[]; member?: string }[];
  /** The objects a function is kept in, and its name there: it can be called
   * from them. */
  kept?: [holder: Place, member: string][];
  /** A value of the file rests on what the function returns. */
  result?: true;
  /** Of an object: the functions kept in it. */
  keeps?: Place[];
}

/** The key that finds what files say of a declaration. */
export const factKey = (place: Place): string => JSON.stringify(place);
export const placeOf = (key: string): Place => JSON.parse(key) as Place;
/** Where an entry source says what it exports by a name: as what it returns. */
export const exportPlace = (file: string, name: string): Place => [
  file,
  `export:${name}`,
];
/** The key of files with calls that a value can settle. */
export const OPEN_KEY = "open";
/** What several projects' readings of one file say together: nothing where
 * they differ, and then its functions are not followed. */
export function tiedFacts(datas: readonly { [key: string]: Json }[]): {
  [key: string]: Json;
} {
  const [first] = datas.map(({ handed, keyed }) => ({
    ...(handed && { handed }),
    ...(keyed && { keyed }),
  }));
  const text = JSON.stringify(first);
  return datas.every(
    ({ handed, keyed }) =>
      JSON.stringify({
        ...(handed && { handed }),
        ...(keyed && { keyed }),
      }) === text,
  )
    ? first!
    : {};
}

/** Why a name imported from a package of the workspace is open where what the
 * package's entry source exports can tell of it. */
export const ENTRY_REASONS: ReadonlySet<string> = new Set([
  "workspace-build-config-unreadable",
  "workspace-build-output-missing",
  "workspace-entry-source-not-stated",
  "workspace-entry-unavailable",
]);
/** Why such a name is open once the source says what it is. */
export const NAMED_BY_ENTRY = "named-by-package-entry";
/** Why a call is open where the values its callers hand over can settle it. */
export const SETTLED_REASONS: ReadonlySet<string> = new Set([
  "any-receiver",
  "no-symbol",
]);
export const OPEN_REASONS: ReadonlySet<string> = new Set([
  ...SETTLED_REASONS,
  ...ENTRY_REASONS,
]);
