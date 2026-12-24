// SPDX-License-Identifier: MIT
// What a file stores so that the values its calls hand over can settle what
// other files leave open: `export function run(plugin) { plugin.start(); }`
// is called from files the checker never reads with it, some of them in
// other projects. Each file describes its own side (handed-extract.ts), found
// by the function it is about; the stage that decides targets joins them
// (handed-join.ts), with no checker.
import type { Json, LibraryTarget } from "../../types.js";
import type { Lead } from "./handed-leads.js";

/** A declaration of the checkout: its file and symbol key. */
export type Place = readonly [file: string, key: string];

/** A value, as the file that has it can describe it. Numbers are places in
 * the file's `values`, and in its `types` for a type. */
export type Value =
  | readonly ["type", number]
  /** Something of this type, which does not say what functions are in it. */
  | readonly ["like", number]
  | readonly ["function", ...Place]
  /** A parameter of a function of this file, by the function's key. */
  | readonly ["parameter", string, number]
  | readonly ["member", number, string]
  /** What a call gives, with its number of arguments (-1: not known). */
  | readonly ["result", number, number]
  | readonly ["any of", readonly number[]]
  /** Undefined, where a default stands in for it. */
  | readonly ["absent"]
  /** A value that is not followed, and why. */
  | readonly ["unknown", string];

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
  /** Every other use, but for imports and exports; of an object, of the
   * member named, or of all. A function kept in an object as `member` can be
   * called from there: `holder` is that object. */
  uses?: { in: string; how: string; holder?: Place; member?: string }[];
  /** A value of the file rests on what the function returns. */
  result?: true;
  /** The names this file's module shows it to others under (`default` too). */
  shows?: string[];
  /** Of an object: the functions kept in it. */
  keeps?: Place[];
  /** Under `UNREAD_KEY`. */
  names?: string[];
  /** Under `LEADS_KEY`. */
  leads?: Lead[];
}

/** The key that finds what files say of a declaration. */
export const factKey = (place: Place): string => JSON.stringify(place);
export const placeOf = (key: string): Place => JSON.parse(key) as Place;
/** The key of files with calls that a value can settle. */
export const OPEN_KEY = "open";
/** The key of files whose facts the compiler could not give: any function of
 * one of the `names` may be used there. */
export const UNREAD_KEY = "unread";
/** The key of files with imports that lead to no module the checker reads. */
export const LEADS_KEY = "leads";
/**
 * What several projects' readings of one file say together: the same, or that
 * the file uses these functions in ways that are not known.
 */
export function tiedFacts(datas: readonly { [key: string]: Json }[]): {
  [key: string]: Json;
} {
  const same = (name: string) =>
    datas.every(
      (data) => JSON.stringify(data[name]) === JSON.stringify(datas[0]![name]),
    );
  const { handed, keyed } = datas[0]!;
  if (same("handed") && same("keyed"))
    return { ...(handed && { handed }), ...(keyed && { keyed }) };
  const names = new Set(datas.flatMap((data) => Object.keys(data.keyed ?? {})));
  names.delete(OPEN_KEY);
  names.delete(UNREAD_KEY);
  names.delete(LEADS_KEY);
  const leads = new Map(
    datas.flatMap(({ keyed }) =>
      (
        (keyed as Record<string, KeyedFacts> | undefined)?.[LEADS_KEY]?.leads ??
        []
      ).map((lead) => [JSON.stringify(lead), lead] as const),
    ),
  );
  const unread = datas.flatMap(
    ({ keyed }) =>
      (keyed as Record<string, KeyedFacts> | undefined)?.[UNREAD_KEY]?.names ??
      [],
  );
  const how = "its file is read differently by its projects";
  return {
    keyed: {
      ...Object.fromEntries(
        [...names].sort().map((name) => [name, { uses: [{ in: "", how }] }]),
      ),
      ...(unread.length && {
        [UNREAD_KEY]: { names: [...new Set(unread)].sort() },
      }),
      ...(leads.size && {
        [LEADS_KEY]: { leads: [...leads.values()] as unknown as Json },
      }),
    },
  };
}

/** Why a call is open where the values its callers hand over can settle it. */
export const SETTLED_REASONS: ReadonlySet<string> = new Set([
  "any-receiver",
  "no-symbol",
]);

/** With every call that callers settle: nothing in the graph would say that a
 * file no language module reads calls the function too. */
export const unreadCallersAssumption = "no-callers-in-unread-files";
export const unreadCallersAssumptionText =
  "The targets are what every call of the enclosing function in the project hands over. A call from a module loaded by a computed name, or by what is built from this project and put elsewhere, would not be seen.";
