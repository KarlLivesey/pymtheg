// SPDX-License-Identifier: MIT
/**
 * A method of a type's own (`impl#[Flags]insert()`) that rust-analyzer names
 * and no code declares that was read: a macro, a build script or a file that
 * was not read has it. Which one cannot be told, so nothing says it: a call of the
 * method leads to the type, and the link says that the method is not written.
 */
import type { ParsedSymbol } from "./scip.js";
import type { JoinFile } from "./toolchain-join.js";

/** Gives the index's name of the type, unless some file has such a method. The
 * index shortens the type's name in the method's, so another type of that name
 * in the crate may be meant: then none is given. */
export function openUnwritten(
  files: readonly JoinFile[],
  defined: ReadonlyMap<string, unknown>,
) {
  let types: Map<string, number> | undefined;
  const typesNamed = (symbol: string) => {
    const key = (type: string) => type.replace(/ (?:\S*\/)?([^/ ]+#)$/, " $1");
    if (!types) {
      types = new Map();
      for (const type of defined.keys())
        if (type.endsWith("#"))
          types.set(key(type), (types.get(key(type)) ?? 0) + 1);
    }
    return types.get(key(symbol));
  };
  let written: Map<string, string[]> | undefined;
  const methodsNamed = (name: string) => {
    if (!written) {
      written = new Map();
      for (const { result } of files)
        for (const { kind, name: own, identity = "" } of result.symbols)
          if (kind === "method")
            written.set(own, [...(written.get(own) ?? []), identity]);
    }
    return written.get(name) ?? [];
  };
  return (symbol: string, parsed: ParsedSymbol): string | undefined => {
    const { path, kinds, last: method, descriptorsComplete } = parsed;
    const [impl, self = ""] = path.slice(-3);
    const type = /^[A-Za-z_]\w*(?=<|$)/.exec(self)?.[0];
    const at = symbol.lastIndexOf("impl#[");
    if (
      !descriptorsComplete ||
      impl !== "impl" ||
      kinds.slice(-3).join(" ") !== "type typeparam method" ||
      !type ||
      at < 0
    )
      return undefined;
    const own = new RegExp(`\\b${type}(?:<.*>)?::${method}$`);
    const target = `${symbol.slice(0, at)}${type}#`;
    return typesNamed(target) !== 1 ||
      methodsNamed(method).some((identity) => own.test(identity))
      ? undefined
      : target;
  };
}
