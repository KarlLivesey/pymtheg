// SPDX-License-Identifier: MIT
// What a type is, as text that is the same in two programs only where the
// types are: every part is described by what the compiler holds of it, never
// by how it prints. A kind of type or part this does not know, or more work
// than the limit, is no description (`Undescribed`): the reader takes the
// type for another one.
import ts from "typescript";
import { growthGuard } from "./type-growth.js";

export class Undescribed extends Error {}

/** The compiler's own fields, where its public types leave them out. */
type Intrinsic = ts.Type & {
  intrinsicName?: string;
  debugIntrinsicName?: string;
  objectFlags?: number;
};
type Literal = ts.LiteralType & { freshType?: ts.Type };
type Union = ts.UnionOrIntersectionType & { origin?: ts.Type };
type Parameter = ts.TypeParameter & {
  isThisType?: boolean;
  target?: ts.Type;
  mapper?: Mapper;
};
/** A symbol's name without the running number that the compiler gives it, for
 * a private member (`__#1@#name`) or one by a symbol (`__@iterator@123`). */
export const unnumbered = (name: string) =>
  name.replace(/^__#\d+@|(?<=^__@.*)@\d+$/, "");

type Index = ts.IndexType & { indexFlags?: number };
type Access = ts.IndexedAccessType & { accessFlags?: number };
type Conditional = ts.ConditionalType & {
  mapper?: Mapper;
  combinedMapper?: Mapper;
};
type ObjectType = ts.ObjectType & { mapper?: Mapper; target?: ts.Type };
type Mapped = ObjectType & { declaration?: ts.MappedTypeNode };
type Signature = ts.Signature & {
  flags: number;
  minArgumentCount: number;
  resolvedMinArgumentCount?: number;
};
type SymbolLinks = ts.Symbol & {
  links?: { checkFlags?: number };
};
/** How type parameters are replaced (the compiler's `TypeMapper`). */
interface Mapper {
  kind: number;
  source?: ts.Type;
  target?: ts.Type;
  sources?: readonly ts.Type[];
  /** Of the deferred kind: what works each out when it is asked for. */
  targets?: readonly ts.Type[] | readonly (() => ts.Type)[];
  mapper1?: Mapper;
  mapper2?: Mapper;
}

const { TypeFlags, ObjectFlags, SymbolFlags } = ts;
/**
 * What the compiler notes on a type of its own accord, not what it has worked
 * out of it since: that depends on what was asked before. The flags for widening
 * and freshness are among these.
 */
const OWN_FLAGS =
  ObjectFlags.Class |
  ObjectFlags.Interface |
  ObjectFlags.Reference |
  ObjectFlags.Tuple |
  ObjectFlags.Anonymous |
  ObjectFlags.Mapped |
  ObjectFlags.Instantiated |
  ObjectFlags.ObjectLiteral |
  ObjectFlags.EvolvingArray |
  ObjectFlags.ObjectLiteralPatternWithComputedProperties |
  ObjectFlags.ReverseMapped |
  ObjectFlags.JsxAttributes |
  ObjectFlags.JSLiteral |
  ObjectFlags.FreshLiteral |
  ObjectFlags.ArrayLiteral;
/** Of these the compiler keeps the numbers to itself (TypeScript 5.9). */
const CONTAINS_WIDENING = 1 << 16;
const CONTAINS_LITERAL = 1 << 17;
const NON_INFERRABLE = 1 << 18;
const WIDENING = CONTAINS_WIDENING | CONTAINS_LITERAL | NON_INFERRABLE;
/** Only on object types: a spread, the rest of an object, `f<T>`, one signature. */
const OBJECT_ONLY = (1 << 21) | (1 << 22) | (1 << 23) | (1 << 27);

/** What stands around the parts of one type, in signs. */
const MARKS = 16;
/** How many type arguments inferred late may stand within one another. */
const MOST_LATE = 3;

const INTRINSIC =
  TypeFlags.Any |
  TypeFlags.Unknown |
  TypeFlags.String |
  TypeFlags.Number |
  TypeFlags.BigInt |
  TypeFlags.Boolean |
  TypeFlags.ESSymbol |
  TypeFlags.Void |
  TypeFlags.Undefined |
  TypeFlags.Null |
  TypeFlags.Never |
  TypeFlags.NonPrimitive;

/**
 * Describes types of one program. `placeOf` says where a declaration is, the
 * same in both programs; `isOpen` whether one can differ between them, so that
 * a class or interface it declares is described with all it has and not only
 * named; `step` is called for each part, with the signs it comes to.
 */
export function typeIdentities(
  checker: ts.TypeChecker,
  placeOf: (declaration: ts.Node) => string,
  isOpen: (declaration: ts.Node) => boolean,
  step: (signs?: number) => void,
) {
  const within = growthGuard(() => new Undescribed("a type that grows"));
  /** How many late arguments the present one stands within. */
  let late = 0;
  // A type met again is named by when it was first met. Both programs are
  // walked alike, so the texts are the same only if the types' whole graphs are.
  const met = new Map<object, number>();
  const symbolAt = (symbol: ts.Symbol | undefined): string => {
    if (!symbol) return "-";
    const flags = symbol.flags & ~SymbolFlags.Transient;
    const places = symbol.declarations?.map(placeOf).join("+");
    const checked = (symbol as SymbolLinks).links?.checkFlags ?? 0;
    const name = unnumbered(String(symbol.escapedName));
    const text = `${flags}:${checked}:${name}@${places ?? "nowhere"}`;
    step(text.length);
    return text;
  };

  function describe(type: ts.Type): string {
    const before = met.get(type);
    if (before !== undefined) return `#${before}`;
    met.set(type, met.size);
    step(MARKS);
    const { flags, aliasSymbol, aliasTypeArguments } = type;
    const own = (type as Intrinsic).objectFlags ?? 0;
    const alias = aliasSymbol
      ? `=${symbolAt(aliasSymbol)}${all(aliasTypeArguments)}`
      : "";
    const kept =
      flags & TypeFlags.Object
        ? own & (OWN_FLAGS | WIDENING | OBJECT_ONLY)
        : own & WIDENING;
    return `{${flags}/${kept}${alias} ${parts(type)}}`;
  }
  const all = (types: readonly ts.Type[] | undefined): string =>
    types ? `<${types.map(describe).join()}>` : "";

  function parts(type: ts.Type): string {
    const { flags } = type;
    if (
      flags &
      (TypeFlags.StringLiteral |
        TypeFlags.NumberLiteral |
        TypeFlags.BigIntLiteral)
    ) {
      const { value, freshType, symbol } = type as Literal;
      if (typeof value === "string") step(value.length);
      return `${JSON.stringify(value)}${freshType === type ? " fresh" : ""} ${symbolAt(symbol)}`;
    }
    if (flags & TypeFlags.BooleanLiteral) {
      const { freshType } = type as Literal;
      return `${nameOf(type)}${freshType === type ? " fresh" : ""}`;
    }
    if (flags & (TypeFlags.Enum | TypeFlags.EnumLiteral) && !type.isUnion())
      return `enum ${symbolAt(type.symbol)}${(type as Literal).freshType === type ? " fresh" : ""}`;
    if (flags & TypeFlags.UniqueESSymbol) return symbolAt(type.symbol);
    if (type.isUnionOrIntersection()) {
      const { origin } = type as Union;
      return `${symbolAt(type.symbol)}${all(type.types)}${origin ? ` from ${describe(origin)}` : ""}`;
    }
    if (flags & INTRINSIC) return nameOf(type);
    if (flags & TypeFlags.TypeParameter) return parameter(type);
    if (flags & TypeFlags.Object) return object(type as ObjectType);
    if (flags & TypeFlags.Index) {
      const { type: of, indexFlags } = type as Index;
      return `keyof ${indexFlags} ${describe(of)}`;
    }
    if (flags & TypeFlags.IndexedAccess) {
      const { objectType, indexType, accessFlags } = type as Access;
      return `at ${accessFlags} ${describe(objectType)}${describe(indexType)}`;
    }
    if (flags & TypeFlags.Conditional) {
      const { root, checkType, extendsType, mapper, combinedMapper } =
        type as Conditional;
      return within(
        type,
        () =>
          `if ${placeOf(root.node)} ${describe(checkType)}${describe(extendsType)}${replaced(mapper)}${replaced(combinedMapper)}`,
      );
    }
    if (flags & TypeFlags.Substitution) {
      const { baseType, constraint } = type as ts.SubstitutionType;
      return `for ${describe(baseType)}${describe(constraint)}`;
    }
    if (flags & TypeFlags.TemplateLiteral) {
      const { texts, types } = type as ts.TemplateLiteralType;
      return `text ${JSON.stringify(texts)}${all(types)}`;
    }
    if (flags & TypeFlags.StringMapping)
      return `${symbolAt(type.symbol)} ${describe((type as ts.StringMappingType).type)}`;
    throw new Undescribed(`a type of flags ${flags}`);
  }
  /** Which of the compiler's own types: `any` and its error type differ. */
  function nameOf(type: ts.Type): string {
    const { intrinsicName, debugIntrinsicName } = type as Intrinsic;
    if (intrinsicName === undefined) throw new Undescribed("an own type");
    if (!debugIntrinsicName?.startsWith("alias "))
      return `${intrinsicName}/${debugIntrinsicName ?? ""}`;
    // A name that nothing declares (a package that is not installed) has a
    // type of its own, known by a running number: told by the name instead.
    const path: string[] = [];
    let at = type.aliasSymbol as
      | (ts.Symbol & { parent?: ts.Symbol })
      | undefined;
    for (; at; at = at.parent) path.push(String(at.escapedName));
    return `${intrinsicName}/alias ${path.join()}`;
  }
  function parameter(type: Parameter): string {
    const constraint = checker.getBaseConstraintOfType(type);
    const standard = type.getDefault();
    return [
      type.isThisType ? "this" : "",
      symbolAt(type.symbol),
      type.target ? describe(type.target) : "",
      replaced(type.mapper),
      constraint && constraint !== type ? describe(constraint) : "",
      // `K extends keyof T` is not the `K extends string` it comes down to.
      (type.symbol?.declarations ?? []).map(writtenConstraint).join(),
      standard ? describe(standard) : "",
    ].join(" ");
  }
  const writtenConstraint = (declaration: ts.Node): string =>
    ts.isTypeParameterDeclaration(declaration)
      ? at(ts.getEffectiveConstraintOfTypeParameter(declaration))
      : "";
  const at = (node: ts.TypeNode | undefined): string =>
    node ? describe(checker.getTypeAtLocation(node)) : "-";
  function replaced(mapper: Mapper | undefined): string {
    if (!mapper) return "";
    step();
    const { kind, source, target, sources, targets, mapper1, mapper2 } = mapper;
    if (kind === 0 && source && target)
      return `(${describe(source)}>${describe(target)})`;
    if (kind === 1 && sources)
      return `(${all(sources)}>${all(targets as readonly ts.Type[])})`;
    // Type arguments inferred late: the compiler asks for them as here, and
    // both programs are asked in the same order.
    if (kind === 2 && sources && targets) {
      if (late === MOST_LATE) throw new Undescribed("late within late");
      late++;
      const inferred = (targets as readonly (() => ts.Type)[]).map((infer) =>
        infer(),
      );
      const text = `(late ${all(sources)}>${all(inferred)})`;
      late--;
      return text;
    }
    if ((kind === 4 || kind === 5) && mapper1 && mapper2)
      return `(${kind}${replaced(mapper1)}${replaced(mapper2)})`;
    throw new Undescribed("a replacement worked out later");
  }

  function object(type: ObjectType): string {
    const place = symbolAt(type.symbol);
    const { objectFlags } = type;
    if (objectFlags & ObjectFlags.Reference) {
      const { target } = type as ts.TypeReference;
      const given = all(checker.getTypeArguments(type as ts.TypeReference));
      // A generic class or interface refers to itself.
      return target === type
        ? `${place}${given}${named(type)}`
        : `${place}${describe(target)}${given}`;
    }
    if (objectFlags & (ObjectFlags.Class | ObjectFlags.Interface))
      return `${place}${named(type)}`;
    // Every other type is what it holds, wherever it was written: a literal, a
    // mapped or spread type, or one that a function of another file gives.
    return within(
      type,
      () =>
        `${place}${objectFlags & ObjectFlags.Mapped ? mapped(type) : ""}${holds(type)}`,
    );
  }
  /** What a mapped type says of its members: while its keys wait for a type
   * argument it has none to describe. */
  function mapped(type: Mapped): string {
    const { declaration, mapper } = type;
    if (!declaration) throw new Undescribed("a mapped type from nowhere");
    const { readonlyToken, questionToken, typeParameter } = declaration;
    return ` mapped ${readonlyToken?.kind}.${questionToken?.kind}${at(typeParameter.constraint)}${at(declaration.nameType)}${at(declaration.type)}${replaced(mapper)}`;
  }
  /** A class, an interface or a tuple is its declaration; one in the edited
   * file with all it holds too. */
  function named(type: ObjectType): string {
    if (type.objectFlags & ObjectFlags.Tuple) {
      const { elementFlags, minLength, fixedLength, readonly } =
        type as unknown as ts.TupleType;
      return ` tuple ${[elementFlags.join("."), minLength, fixedLength, readonly].join()}`;
    }
    const { declarations } = type.symbol ?? {};
    if (!declarations?.length) throw new Undescribed("a type from nowhere");
    if (!declarations.some(isOpen)) return "";
    const bases = checker.getBaseTypes(type as ts.InterfaceType);
    return ` extends${all(bases)}${holds(type)}`;
  }
  function holds(type: ts.ObjectType): string {
    const properties = checker.getPropertiesOfType(type).map((property) => {
      step();
      const read = describe(checker.getTypeOfSymbol(property));
      return `${symbolAt(property)}:${read}${property.flags & SymbolFlags.SetAccessor ? setBy(property, type) : ""}`;
    });
    const signatures = [ts.SignatureKind.Call, ts.SignatureKind.Construct].map(
      (kind) => checker.getSignaturesOfType(type, kind).map(signature).join(),
    );
    const indexes = checker
      .getIndexInfosOfType(type)
      .map(
        ({ keyType, type: value, isReadonly, declaration }) =>
          `${describe(keyType)}:${describe(value)}${isReadonly ? " readonly" : ""}@${declaration ? placeOf(declaration) : ""}`,
      );
    return `[${properties.join()}|${signatures.join("|")}|${indexes.join()}]`;
  }

  /** What a setter takes, which can be another type than the getter gives. */
  function setBy(property: ts.Symbol, { objectFlags }: ts.ObjectType): string {
    if (objectFlags & ObjectFlags.Instantiated)
      throw new Undescribed("an accessor of an instantiated type");
    const setter = property.declarations?.find(ts.isSetAccessorDeclaration);
    const taken = setter?.parameters.at(-1);
    return ` set ${taken ? describe(checker.getTypeAtLocation(taken)) : "-"}`;
  }

  function signature(one: ts.Signature): string {
    step();
    const { flags, minArgumentCount, declaration } = one as Signature;
    const predicate = checker.getTypePredicateOfSignature(one);
    return [
      `(${flags}/${minArgumentCount}@${declaration ? placeOf(declaration) : ""}`,
      all(one.typeParameters),
      one.thisParameter ? parameterOf(one.thisParameter) : "",
      one.parameters.map(parameterOf).join(),
      `):${describe(checker.getReturnTypeOfSignature(one))}`,
      predicate
        ? ` is ${predicate.kind} ${predicate.parameterIndex} ${predicate.parameterName}${predicate.type ? describe(predicate.type) : ""}`
        : "",
    ].join(" ");
  }
  const parameterOf = (parameter: ts.Symbol) =>
    `${symbolAt(parameter)}:${describe(checker.getTypeOfSymbol(parameter))}`;

  return { describe, signature };
}
