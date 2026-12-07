// SPDX-License-Identifier: MIT
/**
 * The arms of a member read: a type's member, or an object literal's own
 * property or spread.
 *
 * Part of the receiver walk (receiver-arms.ts); steps in other files are
 * called through `w`.
 */
import ts from "typescript";
import { staticName } from "./object-producers.js";
import {
  type Arm,
  type Arms,
  declarationsOf,
  NO_ARMS,
  type Walk,
  WRITTEN,
} from "./receiver-arms-walk.js";

export function memberSteps(w: Walk) {
  const { typeAt, merge, checker, leaf, membersActive, enter } = w;

  /**
   * Whether the walk's single arm for the value at `owner` is the checker's
   * own type there: then the checker's type at the next step (narrowed by
   * control flow) is that arm's, not a reduced union's.
   */
  function agrees(owners: readonly Arm[], owner: ts.Expression | undefined) {
    return (
      owners.length === 1 &&
      !!owner &&
      !owners[0]!.array &&
      !owners[0]!.items &&
      !owners[0]!.literal &&
      owners[0]!.type === typeAt(owner)
    );
  }

  /** The arms of `name` read from each of `owners` (the value at `owner`). */
  function property(
    owners: Arms,
    name: string,
    at: ts.Node,
    owner?: ts.Expression,
  ): Arms {
    if (!owners) return undefined;
    if (!owners.length) return NO_ARMS;
    const checked = agrees(owners, owner);
    return merge(
      owners.map((arm) => {
        if (arm.literal) return literalMember(arm.literal, name, at);
        const type = checker.getApparentType(arm.type);
        const member = checker.getPropertyOfType(type, name);
        if (arm.generic) {
          const counterpart = checker.getPropertyOfType(
            checker.getApparentType(arm.generic),
            name,
          );
          if (
            !member ||
            !counterpart ||
            !w.sameDeclarations(member, counterpart)
          )
            return undefined;
          const declaration = declarationsOf(counterpart)[0];
          const written =
            declaration &&
            (ts.isPropertySignature(declaration) ||
              ts.isPropertyDeclaration(declaration) ||
              ts.isGetAccessorDeclaration(declaration))
              ? declaration.type
              : undefined;
          if (
            !written &&
            !(
              declaration &&
              (ts.isMethodSignature(declaration) ||
                ts.isMethodDeclaration(declaration))
            )
          )
            return undefined;
          return [
            {
              type: checker.getNonNullableType(
                checked
                  ? checker.getTypeAtLocation(at)
                  : checker.getTypeOfSymbol(member),
              ),
              generic: written
                ? checker.getTypeFromTypeNode(written)
                : checker.getTypeOfSymbol(counterpart),
            },
          ];
        }
        // An index signature, `any`: the checker's type, if it is the only arm.
        if (!member) {
          if (checked) return leaf(at);
          // An object literal without the key: `undefined`.
          return arm.type.symbol?.flags & ts.SymbolFlags.ObjectLiteral &&
            !checker.getIndexInfosOfType(type).length
            ? NO_ARMS
            : undefined;
        }
        const declarations = declarationsOf(member);
        const result =
          declarations.length === 1
            ? w.declarationArms(declarations[0]!)
            : w.symbolArms(member);
        // A member of an instantiated generic type (`ZodObject<…>.shape`):
        // its declaration's initialiser or body is in the generic's terms,
        // so it only says whether a union forms there; the value is the
        // instantiated member's.
        if (result !== WRITTEN && w.instantiatedMember(member)) {
          if (!result || w.reducible(result)) return undefined;
        } else if (result !== WRITTEN) return result;
        return [
          {
            type: checker.getNonNullableType(
              checked
                ? checker.getTypeAtLocation(at)
                : checker.getTypeOfSymbol(member),
            ),
          },
        ];
      }),
    );
  }

  /**
   * The value of `name` on the object literal `node`: its last own
   * property of that name, or what the spreads after it supply
   * (`{ ...defaultHooks, ...opts }`, `{ ...(pick ? { r: one } : { r: two }) }`).
   * A spread that may lack the member lets an earlier one supply it too.
   */
  /**
   * A literal's member, guarded as the walk's other steps are: a lookup of
   * the same member of the same literal already in progress is a cycle, and
   * each lookup is one nested step (C-41 review 3: zustand's `options = {
   * ...options, ...newOptions }` recursed through its spread without
   * either, and overflowed the stack).
   */
  function literalMember(
    node: ts.ObjectLiteralExpression,
    name: string,
    at: ts.Node,
  ): Arms {
    const names = membersActive.get(node) ?? new Set<string>();
    if (names.has(name)) {
      w.cuts++;
      return undefined;
    }
    if (!enter()) return undefined;
    names.add(name);
    membersActive.set(node, names);
    try {
      return literalMemberOf(node, name, at);
    } finally {
      w.depth--;
      names.delete(name);
    }
  }

  function literalMemberOf(
    node: ts.ObjectLiteralExpression,
    name: string,
    at: ts.Node,
  ): Arms {
    const collected: Arms[] = [];
    for (let index = node.properties.length - 1; index >= 0; index--) {
      const property = node.properties[index]!;
      if (ts.isSpreadAssignment(property)) {
        const spread = w.arms(property.expression);
        if (!spread) return undefined;
        let always = spread.length > 0;
        for (const arm of spread) {
          const member = arm.literal
            ? undefined
            : checker.getPropertyOfType(
                checker.getApparentType(arm.type),
                name,
              );
          if (arm.literal) {
            const inner = literalMember(arm.literal, name, at);
            if (!inner) return undefined;
            collected.push(inner);
            // Whether this literal always has the member: unknown, so earlier
            // properties count too unless it is its own property.
            always &&= arm.literal.properties.some(
              (item) =>
                !ts.isSpreadAssignment(item) &&
                item.name !== undefined &&
                staticName(item.name) === name,
            );
            continue;
          }
          // A spread of an open type (an index signature, `any`, a type
          // parameter) may carry the member whatever its type says.
          if (open(arm.type)) return undefined;
          if (!member) {
            always = false;
            continue;
          }
          if (member.flags & ts.SymbolFlags.Optional) always = false;
          collected.push(property_(arm, name, at));
        }
        if (always) return merge(collected);
        continue;
      }
      const key = property.name && staticName(property.name);
      if (key === undefined) return undefined;
      if (key !== name) continue;
      // A setter's value is what its getter returns (C-41 review 3).
      if (ts.isSetAccessorDeclaration(property)) {
        const getter = node.properties.find(
          (item): item is ts.GetAccessorDeclaration =>
            ts.isGetAccessorDeclaration(item) && staticName(item.name) === name,
        );
        if (!getter) return undefined;
        const value = w.declarationArms(getter);
        collected.push(
          value === WRITTEN ? [{ type: typeAt(getter.name) }] : value,
        );
        return merge(collected);
      }
      let own = checker.getSymbolAtLocation(property.name);
      if (ts.isShorthandPropertyAssignment(property))
        own = checker.getShorthandAssignmentValueSymbol(property) ?? own;
      if (
        ts.isPropertyAssignment(property) ||
        ts.isShorthandPropertyAssignment(property) ||
        // A getter without a written type: its returns.
        (ts.isGetAccessorDeclaration(property) && !property.type)
      ) {
        const value = w.declarationArms(property);
        collected.push(
          value === WRITTEN ? [{ type: typeAt(property.name) }] : value,
        );
      } else
        collected.push([
          {
            type: checker.getNonNullableType(
              own ? checker.getTypeOfSymbol(own) : typeAt(property),
            ),
          },
        ]);
      return merge(collected);
    }
    return merge(collected);
  }

  /**
   * Whether a spread of `type` may carry members its type does not name:
   * `any`, `unknown`, a type parameter, or a type with an index
   * signature, in any part of a union or intersection.
   */
  function open(type: ts.Type): boolean {
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return true;
    if (type.flags & ts.TypeFlags.Instantiable) return true;
    if (type.isUnionOrIntersection()) return type.types.some(open);
    const apparent = checker.getApparentType(type);
    return checker.getIndexInfosOfType(apparent).length > 0;
  }

  /**
   * A member of one (non-literal) arm, as `property` reads it: called where
   * a local `property` (the literal's property) hides that function.
   */
  function property_(arm: Arm, name: string, at: ts.Node): Arms {
    return property([arm], name, at);
  }

  return { property, open, agrees };
}
