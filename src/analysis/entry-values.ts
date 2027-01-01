// SPDX-License-Identifier: MIT
/** Values that meet all that a declaration asks at its entry, looked for where
 * its conditions are not understood as intervals (feasibility.ts).
 *
 * One that fits is proof that it can be met: it is put into all the conditions
 * by the evaluation that a run uses. None that fits says nothing. The values
 * come from the conditions and the types, never from chance: each number that is
 * named there and its two neighbours, 0 and 1, nothing and something long. How
 * much is done is fixed, whatever the conditions are. */
import {
  exprChildren,
  nodeKey,
  type Callable,
  type Expr,
} from "../language/ast.js";
import {
  exceedsBound,
  expressionValue,
  fieldValue,
  type Environment,
  type Value,
} from "../behaviour/values.js";
import { mapOf } from "../behaviour/map-values.js";
import { setOf } from "../behaviour/set-values.js";
import { memberType, type ProjectIR, type Type } from "../semantic/core.js";
import {
  fieldPathType,
  inIntegerRange,
  variants,
} from "../semantic/core-types.js";
import { signedIntegerLiteral } from "../shared/integer-literal.js";

/** Expressions evaluated for one declaration, at most. */
const mostWork = 40_000,
  mostValues = 32,
  longest = 64n;

/** What an expression is made of, with what a quantifier goes through. */
const partsOf = (e: Expr): Expr[] =>
  e.kind === "quantifier" ? [e.binder.size, e.body] : exprChildren(e);

/** The numbers and texts named in conditions, and in the rules they call. */
function namedIn(ir: ProjectIR, { meta }: Callable) {
  const numbers = new Set<bigint>([0n, 1n, 2n]),
    texts = new Set<string>([""]),
    seen = new Set<string>();
  const beside = (n: bigint) => {
    for (const one of [n, n - 1n, n + 1n]) numbers.add(one);
  };
  const look = (e: Expr): void => {
    const n = signedIntegerLiteral(e);
    if (n !== null) beside(n);
    const text = e.kind === "literal" ? e.value : undefined;
    if (n === null && typeof text === "string")
      for (const near of [text, `${text}a`, `a${text}`]) texts.add(near);
    const target =
      e.kind === "call" ? ir.info.get(nodeKey(e.span))?.target : undefined;
    if (target && !seen.has(target)) {
      seen.add(target);
      const rule = ir.symbols.get(target);
      if (rule?.kind === "rule") {
        if (rule.expr) look(rule.expr);
        rule.meta.requires.forEach(look);
      }
    }
    partsOf(e).forEach(look);
  };
  meta.requires.forEach(look);
  Object.values(meta.bounds).forEach(beside);
  return { numbers, texts };
}

/** How much evaluating `e` takes at most, and how large what it gives can be,
 * where nothing that goes in is larger than `input`: a quantifier goes through
 * as many, and a shift makes as long a number. */
function effort(
  ir: ProjectIR,
  conditions: readonly Expr[],
  input: number,
): number {
  let steps = 0;
  const known = new Map<string, { work: number; most: number }>();
  const of = (
    e: Expr,
    scope: ReadonlyMap<string, number>,
  ): { work: number; most: number } => {
    if (++steps > 5_000) return { work: Infinity, most: Infinity };
    if (e.kind === "literal")
      return {
        work: 1,
        most:
          typeof e.value === "bigint"
            ? Math.abs(Number(e.value))
            : typeof e.value === "string"
              ? e.value.length
              : 1,
      };
    if (e.kind === "name")
      return { work: 1, most: scope.get(e.name.split(".")[0]!) ?? input };
    if (e.kind === "quantifier") {
      const size = of(e.binder.size, scope),
        body = of(e.body, new Map(scope).set(e.binder.name, size.most));
      return { work: size.work + (size.most + 1) * body.work, most: 1 };
    }
    if (e.kind === "match") {
      const subject = of(e.expr, scope),
        arms = e.arms.map((arm) =>
          of(
            arm.value,
            arm.binding ? new Map(scope).set(arm.binding, subject.most) : scope,
          ),
        );
      return {
        work: subject.work + arms.reduce((sum, { work }) => sum + work, 1),
        most: Math.max(1, ...arms.map(({ most }) => most)),
      };
    }
    const parts = exprChildren(e).map((child) => of(child, scope)),
      most = Math.max(1, ...parts.map((part) => part.most));
    let work = parts.reduce((sum, part) => sum + part.work, 1);
    if (e.kind === "binary") {
      const [a = most, b = most] = parts.map((part) => part.most),
        type = ir.info.get(nodeKey(e.span))?.type,
        isNumber =
          type?.kind === "primitive" &&
          ["Int", "Nat", "Duration"].includes(type.name);
      return {
        // Joining two goes through both.
        work: e.op === "+" && !isNumber ? work + a + b : work,
        most:
          e.op === "*"
            ? a * b
            : e.op === "<<"
              ? a * 2 ** b
              : ["+", "-"].includes(e.op)
                ? a + b
                : most,
      };
    }
    if (e.kind !== "call")
      return {
        work,
        most: e.kind === "list" ? Math.max(most, parts.length) : most,
      };
    const rule = ir.symbols.get(ir.info.get(nodeKey(e.span))?.target ?? "");
    // One that is built in goes through what it is called on.
    if (rule?.kind !== "rule")
      return { work: work + input, most: Math.max(most, input) + 1 };
    const inner = new Map(
        rule.params.map((p, i) => [p.name, parts[i]?.most ?? input]),
      ),
      key = `${rule.id} ${[...inner.values()].join()}`;
    let called = known.get(key);
    if (!called) {
      const all = [
        ...(rule.expr ? [rule.expr] : []),
        ...rule.meta.requires,
        ...rule.meta.ensures,
      ].map((one) => of(one, inner));
      called = {
        work: all.reduce((sum, one) => sum + one.work, 1),
        most: all[0]?.most ?? Infinity,
      };
      known.set(key, called);
    }
    work += called.work;
    return { work, most: called.most };
  };
  let work = 1;
  for (const e of conditions) {
    const one = of(e, new Map());
    // No number so long that working with it takes time.
    work += one.work + (one.most < 1e300 ? 0 : Infinity);
  }
  return work;
}

/** One input or a field of one, with the values to try in its place. */
interface Place {
  path: readonly string[];
  values: readonly Value[];
}
/** The places of a value of this type; undefined where none can be made. */
function placesOf(
  ir: ProjectIR,
  root: string,
  type: Type | undefined,
  numbers: readonly bigint[],
  texts: readonly string[],
): Place[] | undefined {
  const sizes = [
    ...new Set([...numbers.filter((n) => n > 1n && n <= longest), longest]),
  ].map(Number);
  /** Whole values of a type, the simplest first. */
  const valuesOf = (type: Type | undefined, depth: number): Value[] => {
    if (!type || depth > 3) return [];
    switch (type.kind) {
      case "primitive":
        switch (type.name) {
          case "Unit":
            return [null];
          case "Bool":
            return [false, true];
          case "String":
            return [
              ...new Set([
                ...texts,
                "a",
                ...sizes.map((n) => "a".repeat(n)),
                ...texts.map((text) => text.padEnd(Math.max(1, ...sizes), "a")),
              ]),
            ].slice(0, mostValues);
          default: {
            const { range } = type;
            return [
              ...new Set([
                ...numbers,
                ...(range ? [range.min, range.max] : []),
              ]),
            ]
              .filter(
                (n) =>
                  (type.name !== "Nat" || n >= 0n) && inIntegerRange(n, range),
              )
              .slice(0, mostValues);
          }
        }
      case "list": {
        const items = valuesOf(type.element, depth + 1);
        return items.length
          ? [
              [],
              ...items.slice(0, 12).map((one) => [one]),
              ...sizes.map((n) => Array.from({ length: n }, () => items[0]!)),
              items.slice(0, 2),
            ].slice(0, mostValues)
          : [[]];
      }
      case "set": {
        const items = valuesOf(type.element, depth + 1);
        return [
          setOf([]),
          ...items.slice(0, 12).map((one) => setOf([one])),
          ...[...new Set([2, ...sizes])]
            .filter((n) => n <= items.length)
            .map((n) => setOf(items.slice(0, n))),
        ];
      }
      case "map": {
        const keys = valuesOf(type.key, depth + 1),
          held = valuesOf(type.value, depth + 1);
        return [
          mapOf([]),
          ...held
            .slice(0, 8)
            .flatMap((value) =>
              keys.slice(0, 6).map((key) => mapOf([[key, value]])),
            ),
          ...[...new Set([2, ...sizes])]
            .filter((n) => n <= keys.length && held.length > 0)
            .map((n) => mapOf(keys.slice(0, n).map((key) => [key, held[0]!]))),
        ];
      }
      case "result":
      case "nominal": {
        const fields = fieldsOf(type);
        if (fields) {
          const made = fields.map(
            ([name, field]) => [name, valuesOf(field, depth + 1)[0]] as const,
          );
          return made.every(([, value]) => value !== undefined)
            ? [recordOf(type, made as [string, Value][])]
            : [];
        }
        return [...variants(ir, type)]
          .flatMap(([tag, payload]) =>
            payload
              ? valuesOf(payload, depth + 1)
                  .slice(0, 12)
                  .map((value) => ({ tag, value }))
              : [{ tag, value: null }],
          )
          .slice(0, mostValues);
      }
      default:
        return [];
    }
  };
  const fieldsOf = (type: Type) => {
    const d = type.kind === "nominal" ? ir.symbols.get(type.id) : undefined;
    return d?.kind === "type" && d.fields
      ? d.fields.map((f) => [f.name, memberType(ir, type, f.type)] as const)
      : undefined;
  };
  const recordOf = (type: Type, fields: [string, Value][]): Value => ({
    record: type.kind === "nominal" ? ir.symbols.get(type.id)!.name : "",
    fields: Object.fromEntries(fields),
  });
  const places: Place[] = [];
  const add = (path: string[], type: Type | undefined): boolean => {
    const fields = type && path.length <= 3 ? fieldsOf(type) : undefined;
    if (fields) {
      places.push({ path, values: [recordOf(type!, [])] });
      return fields.every(([name, field]) => add([...path, name], field));
    }
    const values = valuesOf(type, 0);
    places.push({ path, values });
    return values.length > 0;
  };
  return add([root], type) ? places : undefined;
}

/** Each input that the conditions or a bound speak of, with a value, such that
 * all of them hold; undefined where none was found. */
export function entryValues(
  ir: ProjectIR,
  d: Callable,
): Record<string, Value> | undefined {
  const { requires, bounds } = d.meta;
  const spokenOf = new Set(
    Object.keys(bounds).map((path) => path.split(".")[0]!),
  );
  const look = (e: Expr): void => {
    if (e.kind === "name" || e.kind === "call")
      spokenOf.add(e.name.split(".")[0]!);
    partsOf(e).forEach(look);
  };
  requires.forEach(look);
  const named = namedIn(ir, d);
  const conjuncts = requires.flatMap(function parts(this: void, e): Expr[] {
    return e.kind === "binary" && e.op === "&&"
      ? [...parts(e.left), ...parts(e.right)]
      : [e];
  });
  let numbers = [...named.numbers];
  const workWith = (most: number) => 2 * effort(ir, requires, most);
  const largest = () =>
    Math.max(
      Number(longest),
      ...numbers.map((n) => Math.abs(Number(n))),
      ...[...named.texts].map((text) => text.length),
    );
  let work = workWith(largest());
  // With small numbers a quantifier over one of them comes to its end.
  if (work > mostWork) {
    numbers = numbers.filter((n) => n <= longest && n >= -longest);
    work = workWith(largest());
  }
  if (work > mostWork) return undefined;
  // Each place costs as much again to fill.
  const params = d.params.filter(({ name }) => spokenOf.has(name)),
    places: Place[] = [];
  for (const { name, type } of params) {
    const own = placesOf(ir, name, ir.types.get(nodeKey(type.span)), numbers, [
      ...named.texts,
    ]);
    if (!own) return undefined;
    places.push(...own);
  }
  const made = (choice: readonly number[]): Environment => {
    const env = Object.create(null) as Environment;
    places.forEach(({ path, values }, i) => {
      const value = values[choice[i]!]!,
        [root, ...fields] = path;
      const own =
        value && typeof value === "object" && "fields" in value
          ? { ...value, fields: { ...value.fields } }
          : value;
      if (!fields.length) env[root!] = own;
      else {
        const within = fieldValue(env[root!], fields.slice(0, -1));
        (within as { fields: Record<string, Value> }).fields[fields.at(-1)!] =
          own;
      }
    });
    return env;
  };
  const limits = Object.entries(bounds).flatMap(([path, limit]) => {
    const [root, ...fields] = path.split("."),
      param = params.find(({ name }) => name === root);
    return param
      ? [
          {
            root: root!,
            fields,
            limit,
            type: fieldPathType(
              ir,
              ir.types.get(nodeKey(param.type.span)),
              fields,
            ),
          },
        ]
      : [];
  });
  const holds = (e: Expr, env: Environment) => {
    try {
      return expressionValue(ir, e, env) === true;
    } catch {
      // A run would fail there, or cannot tell.
      return false;
    }
  };
  const isWithin = (env: Environment) =>
    limits.every(
      ({ root, fields, limit, type }) =>
        !exceedsBound(fieldValue(env[root], fields), limit, type),
    );
  let left = Math.min(1_000, Math.floor(mostWork / (work + places.length))),
    best = places.map(() => 0),
    most = -1,
    found: Environment | undefined;
  /** Whether all is met so; what meets most is gone on from. */
  const attempt = (choice: number[]): boolean => {
    if (left-- <= 0) return false;
    const env = made(choice),
      met =
        conjuncts.filter((e) => holds(e, env)).length +
        limits.length * Number(isWithin(env));
    if (met > most) [best, most] = [choice, met];
    if (isWithin(env) && requires.every((e) => holds(e, env))) found = env;
    return !!found;
  };
  const count = (i: number) => places[i]!.values.length,
    widest = Math.max(1, ...places.map((_, i) => count(i)));
  const search = () => {
    for (let n = 0; n < Math.min(widest, 6); n++)
      if (attempt(places.map((_, i) => n % count(i)))) return;
    // One after the other, from what meets most so far.
    for (let before = -2; most > before; ) {
      before = most;
      for (let i = 0; i < places.length; i++)
        for (let n = 0; n < count(i) && left > 0; n++)
          if (attempt(best.with(i, n))) return;
    }
    // Two of them together.
    for (let i = 0; i < places.length; i++)
      for (let j = i + 1; j < places.length; j++)
        for (let n = 0; n < count(i) * count(j) && left > 0; n++)
          if (
            attempt(
              best.with(i, n % count(i)).with(j, Math.floor(n / count(i))),
            )
          )
            return;
  };
  search();
  return found && { ...found };
}
