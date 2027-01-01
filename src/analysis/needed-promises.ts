// SPDX-License-Identifier: MIT
/** Which promises a result rests on, found by asking again without them: of
 * those that the callers of a callable keep, and of what the operations that
 * it calls answer with. The analysis itself knows nothing of this, and no
 * outcome can change through it.
 *
 * Named is a smallest set with which the result holds by itself, as more would
 * blame conditions that it does not need, and less would leave one out. Where
 * either of two is enough, one of them is named. */
import type { Callable, Expr } from "../language/ast.js";
import { callable, type ProjectIR } from "../semantic/core.js";
import { boundCondition, condition } from "../reporting/promises.js";
import type { Taken } from "../shared/taken.js";

/** A condition that can be left out, and what that takes for granted. */
interface Left {
  of: Callable;
  /** A condition of it, or the input that a `bound` is about. */
  clause: Expr | string;
  taken: Taken;
}
/** All that the analysis of `owner` can take for granted. */
function inReach(ir: ProjectIR, owner: Callable): Left[] {
  const called = new Set(
    ir.edges.flatMap(({ from, to, kind }) => {
      const target = from === owner.id && kind === "call" && ir.symbols.get(to);
      return target && callable(target) && target.kind === "op" ? [target] : [];
    }),
  );
  return [
    ...Object.keys(owner.meta.bounds).map((name) => ({
      of: owner,
      clause: name,
      taken: boundCondition(ir, owner, name),
    })),
    ...owner.meta.requires.map((clause) => ({
      of: owner,
      clause,
      taken: condition(ir, "callers", owner.id, clause.span),
    })),
    ...[...called].flatMap((of) =>
      of.meta.ensures.map((clause) => ({
        of,
        clause,
        taken: condition(ir, "answers", of.id, clause.span),
      })),
    ),
  ];
}
/** The callable and the project as if only what is kept were promised. The
 * project has the whole callable: what it asks of whoever calls it, it asks of
 * itself too where it calls itself. */
function keeping(
  ir: ProjectIR,
  owner: Callable,
  all: readonly Left[],
  kept: ReadonlySet<Left>,
): [ProjectIR, Callable] {
  const keptOf = (of: Callable): Callable => {
    const clauses = new Set(
        all
          .filter((one) => one.of === of && kept.has(one))
          .map((one) => one.clause),
      ),
      { bounds, requires, ensures } = of.meta;
    return {
      ...of,
      meta: {
        ...of.meta,
        ...(of === owner
          ? {
              requires: requires.filter((one) => clauses.has(one)),
              bounds: Object.fromEntries(
                Object.entries(bounds).filter(([name]) => clauses.has(name)),
              ),
            }
          : { ensures: ensures.filter((one) => clauses.has(one)) }),
      },
    };
  };
  const symbols = new Map(ir.symbols);
  for (const of of new Set(all.map((one) => one.of)))
    if (of !== owner) symbols.set(of.id, keptOf(of));
  return [{ ...ir, symbols }, keptOf(owner)];
}
/** How much is asked again in one design. What is open when it is used up
 * names all that is in reach. */
export interface AskedAgain {
  left: number;
}
/** In steps of the analysis, each with all that is known by then. One took 50
 * to 200 ns in designs of every shape (1 January 2027): at most 0.3 s. */
export const askedAgain = (): AskedAgain => ({ left: 1_500_000 });

export interface Needed {
  takes: Taken[];
  /** All in reach: it was too much to ask which of them it needs. */
  isAll?: true;
}
/** For each property of `standing` what it rests on: every promise without
 * which it falls, and no more than it stands with by themselves. Where one of
 * several is enough, that is one of them. */
export function neededPromises(
  ir: ProjectIR,
  owner: Callable,
  standing: readonly string[],
  /** What asking once takes. */
  size: number,
  budget: AskedAgain,
  /** What stands in a project: the same analysis. */
  ask: (ir: ProjectIR, owner: Callable) => ReadonlySet<string>,
): Map<string, Needed> {
  const all = inReach(ir, owner),
    found = new Map<string, Needed>();
  if (!all.length) {
    for (const id of standing) found.set(id, { takes: [] });
    return found;
  }
  const known = new Map<string, ReadonlySet<string>>();
  /** Undefined where that would be too much. */
  const standsWith = (
    kept: readonly Left[],
  ): ReadonlySet<string> | undefined => {
    const set = new Set(kept),
      key = all.map((one) => (set.has(one) ? "1" : "0")).join("");
    const before = known.get(key);
    if (before || budget.left < size) return before;
    budget.left -= size;
    const stands = ask(...keeping(ir, owner, all, set));
    known.set(key, stands);
    return stands;
  };
  /** The fewest of `from` that `id` needs beside `have`, by halves; undefined
   * where that is too much. */
  const fewest = (
    id: string,
    have: readonly Left[],
    from: readonly Left[],
  ): Left[] | undefined => {
    const stands = standsWith(have);
    if (!stands) return undefined;
    if (stands.has(id)) return [];
    if (from.length < 2) return [...from];
    const half = from.length >> 1,
      [first, second] = [from.slice(0, half), from.slice(half)];
    const late = fewest(id, [...have, ...first], second),
      early = late && fewest(id, [...have, ...late], first);
    return early && [...early, ...late];
  };
  const byItself = standsWith([]);
  const open = standing.filter((id) => {
    if (byItself?.has(id)) found.set(id, { takes: [] });
    return !byItself?.has(id);
  });
  // Without each one, where there is room for all of them.
  const without =
    open.length && budget.left >= all.length * size
      ? all.map((one) => standsWith(all.filter((other) => other !== one)))
      : [];
  for (const id of open) {
    const alone = all.filter((_, at) => without[at] && !without[at].has(id)),
      more = without.length
        ? fewest(
            id,
            alone,
            all.filter((one) => !alone.includes(one)),
          )
        : undefined;
    const needed = more && new Set([...alone, ...more]);
    found.set(id, {
      takes: all
        .filter((one) => !needed || needed.has(one))
        .map(({ taken }) => taken),
      ...(!needed && { isAll: true as const }),
    });
  }
  return found;
}
