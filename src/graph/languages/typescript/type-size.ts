// SPDX-License-Identifier: MIT
// How many types the arguments of a type are, written out. The compiler reads
// those of a reference through whenever it compares two
// (`isTypeReferenceWithGenericArguments`), and one that is there twice it
// reads twice: `[T, T]` within itself doubles its work each time, though it
// makes hardly a type for it. Under `interface List<T> { pairs: List<[T, T]> }`
// that never ends.
import ts from "typescript";

type Reference = ts.TypeReference & {
  /** Once the compiler has worked them out. */
  resolvedTypeArguments?: readonly ts.Type[];
  /** Set on one whose arguments wait until they are asked for. */
  node?: ts.Node;
};

/** More than this is not described. The largest in redux-toolkit, trpc,
 * react-hook-form, vite and astro is 150. */
export const LARGEST = 1_000;

const sizes = new WeakMap<ts.Type, number>();
/** The size of a type's arguments, or something past LARGEST. */
export function argumentSize(type: ts.Type): number {
  if (
    !(type.flags & ts.TypeFlags.Object) ||
    !((type as Reference).objectFlags & ts.ObjectFlags.Reference)
  )
    return 0;
  const { resolvedTypeArguments: all, node } = type as Reference;
  if (!all || node) return 0;
  let size = sizes.get(type);
  if (size === undefined) {
    // One that is an argument of itself.
    sizes.set(type, 0);
    size = 0;
    for (const each of all) size += 1 + argumentSize(each);
    size = Math.min(size, LARGEST + 1);
    sizes.set(type, size);
  }
  return size;
}
