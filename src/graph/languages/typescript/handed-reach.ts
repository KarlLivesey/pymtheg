// SPDX-License-Identifier: MIT
// Which files' open calls an edit can settle otherwise. The facts of the
// files analysed again, before and after, name the functions they concern;
// from there only what rests on a parameter or a result of one of those is
// followed, found by the functions' keys, never by reading every file.
import type { Json, StoredFacts } from "../../types.js";
import {
  factKey,
  factsIn,
  OPEN_KEY,
  placeOf,
  type HandedFacts,
  type KeyedFacts,
} from "./handed-facts.js";

interface Side extends HandedFacts {
  keyed: Record<string, KeyedFacts>;
}
const sideOf = (data: Json | undefined): Side | undefined => {
  const { handed, keyed } = factsIn(data);
  return keyed && { ...handed, keyed };
};

/** The files to decide again beside those analysed, whose data was `before`
 * and is `after`. */
export async function reachedFiles(
  before: ReadonlyMap<string, Json>,
  after: ReadonlyMap<string, Json>,
  stored: StoredFacts,
): Promise<string[]> {
  /** The functions, and objects of functions, whose values may differ. */
  const touched = new Set<string>();
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const [old, now] = [sideOf(before.get(path)), sideOf(after.get(path))];
    if (JSON.stringify(old) === JSON.stringify(now)) continue;
    for (const side of [old, now])
      for (const key of Object.keys(side?.keyed ?? {}))
        if (key !== OPEN_KEY) touched.add(key);
  }
  const reached = new Set<string>();
  const sides = new Map<string, Side | undefined>();
  // Each round follows the functions the one before has added.
  for (let next = [...touched]; next.length; ) {
    // Where their parameters are used, and what says something of them.
    const files = new Set([
      ...(await stored.filesWith(next)),
      ...next.map((key) => placeOf(key)[0]),
    ]);
    const missing = [...files].filter((file) => !sides.has(file));
    const data = await stored.dataOf(missing);
    for (const file of missing) sides.set(file, sideOf(data.get(file)));
    const added = new Set<string>();
    for (const file of files) {
      const side = sides.get(file);
      if (!side) continue;
      const rests = restingOn(file, side, touched);
      if (side.open.some(([, value]) => rests(value))) reached.add(file);
      for (const [key, facts] of Object.entries(side.keyed)) {
        const { own, calls, keeps, writes } = facts;
        const handedOn =
          calls?.some(({ args }) => args.some((value) => rests(value))) ||
          writes?.some(({ value }) => rests(value)) ||
          own?.returns?.some(rests) ||
          own?.defaults.some((value) => value !== null && rests(value));
        if (handedOn && !touched.has(key)) added.add(key);
        // A call of an object's member is one of the function kept there.
        if (keeps && touched.has(key))
          for (const place of keeps)
            if (!touched.has(factKey(place))) added.add(factKey(place));
      }
    }
    for (const key of added) touched.add(key);
    next = [...added];
  }
  return [...reached];
}

/** Whether a value of `file` rests on what a touched function is handed or
 * returns, or on what is written into a touched declaration. */
function restingOn(
  file: string,
  { values }: Side,
  touched: ReadonlySet<string>,
): (value: number) => boolean {
  const known = new Map<number, boolean>();
  return (root) => {
    const before = known.get(root);
    if (before !== undefined) return before;
    // Values can rest on one another in a ring: each is looked at once.
    const seen = new Set([root]);
    let answer = false;
    for (const at of seen) {
      const value = values[at];
      if (!value) continue;
      if (value[0] === "parameter")
        answer = touched.has(factKey([file, value[1]]));
      else if (value[0] === "function" || value[0] === "written")
        answer = touched.has(factKey([value[1], value[2]]));
      else if (value[0] === "any of") for (const one of value[1]) seen.add(one);
      else if (value[0] === "member" || value[0] === "result")
        seen.add(value[1]);
      if (answer) break;
    }
    known.set(root, answer);
    return answer;
  };
}
