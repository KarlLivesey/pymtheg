// SPDX-License-Identifier: MIT
// Types that never end. `interface List<T> { pairs: List<[T, T]> }` under a
// type that maps every member holds a larger type at every level, and each
// takes the compiler longer to work out than the one before. Whoever walks
// types by what they hold stops at such a one before asking for its members.
import ts from "typescript";

type Mapper = {
  kind: number;
  target?: ts.Type;
  targets?: readonly unknown[];
  mapper1?: Mapper;
  mapper2?: Mapper;
};
type Inner = ts.Type & {
  mapper?: Mapper;
  /** Of a reference, once the compiler has worked them out. */
  resolvedTypeArguments?: readonly ts.Type[];
  root?: { node: ts.Node };
};

/** How often one declaration may come within itself with arguments of the same
 * kinds that are no smaller. */
const MOST_AGAIN = 3;

/**
 * Gives a guard for one walk: `within(type, walk)` runs `walk` for what `type`
 * holds, or throws what `grows` gives.
 *
 * Every walk ends. A program has so many declarations, and so many sets of
 * them for the arguments: down an endless path one pair of them comes again
 * without an end. The size of the arguments is a whole number, so it cannot
 * be smaller each time: the times it is not are counted.
 */
export function growthGuard(grows: () => Error) {
  const numbers = new WeakMap<object, number>();
  let numbered = 0;
  const numberOf = (of: object | undefined): number => {
    if (!of) return 0;
    let number = numbers.get(of);
    if (number === undefined) numbers.set(of, (number = ++numbered));
    return number;
  };
  const sizes = new WeakMap<ts.Type, number>();
  /** How deep the arguments of a type stand within one another. */
  const sizeOf = (type: ts.Type): number => {
    const known = sizes.get(type);
    if (known !== undefined) return known;
    // One that is an argument of itself.
    sizes.set(type, 0);
    let size = 0;
    if (type.isUnionOrIntersection())
      for (const each of type.types) size = Math.max(size, sizeOf(each));
    else
      for (const each of argumentsOf(type))
        size = Math.max(size, 1 + sizeOf(each));
    sizes.set(type, size);
    return size;
  };
  /** Which declaration a type is of, whatever its arguments. */
  const kindOf = (type: ts.Type): string => {
    const { flags, aliasSymbol, symbol, root } = type as Inner;
    return `${flags}.${numberOf(aliasSymbol)}.${numberOf(root?.node ?? symbol)}`;
  };
  const kindsOf = (type: ts.Type): string =>
    type.isUnionOrIntersection()
      ? [...new Set(type.types.map(kindOf))].sort().join("|")
      : kindOf(type);
  const open = new Map<string, { size: number; again: number }>();

  return function within<T>(type: ts.Type, walk: () => T): T {
    const key = [
      kindOf(type),
      ...new Set(argumentsOf(type).map(kindsOf)),
    ].join();
    const outer = open.get(key);
    const size = sizeOf(type);
    const again = outer ? outer.again + (size >= outer.size ? 1 : 0) : 0;
    if (again > MOST_AGAIN) throw grows();
    open.set(key, { size, again });
    try {
      return walk();
    } finally {
      if (outer) open.set(key, outer);
      else open.delete(key);
    }
  };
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
