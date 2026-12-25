// SPDX-License-Identifier: MIT
/**
 * The methods a standard derive writes for a type of the project.
 * rust-analyzer names them (`impl#[Foo][Clone]clone()`), but no text declares
 * them: a call of one reaches the trait's method, as it does where the source
 * alone tells the type. That the derive is the standard library's is proven
 * by what rust-analyzer names where the type writes it.
 */
import { preludeDerives } from "./library-std.js";
import { parseSymbol, type ParsedSymbol } from "./scip.js";
import type { JoinFile } from "./toolchain-join.js";
import type { ScipOccurrences } from "./toolchain-join-trace.js";
import { textByte, type FileText } from "./toolchain-join-text.js";

export interface DerivedMethod {
  /** The trait's method, by its path in `core`. */
  symbol: string;
  /** The type that has the derive. */
  type: DerivedFor;
}
/** A type of the project whose derive writes a method: its graph id and
 * identity. */
export type DerivedFor = { id: string; identity: string };

const STANDARD = new Set(["core", "alloc", "std"]);

export function openDerives(
  files: readonly JoinFile[],
  texts: ReadonlyMap<string, FileText>,
  { defs, defCount, occurrences, duplicateDocuments }: ScipOccurrences,
) {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const known = new Map<string, DerivedMethod | undefined>();

  const find = (
    symbol: string,
    { path, kinds, descriptorsComplete }: ParsedSymbol,
  ): DerivedMethod | undefined => {
    const [impl, self = "", written = "", method = ""] = path.slice(-4);
    // `PartialEq<Self>`: a derive compares a type with itself only.
    const trait = written.replace(/<Self>$/, "");
    const home = preludeDerives.get(trait);
    const at = symbol.lastIndexOf("impl#[");
    if (
      !descriptorsComplete ||
      impl !== "impl" ||
      kinds.slice(-4).join(" ") !== "type typeparam typeparam method" ||
      home === undefined ||
      at < 0
    )
      return undefined;
    // The type is declared where its derive writes the impl.
    const name = /^[A-Za-z_]\w*(?=<|$)/.exec(self)?.[0];
    const key = `${symbol.slice(0, at)}${name}#`;
    const def = defs.get(key);
    const file = def && byPath.get(def.path);
    if (!name || !file || defCount.get(key) !== 1) return undefined;
    if (duplicateDocuments.has(file.path)) return undefined;
    const text = texts.get(file.path)!;
    const index = file.result.symbols.findIndex(
      ({ name: own, kind, range }) =>
        own === name &&
        ["struct", "enum", "union"].includes(kind) &&
        textByte(text, range.start) <= def.s &&
        def.e <= textByte(text, range.end),
    );
    const type = file.result.symbols[index];
    const derives = file.result.links.filter((link) => {
      const { libraryMacroFlavor, conditions } = (link.data ?? {}) as {
        libraryMacroFlavor?: string;
        conditions?: string[];
      };
      const written = (type?.data as { conditions?: string[] } | undefined)
        ?.conditions;
      return (
        type !== undefined &&
        link.sourceKey === type.key &&
        libraryMacroFlavor === "derive" &&
        link.targetName.split("::").at(-1) === trait &&
        // One under a condition of its own is not in every build. Those the
        // type has too can be written twice, until a file is stored.
        (conditions ?? []).every((each) => written?.includes(each))
      );
    });
    if (derives.length !== 1) return undefined;
    const end = textByte(text, derives[0]!.range.end);
    const named = (occurrences.get(file.path) ?? []).filter(
      (each) => each.e === end && each.s === end - trait.length,
    );
    const standard =
      named.length > 0 &&
      named.every((each) => {
        const macro = parseSymbol(each.symbol);
        return STANDARD.has(macro.crate) && macro.path.at(-1) === trait;
      });
    return standard
      ? {
          symbol: `${home}::${trait}::${method}`,
          type: {
            id: file.symbolIds[index]!,
            identity: type!.identity ?? name,
          },
        }
      : undefined;
  };

  return (symbol: string, parsed: ParsedSymbol) => {
    if (!known.has(symbol)) known.set(symbol, find(symbol, parsed));
    return known.get(symbol);
  };
}
