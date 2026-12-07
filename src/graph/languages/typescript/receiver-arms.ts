// SPDX-License-Identifier: MIT
/**
 * C-41: whether the checker's declaration for a member call `receiver.name()`
 * can have come from a union it reduced.
 *
 * When a value is computed from several producers (`pick ? one : two`,
 * `a ?? b`, an array literal's element, an inferred return with several
 * `return`s), the checker forms a union of their types with subtype
 * reduction. Structurally identical object types reduce to one of them, and
 * the member's declaration list then names that arm's member only: a wrong
 * definite link when the other arm was chosen. This applies to interface,
 * type-literal, class and object-literal members alike.
 *
 * So the receiver's chain is walked to its producers, step by step. Each
 * value resolves to its arms: the types of the producers it can come from.
 * A value with one producer has one arm. A step whose type is written (a
 * declaration with a type annotation, a call whose signature writes its
 * return type, an assertion) is one arm, the checker's type there: written
 * types are never reduced. A step the walk cannot follow makes the whole
 * receiver unknown.
 *
 * The member is then looked up on each arm. If the arms' members are the
 * checker's member, its answer stands. If not, the arms' members replace it:
 * a candidate set when there are several, the right single member when the
 * checker picked a wrong one (`formats[1].format()` with
 * `formats = [csv, tsv]`). An unknown receiver, or an arm without the
 * member, leaves the call unresolved (`reduced-receiver`).
 *
 * Only declarations reached through the checker's symbols are read, so the
 * walk depends on no file outside the importing file's type-checking
 * inputs: the files that declare what the receiver's chain names.
 */
import ts from "typescript";
import {
  type Arm,
  type Arms,
  createWalk,
  declarationsOf,
  receiverStatistics,
  recordedSteps,
  type Walk,
  type WalkSteps,
} from "./receiver-arms-walk.js";
import { expressionSteps } from "./receiver-arms-compute.js";
import { declarationSteps } from "./receiver-arms-declarations.js";
import { memberWriteSteps } from "./receiver-arms-member-writes.js";
import { referenceSteps } from "./receiver-arms-references.js";
import { instanceSteps } from "./receiver-arms-instances.js";
import { parameterSteps } from "./receiver-arms-parameters.js";
import { callSteps } from "./receiver-arms-calls.js";
import { memberSteps } from "./receiver-arms-members.js";
import { arraySteps } from "./receiver-arms-arrays.js";

export {
  MAX_DEPTH,
  MAX_STEPS,
  receiverStatistics,
  setStepBudget,
} from "./receiver-arms-walk.js";

export type ReceiverVerdict =
  /** The checker's member stands. */
  | undefined
  /** The receiver could not be followed: unresolved. */
  | "unverified"
  /** The arms' members, in place of the checker's. */
  | readonly ts.Symbol[];

export function receiverArms(
  checker: ts.TypeChecker,
  isWrite: (node: ts.Node) => number,
  program?: ts.Program,
) {
  // The walk's steps, filled in from each file; they call each other through `w`.
  const w = createWalk(checker, isWrite, program) as Walk;
  const steps: WalkSteps = {
    ...expressionSteps(w),
    ...declarationSteps(w),
    ...memberWriteSteps(w),
    ...referenceSteps(w),
    ...instanceSteps(w),
    ...parameterSteps(w),
    ...callSteps(w),
    ...memberSteps(w),
    ...arraySteps(w),
  };
  Object.assign(w, recordedSteps(steps));
  const { active, checking, membersActive, arraysActive, nullish } = w;

  /** The receiver's arms; undefined when the walk cannot follow it or stops at a limit. */
  function walkArms(receiver: ts.Expression): Arms {
    receiverStatistics.calls++;
    w.steps = 0;
    w.deepest = 0;
    w.reach = 0;
    w.overBudget = false;
    w.overDepth = false;
    let found: Arms;
    try {
      found = w.arms(receiver);
    } catch (error) {
      // A stack overflow (in the walk or the checker it asks) is not an
      // answer: it reaches extract.ts, which rebuilds the program (CheckerLimit).
      active.clear();
      checking.clear();
      membersActive.clear();
      arraysActive.clear();
      w.depth = 0;
      throw error;
    } finally {
      if (w.steps > receiverStatistics.maxSteps)
        receiverStatistics.maxSteps = w.steps;
      if (w.deepest > receiverStatistics.maxDepth)
        receiverStatistics.maxDepth = w.deepest;
      if (w.overBudget) receiverStatistics.budgetCuts++;
      if (w.overDepth) receiverStatistics.depthCuts++;
    }
    // The budget or the depth limit was reached: whatever was found is not
    // all the walk would follow.
    return w.overBudget || w.overDepth ? undefined : found;
  }

  /**
   * The members of `receiver.name` when the checker types the receiver
   * `any`: the values that flow into it decide. Every arm must have a known
   * type with a named member; any arm that is `any`, unknown, nullish or
   * open leaves the receiver unknown (undefined).
   */
  function flowed(
    receiver: ts.Expression,
    name: string,
  ): readonly ts.Symbol[] | undefined {
    if (name.startsWith("#")) return undefined;
    const found = walkArms(receiver);
    if (!found?.length) return undefined;
    const members: ts.Symbol[] = [];
    for (const arm of found) {
      if (arm.generic) return undefined;
      for (const part of arm.type.isUnion() ? arm.type.types : [arm.type]) {
        if (
          nullish(part) ||
          part.flags &
            (ts.TypeFlags.Any |
              ts.TypeFlags.Unknown |
              ts.TypeFlags.Never |
              ts.TypeFlags.TypeParameter |
              ts.TypeFlags.IndexedAccess)
        )
          return undefined;
        const member = checker.getPropertyOfType(
          checker.getApparentType(part),
          name,
        );
        if (!member || !declarationsOf(member).length) return undefined;
        if (!members.includes(member)) members.push(member);
      }
    }
    return members;
  }

  /**
   * Whether the checker's `symbol` for `receiver.name` stands, and if not,
   * the members that replace it.
   */
  function verdict(
    receiver: ts.Expression,
    name: string,
    symbol: ts.Symbol,
  ): ReceiverVerdict {
    if (name.startsWith("#")) return undefined;
    const found = walkArms(receiver);
    if (!found) return "unverified";
    if (!found.length) return undefined;
    // Control flow narrows the value at the receiver (`typeof r === "string"
    // ? r : r.toString()`, `instanceof`): the arms the checker's own type
    // there can hold. A reduction keeps both arms (each is assignable to the
    // reduced one); narrowing drops the parts it excludes.
    const at = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
    const parts = (type: ts.Type) => (type.isUnion() ? type.types : [type]);
    const own = new Set(parts(at));
    const split: Arm[] = found.flatMap((arm) =>
      arm.generic || arm.array || arm.items
        ? [arm]
        : parts(arm.type)
            .filter((part) => !nullish(part))
            .map((part) => ({ type: part })),
    );
    // The receiver's declared type, before control flow narrowed it, holds
    // every arm part for part: the checker reduced nothing, and its
    // narrowing (`actual instanceof Node` over `Node | DOMTokenList`,
    // structurally the same) is its own answer (C-41 review 4: vitest).
    const named = checker.getSymbolAtLocation(receiver);
    if (
      named &&
      (ts.isIdentifier(receiver) || ts.isPropertyAccessExpression(receiver))
    ) {
      const declared = new Set(
        parts(checker.getNonNullableType(checker.getTypeOfSymbol(named))),
      );
      if (
        split.length > 0 &&
        split.every(
          (arm) =>
            !arm.generic && !arm.array && !arm.items && declared.has(arm.type),
        )
      )
        return undefined;
    }
    // A primitive part is held only by a primitive of its kind (`string` is
    // structurally assignable to a class with only `toString`).
    const PRIMITIVE =
      ts.TypeFlags.StringLike |
      ts.TypeFlags.NumberLike |
      ts.TypeFlags.BigIntLike |
      ts.TypeFlags.BooleanLike |
      ts.TypeFlags.ESSymbolLike;
    const held = split.filter((arm) => {
      if (arm.generic || arm.array || arm.items) return true;
      const primitive = arm.type.flags & PRIMITIVE;
      if (primitive) return [...own].some((part) => part.flags & primitive);
      return checker.isTypeAssignableTo(arm.type, at);
    });
    // Nothing the checker's type holds: it is not one of the arms, so not a
    // union the checker reduced (a reduction keeps an arm, and every arm is
    // assignable to it). A narrowing the walk does not see: its answer stands.
    if (!held.length) return undefined;
    const kept = held;
    // An open type parameter (from a generic body walked from outside) never
    // supplies a member, unless it is the checker's own type here (inside
    // that generic body, where its constraint is the answer).
    if (
      kept.some(
        (arm) =>
          !arm.generic &&
          !own.has(arm.type) &&
          !!(
            arm.type.flags &
            (ts.TypeFlags.TypeParameter | ts.TypeFlags.IndexedAccess)
          ) &&
          !(arm.type as { isThisType?: boolean }).isThisType,
      )
    )
      return "unverified";
    // The checker's own type, part for part: its answer stands.
    if (
      kept.length === own.size &&
      kept.every(
        (arm) => !arm.generic && !arm.array && !arm.items && own.has(arm.type),
      )
    )
      return undefined;
    const members: ts.Symbol[] = [];
    for (const arm of kept) {
      const member = checker.getPropertyOfType(
        checker.getApparentType(arm.type),
        name,
      );
      if (!member) {
        // One arm without a named member (an index signature): the checker's
        // own lookup decides, as before.
        if (kept.length === 1) return undefined;
        return "unverified";
      }
      if (arm.generic) {
        const counterpart = checker.getPropertyOfType(
          checker.getApparentType(arm.generic),
          name,
        );
        if (!counterpart || !w.sameDeclarations(member, counterpart))
          return "unverified";
      }
      if (!members.includes(member)) members.push(member);
    }
    const expected = new Set(members.flatMap(declarationsOf));
    const actual = declarationsOf(symbol);
    if (
      actual.length === expected.size &&
      actual.every((declaration) => expected.has(declaration))
    )
      return undefined;
    return members;
  }
  return { verdict, flowed };
}
