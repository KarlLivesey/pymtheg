// SPDX-License-Identifier: MIT
// How many types the arguments of a type are, written out. The compiler reads
// them through whenever it compares two such types, and one that is there
// twice it reads twice: `[T, T]` within itself doubles its work each time,
// though it makes hardly a type for it. In
// `interface List<T> { pairs: List<[T, T]> }` that never ends.
import ts from "typescript";

interface Mapper {
  target?: ts.Type;
  targets?: readonly unknown[];
  mapper1?: Mapper;
  mapper2?: Mapper;
}
type Inner = ts.Type & {
  mapper?: Mapper;
  /** Of a reference, once the compiler has worked them out. */
  resolvedTypeArguments?: readonly ts.Type[];
};

/** More than this is not described. Of the types of redux-toolkit,
 * react-hook-form, trpc, vite and astro the largest has 10,621. */
export const LARGEST = 25_000;

const sizes = new WeakMap<ts.Type, number>();
/** The size of a type's arguments, or something past LARGEST. */
export function argumentSize(type: ts.Type): number {
  const known = sizes.get(type);
  if (known !== undefined) return known;
  // One that is an argument of itself.
  sizes.set(type, 0);
  let size = 0;
  for (const part of type.isUnionOrIntersection()
    ? type.types
    : argumentsOf(type))
    size += 1 + argumentSize(part);
  size = Math.min(size, LARGEST + 1);
  sizes.set(type, size);
  return size;
}

/** What a type is given for its parameters, as far as the compiler has it: it
 * is not asked to work anything out. */
function argumentsOf(type: ts.Type): readonly ts.Type[] {
  const { aliasTypeArguments, resolvedTypeArguments, mapper } = type as Inner;
  return (
    aliasTypeArguments ?? resolvedTypeArguments ?? (mapper ? given(mapper) : [])
  );
}
const givenBy = new WeakMap<Mapper, readonly ts.Type[]>();
function given(mapper: Mapper): readonly ts.Type[] {
  const known = givenBy.get(mapper);
  if (known) return known;
  const { target, targets = [], mapper1, mapper2 } = mapper;
  const found = new Set<ts.Type>(target ? [target] : []);
  // The compiler infers some late, and gives a function for them.
  for (const each of targets)
    if (typeof each !== "function") found.add(each as ts.Type);
  for (const part of [mapper1, mapper2])
    if (part) for (const each of given(part)) found.add(each);
  const all = [...found];
  givenBy.set(mapper, all);
  return all;
}
