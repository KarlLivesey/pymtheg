// SPDX-License-Identifier: MIT
// The types of values a file hands over (handed-extract.ts), described for
// a join that has no checker: each member with where it is declared, and
// which of the types handed over it gives.
import ts from "typescript";
import type { LibraryTarget } from "../../types.js";
import { compare, contentHash } from "../../identity.js";
import type { Extraction } from "./extract-context.js";
import { otherRuntime } from "./global-types.js";
import { factKey } from "./handed-facts.js";
import type {
  HandedFacts,
  HandedType,
  Overload,
  Place,
} from "./handed-facts.js";
import { unnumbered } from "./type-identity.js";

/** What a call gives with so many arguments: the types it can be, undefined
 * where one is not known. */
interface Given {
  least: number;
  most: number;
  parts: ts.Type[] | undefined;
}
interface Description {
  /** Its name, and a digest of where its members are declared. */
  id: string;
  members: [
    string,
    {
      places?: Place[];
      library?: [Unit, symbol: string][];
      gives?: Given[];
      holds?: ts.Type[] | undefined;
    },
  ][];
  gives?: Given[];
}
/** A library's unit, one object for each of a program. */
interface Unit {
  text: string;
  target: Omit<LibraryTarget, "symbol">;
}
const unitsOf = new WeakMap<ts.Program, Map<string, Unit>>();
function unitOf(program: ts.Program, target: Unit["target"]): Unit {
  let units = unitsOf.get(program);
  if (!units) unitsOf.set(program, (units = new Map<string, Unit>()));
  const text = JSON.stringify(target);
  let unit = units.get(text);
  if (!unit) units.set(text, (unit = { text, target }));
  return unit;
}
/** By the checker's own type, and what the answers take from the file. */
const descriptions = new WeakMap<ts.Type, Map<string, Description>>();
/** The most kinds of value a union is followed for. */
const MOST_PARTS = 24;

const digest = (name: string, what: unknown) =>
  `${name} ${contentHash(Buffer.from(JSON.stringify(what))).slice(0, 16)}`;
/** How many steps deep what a type gives and holds tells it from another. The
 * same for every file, not until nothing changes: one type has then one id in
 * two files, though they describe different others beside it. */
const NAMING_ROUNDS = 8;
/** Gives each type an id that another file's description of it has too: its
 * name, and a digest of what its members say without this file's numbers. */
function nameTypes(types: readonly HandedType[]): void {
  for (let round = 0; round < NAMING_ROUNDS; round++) {
    const ids = types.map(({ id }) => id);
    const idsOf = (given: readonly number[]) =>
      given.map((type) => ids[type] ?? "").sort();
    for (const type of types)
      type.id = digest(type.id.slice(0, type.id.lastIndexOf(" ")), [
        type.id,
        ...[...type.members.map(([, member]) => member), type].map((what) => [
          what.gives?.map(([least, most, given]) => [
            least,
            most,
            idsOf(given),
          ]),
          "holds" in what && what.holds && idsOf(what.holds),
        ]),
      ]);
  }
}

/** The types one file hands over, by their places in its facts. */
export function typesHandedOver(ex: Extraction) {
  const { checker, file, importer, program } = ex;
  /** All that `targetsOf` takes from the file that asks. */
  const asker = JSON.stringify([
    importer.manifests,
    otherRuntime(file),
    ex.missingNode,
    ex.missingTypes,
  ]);
  const types: ts.Type[] = [];
  const typePlaces = new Map<ts.Type, number>();
  const declaredType = (type: ts.Type): ts.Type => {
    const apparent = checker.getApparentType(type);
    return (apparent as ts.TypeReference).target ?? apparent;
  };
  /** The kinds of value a type stands for, or undefined where some is not
   * known. */
  function partsOf(type: ts.Type): ts.Type[] | undefined {
    const parts = (type.isUnion() ? type.types : [type]).filter(
      ({ flags }) =>
        !(
          flags &
          (ts.TypeFlags.Undefined |
            ts.TypeFlags.Null |
            ts.TypeFlags.Void |
            ts.TypeFlags.Never)
        ),
    );
    if (
      parts.length > MOST_PARTS ||
      parts.some(
        (part) => part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown),
      )
    )
      return undefined;
    return [...new Set(parts.map(declaredType))];
  }
  /** Kinds of a union in an order of their own. The compiler lists them as
   * it made them, which follows what was asked before. */
  function inOrder(parts: readonly ts.Type[]): ts.Type[] {
    if (parts.length < 2) return [...parts];
    return parts
      .map((part) => {
        const declared = (part.symbol ?? part.aliasSymbol)?.declarations?.[0];
        return {
          part,
          id: descriptionOf(part).id,
          file: declared?.getSourceFile().fileName ?? "",
          at: declared?.pos ?? 0,
        };
      })
      .sort(
        (a, b) => compare(a.id, b.id) || compare(a.file, b.file) || a.at - b.at,
      )
      .map(({ part }) => part);
  }
  function placeOf(type: ts.Type): number {
    let at = typePlaces.get(type);
    if (at === undefined) typePlaces.set(type, (at = types.push(type) - 1));
    return at;
  }
  /** By their text: a type described for another project of the same program
   * has other objects for them. */
  const units = new Map<string, { at: number; target: Unit["target"] }>();
  /** A type as this file hands it over: its description, with the places its
   * units and types have in this file. */
  function handedType(type: ts.Type): HandedType {
    const { id, members, gives } = descriptionOf(type);
    const unitAt = (unit: Unit): number => {
      const known = units.get(unit.text);
      if (known) return known.at;
      const at = units.size;
      units.set(unit.text, { at, target: unit.target });
      return at;
    };
    /** Whether they say more than that one is not known. */
    const describes = (types: readonly number[]) =>
      !types.length || types.some((type) => type >= 0);
    const handed = (parts: readonly ts.Type[] | undefined) =>
      parts
        ?.map((part) => typePlaces.get(part) ?? -1)
        .sort((a, b) => a - b) ?? [-1];
    const overloads = (given: readonly Given[]) => {
      const all = given.map(
        ({ least, most, parts }): Overload => [least, most, handed(parts)],
      );
      return all.some(([, , types]) => describes(types)) ? all : [];
    };
    return {
      id,
      members: members.map(([name, { places, library, gives, holds }]) => {
        const held = gives ? undefined : handed(holds);
        return [
          name,
          {
            ...(places && { places }),
            ...(library && {
              library: library.map(([unit, symbol]) => [unitAt(unit), symbol]),
            }),
            ...(gives && { gives: overloads(gives) }),
            ...(held && describes(held) && { holds: held }),
          },
        ];
      }),
      ...(gives && { gives: overloads(gives) }),
    };
  }
  /** What a type's members are: read once for all files alike in what an
   * answer depends on. */
  function descriptionOf(type: ts.Type): Description {
    const known = descriptions.get(type)?.get(asker);
    if (known) return known;
    const members: Description["members"] = [];
    for (const symbol of checker.getPropertiesOfType(type)) {
      const { name } = symbol;
      if (name.startsWith("__@") || name.startsWith("__#")) continue;
      const found = ex.targetsOf({ symbol, described: true }, "call");
      const held = checker.getNonNullableType(checker.getTypeOfSymbol(symbol));
      const signatures = held.getCallSignatures();
      members.push([
        name,
        {
          ...(!found.reason &&
            found.targets.length && {
              places: found.targets
                .map(({ file, key }): Place => [file, key])
                .sort((a, b) => compare(factKey(a), factKey(b))),
            }),
          ...(!found.reason &&
            found.libraryFacts?.length && {
              library: found.libraryFacts
                .map(({ symbol = "", ...unit }): [Unit, string] => [
                  unitOf(program, unit),
                  symbol,
                ])
                .sort(
                  ([a, one], [b, other]) =>
                    compare(a.text, b.text) || compare(one, other),
                ),
            }),
          ...(signatures.length
            ? { gives: givenBy(signatures, type) }
            : { holds: partsOf(held) }),
        },
      ]);
    }
    // Of a mapped type they come in the order of a union's kinds.
    members.sort(([a], [b]) => compare(a, b));
    const signatures = type.getCallSignatures();
    const description = {
      id: digest(
        // One without members is a function alone. Of two alike in a union the
        // compiler keeps the one it met first, whatever they are called.
        members.length
          ? unnumbered(type.symbol?.name ?? type.aliasSymbol?.name ?? "")
          : "",
        members.map(([name, { places, library }]) => [
          name,
          places,
          library?.map(([unit, symbol]) => [unit.text, symbol]),
        ]),
      ),
      members,
      ...(signatures.length && { gives: givenBy(signatures, type) }),
    };
    let byAsker = descriptions.get(type);
    if (!byAsker)
      descriptions.set(type, (byAsker = new Map<string, Description>()));
    byAsker.set(asker, description);
    return description;
  }
  /** What each overload gives. `this` is the type itself. */
  const givenBy = (signatures: readonly ts.Signature[], self: ts.Type) =>
    signatures.map((signature): Given => {
      const last = signature.declaration?.parameters.at(-1);
      const rest = last && ts.isParameter(last) && last.dotDotDotToken;
      const given = signature.getReturnType();
      return {
        least: (signature as unknown as { minArgumentCount: number })
          .minArgumentCount,
        most: rest ? Number.MAX_SAFE_INTEGER : signature.parameters.length,
        parts: (given as { isThisType?: boolean }).isThisType
          ? [self]
          : partsOf(given),
      };
    });

  /** All of them, once every value of the file has been read. */
  function described(): Pick<HandedFacts, "types" | "units"> {
    const described = types.map(handedType);
    nameTypes(described);
    return {
      types: described,
      units: [...units.values()].map(({ target }) => target),
    };
  }
  return { partsOf, inOrder, placeOf, described };
}
