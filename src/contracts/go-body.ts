// SPDX-License-Identifier: MIT
/**
 * Go source for lowered flow and rule bodies and for machines, in the shapes
 * of the Go scaffold: a callable's own Result is `(value, error)`, a union is
 * a sealed interface of variant structs, Int/Nat are *big.Int (a bounded Nat
 * parameter is native and converted at the boundary), Unit is struct{}.
 * Machines use plain int state.
 */
import {
  durationRangeProblem,
  fitsInt64,
  machineFields,
  machineIdentifier,
  machineInt64Problem,
} from "./body.js";
import type {
  ContractBody,
  ContractExpr,
  ContractMachine,
  ContractStatement,
  ChannelReceive,
} from "./body.js";
import type { ContractType } from "./document.js";

/** How a value is represented: big integers, a native integer, or other. */
export type GoRep = "big" | "int" | "int64" | "uint64" | "value";
export interface GoCallee {
  name: string;
  context: boolean;
  params: { mode: string; rep: GoRep }[];
  result: ContractType;
}
export interface GoScope {
  callee: (symbolId: string) => GoCallee | undefined;
  type: (t: ContractType) => string;
  variant: (unionId: string, name: string) => string | undefined;
  variants: (unionId: string) => { name: string; type: string }[];
  field: (recordId: string, name: string) => string | undefined;
  /** How a value of `type` becomes interface `iface`: a record's methods
   * take a pointer, a union's variants the value itself. */
  implementation: (
    type: string,
    iface: string,
  ) => "pointer" | "value" | undefined;
  reserved: ReadonlySet<string>;
  imports: Set<string>;
  helpers: Set<GoHelper>;
}
export const goHelpers = {
  // Maps are shared references in Go; a design's insert and remove make new
  // maps, so these copy first.
  pymthegMapInsert: [
    "func pymthegMapInsert[K comparable, V any](m map[K]V, k K, v V) map[K]V {",
    "    out := make(map[K]V, len(m)+1)",
    "    for key, value := range m {",
    "        out[key] = value",
    "    }",
    "    out[k] = v",
    "    return out",
    "}",
  ],
  pymthegSetHas: [
    "func pymthegSetHas[K comparable](s map[K]struct{}, k K) bool {",
    "    _, found := s[k]",
    "    return found",
    "}",
  ],
  // List membership: integers compare by value, records and lists as
  // structural equality does.
  pymthegHasInteger: [
    "func pymthegHasInteger(xs []*big.Int, x *big.Int) bool {",
    "    for _, y := range xs {",
    "        if y.Cmp(x) == 0 {",
    "            return true",
    "        }",
    "    }",
    "    return false",
    "}",
  ],
  // reflect.DeepEqual alone tells a list of nothing that is nil from one that
  // is not, and a zero that was calculated from one that was written. A type
  // parameter can hold a value of any package: what has fields of its own that
  // nobody else sees is left to it.
  pymthegEqual: [
    "func pymthegEqual(a, b any) bool {",
    "    return reflect.DeepEqual(a, b) || pymthegEqualValues(reflect.ValueOf(a), reflect.ValueOf(b))",
    "}",
  ],
  pymthegEqualValues: [
    "func pymthegEqualValues(a, b reflect.Value) bool {",
    "    if !a.IsValid() || !b.IsValid() {",
    "        return a.IsValid() == b.IsValid()",
    "    }",
    "    if a.Type() != b.Type() {",
    "        return false",
    "    }",
    "    if x, ok := a.Interface().(*big.Int); ok && a.Kind() == reflect.Pointer {",
    "        y := b.Interface().(*big.Int)",
    "        if x == nil || y == nil {",
    "            return x == y",
    "        }",
    "        return x.Cmp(y) == 0",
    "    }",
    "    switch a.Kind() {",
    "    case reflect.Slice, reflect.Array:",
    "        for i := 0; i < a.Len() && i < b.Len(); i++ {",
    "            if !pymthegEqualValues(a.Index(i), b.Index(i)) {",
    "                return false",
    "            }",
    "        }",
    "        return a.Len() == b.Len()",
    "    case reflect.Map:",
    "        for _, k := range a.MapKeys() {",
    "            if y := b.MapIndex(k); !y.IsValid() || !pymthegEqualValues(a.MapIndex(k), y) {",
    "                return false",
    "            }",
    "        }",
    "        return a.Len() == b.Len()",
    "    case reflect.Struct:",
    "        same := true",
    "        for i := 0; i < a.NumField(); i++ {",
    "            if !a.Type().Field(i).IsExported() {",
    "                return reflect.DeepEqual(a.Interface(), b.Interface())",
    "            }",
    "            same = same && pymthegEqualValues(a.Field(i), b.Field(i))",
    "        }",
    "        return same",
    "    case reflect.Interface, reflect.Pointer:",
    "        if a.IsNil() || b.IsNil() {",
    "            return a.IsNil() == b.IsNil()",
    "        }",
    "        return pymthegEqualValues(a.Elem(), b.Elem())",
    "    }",
    "    return reflect.DeepEqual(a.Interface(), b.Interface())",
    "}",
  ],
  pymthegHasEqual: [
    "func pymthegHasEqual[T any](xs []T, x T) bool {",
    "    for _, y := range xs {",
    "        if pymthegEqual(y, x) {",
    "            return true",
    "        }",
    "    }",
    "    return false",
    "}",
  ],
  pymthegMapRemove: [
    "func pymthegMapRemove[K comparable, V any](m map[K]V, k K) map[K]V {",
    "    out := make(map[K]V, len(m))",
    "    for key, value := range m {",
    "        if key != k {",
    "            out[key] = value",
    "        }",
    "    }",
    "    return out",
    "}",
  ],
  // A Nat used as a list position or shift count; one beyond int fails.
  pymthegInt: [
    "func pymthegInt(n *big.Int) int {",
    "    if !n.IsInt64() || n.Int64() < 0 || n.Int64() != int64(int(n.Int64())) {",
    '        panic("integer " + n.String() + " is out of range")',
    "    }",
    "    return int(n.Int64())",
    "}",
  ],
  // Bounded by the length, not the capacity, as the design's slice is.
  pymthegListSlice: [
    "func pymthegListSlice[T any](list []T, from *big.Int, to *big.Int) []T {",
    "    a, b := 0, len(list)",
    "    if from != nil {",
    "        a = pymthegInt(from)",
    "    }",
    "    if to != nil {",
    "        b = pymthegInt(to)",
    "    }",
    "    if a > b || b > len(list) {",
    '        panic("slice bounds are outside the list")',
    "    }",
    "    return list[a:b:b]",
    "}",
  ],
  pymthegRef: [
    "func pymthegRef[T any](value T) *T {",
    "    return &value",
    "}",
  ],
  // A ranged integer (`type U8 = Nat in 0..255;`) panics before any later
  // step when it leaves its range.
  pymthegInRange: [
    "func pymthegInRange(value *big.Int, min string, max string, what string) *big.Int {",
    "    if value.Cmp(pymthegBig(min)) < 0 || value.Cmp(pymthegBig(max)) > 0 {",
    '        panic(what + " is " + value.String() + ", outside " + min + ".." + max)',
    "    }",
    "    return value",
    "}",
  ],
  pymthegBig: [
    "func pymthegBig(digits string) *big.Int {",
    "    value, _ := new(big.Int).SetString(digits, 10)",
    "    return value",
    "}",
  ],
  pymthegAll: [
    "func pymthegAll(n int, test func(int) bool) bool {",
    "    for i := 0; i < n; i++ {",
    "        if !test(i) {",
    "            return false",
    "        }",
    "    }",
    "    return true",
    "}",
  ],
  pymthegAny: [
    "func pymthegAny(n int, test func(int) bool) bool {",
    "    for i := 0; i < n; i++ {",
    "        if test(i) {",
    "            return true",
    "        }",
    "    }",
    "    return false",
    "}",
  ],
  // A String's code points from `from` up to `to`, failing outside it.
  pymthegSlice: [
    "func pymthegSlice(s string, from *big.Int, to *big.Int) string {",
    "    return string(pymthegListSlice([]rune(s), from, to))",
    "}",
  ],
  pymthegFill: [
    "func pymthegFill[T any](n int, value T) []T {",
    "    values := make([]T, n)",
    "    for i := range values {",
    "        values[i] = value",
    "    }",
    "    return values",
    "}",
  ],
} as const;
export type GoHelper = keyof typeof goHelpers;
export class GoUnsupported extends Error {}

interface Local {
  go: string;
  rep: GoRep;
  /** A borrowed parameter, passed as a pointer. */
  pointer?: boolean;
  /** A callable's Result split into its value and error variables. */
  split?: { ok: string | null; err: string };
  type?: ContractType;
}
interface Frame {
  scope: GoScope;
  locals: Map<string, Local>;
  used: Set<string>;
  context: boolean;
  result: ContractType;
  /** Machine functions: integers are native ints and state is `state`. */
  machine?: string;
  /** Machine state name to its unique exported Go field name. */
  stateFields?: ReadonlyMap<string, string>;
  tracksTag: boolean;
  temp: number;
  /** Inside a Unit-valued function literal: `return` yields `struct{}{}`. */
  unitValue?: boolean | undefined;
}
const isUnit = (t: ContractType | undefined) =>
  t?.kind === "primitive" && t.name === "Unit";
const isInteger = (t: ContractType | undefined) =>
  t?.kind === "primitive" && (t.name === "Int" || t.name === "Nat");
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
function unique(f: Frame, base: string): string {
  let out = base;
  for (let n = 2; f.used.has(out); n++) out = base + n;
  f.used.add(out);
  return out;
}
function declare(f: Frame, name: string, local: Omit<Local, "go">): string {
  const go = unique(f, name);
  f.locals.set(name, { ...local, go });
  return go;
}
function stateField(f: Frame, name: string): string {
  const field = f.stateFields?.get(name);
  if (!field) throw new GoUnsupported(`Unknown machine state ${name}`);
  return field;
}
function lookup(f: Frame, name: string): Local {
  const local = f.locals.get(name);
  if (!local) throw new GoUnsupported(`Unknown local ${name}`);
  return local;
}
function big(f: Frame, code: string, rep: GoRep): string {
  if (rep === "big" || rep === "value") return code;
  f.scope.imports.add("math/big");
  return rep === "uint64"
    ? `new(big.Int).SetUint64(${code})`
    : `big.NewInt(int64(${code}))`;
}
function native(code: string, rep: GoRep): string {
  return rep === "int"
    ? `int(${code}.Int64())`
    : rep === "int64"
      ? `${code}.Int64()`
      : rep === "uint64"
        ? `${code}.Uint64()`
        : code;
}
function integer(f: Frame, value: string): string {
  if (f.machine) return value;
  f.scope.imports.add("math/big");
  if (fitsInt64(value)) return `big.NewInt(${value})`;
  f.scope.helpers.add("pymthegBig");
  return `pymthegBig(${JSON.stringify(value)})`;
}

/** What `pymthegEqual` needs. */
function equal(f: Frame): void {
  for (const one of ["reflect", "math/big"]) f.scope.imports.add(one);
  f.scope.helpers.add("pymthegEqual").add("pymthegEqualValues");
}
function expression(f: Frame, e: ContractExpr): string {
  switch (e.kind) {
    case "inRange":
      f.scope.helpers.add("pymthegInRange");
      f.scope.helpers.add("pymthegBig");
      return `pymthegInRange(${expression(f, e.value)}, ${JSON.stringify(e.min)}, ${JSON.stringify(e.max)}, ${JSON.stringify(e.what)})`;
    case "literal":
      return e.value === null ? "struct{}{}" : JSON.stringify(e.value);
    case "integer":
      return integer(f, e.value);
    case "duration": {
      // time.Duration is signed 64-bit nanoseconds.
      const problem = durationRangeProblem(
        e.ms,
        (2n ** 63n - 1n) / 1_000_000n,
        "Go's time.Duration",
      );
      if (problem) throw new GoUnsupported(problem);
      f.scope.imports.add("time");
      return `${e.ms} * time.Millisecond`;
    }
    case "local": {
      const local = lookup(f, e.name);
      if (local.split)
        throw new GoUnsupported(
          `${e.name} is a (value, error) result; only match and return use it`,
        );
      if (f.machine) return local.go;
      return big(f, local.pointer ? `(*${local.go})` : local.go, local.rep);
    }
    case "state":
      if (!f.machine) throw new GoUnsupported("State outside a machine");
      return `${f.machine}.${stateField(f, e.name)}`;
    case "field": {
      const name = e.recordId && f.scope.field(e.recordId, e.name);
      if (!name) throw new GoUnsupported(`Field ${e.name} of a non-record`);
      return `${expression(f, e.base)}.${name}`;
    }
    case "map":
      return mapOperation(f, e);
    case "set":
      return setOperation(f, e);
    case "text": {
      const s = e.receiver ? expression(f, e.receiver) : "",
        [a, b] = e.args.map((x) => expression(f, x));
      if (e.op === "slice") {
        f.scope.imports.add("math/big");
        f.scope.helpers.add("pymthegInt");
        f.scope.helpers.add("pymthegListSlice");
        f.scope.helpers.add("pymthegSlice");
        return `pymthegSlice(${s}, ${a}, ${b})`;
      }
      f.scope.imports.add("strings");
      const fn = {
        startsWith: "HasPrefix",
        endsWith: "HasSuffix",
        contains: "Contains",
      }[e.op];
      return `strings.${fn}(${s}, ${a})`;
    }
    case "count":
      f.scope.imports.add("math/big");
      return `big.NewInt(int64(len(${expression(f, e.base)})))`;
    case "length":
      f.scope.imports.add("math/big");
      f.scope.imports.add("unicode/utf8");
      return `big.NewInt(int64(utf8.RuneCountInString(${expression(f, e.base)})))`;
    case "index":
      if (f.machine)
        return `${expression(f, e.base)}[${expression(f, e.index)}]`;
      f.scope.helpers.add("pymthegInt");
      return `${expression(f, e.base)}[pymthegInt(${expression(f, e.index)})]`;
    case "slice":
      f.scope.helpers.add("pymthegInt");
      f.scope.helpers.add("pymthegListSlice");
      return `pymthegListSlice(${expression(f, e.base)}, ${e.from ? expression(f, e.from) : "nil"}, ${e.to ? expression(f, e.to) : "nil"})`;
    case "call": {
      const callee = f.scope.callee(e.symbolId);
      if (!callee || callee.result.kind === "result")
        throw new GoUnsupported("A call inside an expression must be a rule");
      return `${callee.name}(${callArgs(f, callee, e.args)})`;
    }
    case "implementation": {
      const how = f.scope.implementation(e.typeId, e.interfaceId);
      if (!how) throw new GoUnsupported("Unknown implementation");
      if (how === "value") return expression(f, e.value);
      f.scope.helpers.add("pymthegRef");
      return `pymthegRef(${expression(f, e.value)})`;
    }
    case "variant":
      if (e.result)
        throw new GoUnsupported(
          "A Result value is only returned, not stored, in Go",
        );
      return variantValue(f, e);
    case "record": {
      if (e.base)
        throw new GoUnsupported(
          "A record update is not emitted in Go bodies yet",
        );
      const fields = e.fields.map((x) => {
        const name = f.scope.field(e.symbolId, x.name);
        if (!name) throw new GoUnsupported(`Unknown field ${x.name}`);
        return `${name}: ${expression(f, x.value)}`;
      });
      return `${f.scope.type({ kind: "named", symbolId: e.symbolId, ...(e.args ? { args: e.args } : {}) })}{${fields.join(", ")}}`;
    }
    case "list":
      if (!e.type) throw new GoUnsupported("Untyped list");
      return `${f.scope.type(e.type)}{${e.items.map((x) => expression(f, x)).join(", ")}}`;
    case "extreme":
      // Machine integers are Go ints, which the builtin min and max take.
      if (!f.machine) throw new GoUnsupported("min and max outside a machine");
      return `${e.op}(${expression(f, e.left)}, ${expression(f, e.right)})`;
    case "unary":
      if (e.op === "!") return `!${expression(f, e.expr)}`;
      if (f.machine) return `-${expression(f, e.expr)}`;
      return `new(big.Int).Neg(${expression(f, e.expr)})`;
    case "binary": {
      const left = expression(f, e.left),
        right = expression(f, e.right);
      if (e.structural) {
        equal(f);
        return `${e.op === "!=" ? "!" : ""}pymthegEqual(${left}, ${right})`;
      }
      if (e.listConcat) {
        f.scope.imports.add("slices");
        return `slices.Concat(${left}, ${right})`;
      }
      if (e.numeric && !f.machine) {
        // big.Int's Quo and Rem truncate toward zero, as `/` and `%` do.
        const method = {
          "+": "Add",
          "-": "Sub",
          "*": "Mul",
          "/": "Quo",
          "%": "Rem",
        }[e.op];
        if (method) return `new(big.Int).${method}(${left}, ${right})`;
        if (e.op === "<<" || e.op === ">>") {
          f.scope.helpers.add("pymthegInt");
          return `new(big.Int).${e.op === "<<" ? "Lsh" : "Rsh"}(${left}, uint(pymthegInt(${right})))`;
        }
        return `(${left}.Cmp(${right}) ${e.op} 0)`;
      }
      return `(${left} ${e.op} ${right})`;
    }
    case "member": {
      const list = expression(f, e.list),
        item = expression(f, e.item);
      if (e.numeric && !f.machine) {
        f.scope.imports.add("math/big");
        f.scope.helpers.add("pymthegHasInteger");
        return `pymthegHasInteger(${list}, ${item})`;
      }
      if (e.structural) {
        equal(f);
        f.scope.helpers.add("pymthegHasEqual");
        // An outcome has a type of its own in Go: the list says of what it is.
        const of =
          e.element && e.item.kind === "variant"
            ? `[${f.scope.type(e.element)}]`
            : "";
        return `pymthegHasEqual${of}(${list}, ${item})`;
      }
      f.scope.imports.add("slices");
      return `slices.Contains(${list}, ${item})`;
    }
    case "quantifier": {
      if (!f.machine) return quantifier(f, e);
      f.scope.helpers.add(e.op === "all" ? "pymthegAll" : "pymthegAny");
      const binder = declare(f, e.binder, { rep: "int" });
      return `${e.op === "all" ? "pymthegAll" : "pymthegAny"}(${expression(f, e.size)}, func(${binder} int) bool { return ${expression(f, e.body)} })`;
    }
    case "unknown":
      throw new GoUnsupported("An open decision inside an expression");
    case "if":
    case "match":
      return conditional(f, e);
  }
}
/**
 * `if` or `match` used as a value: an immediately called function literal
 * whose branches return the chosen value (Go has no conditional expression).
 */
function conditional(
  f: Frame,
  e: Extract<ContractExpr, { kind: "if" | "match" }>,
): string {
  if (f.machine)
    throw new GoUnsupported("A conditional expression inside a machine");
  if (e.type.kind === "result")
    throw new GoUnsupported(
      "A Result chosen by a conditional expression is emitted in Go only when it is returned, bound with let or assigned",
    );
  const outer = f.result,
    outerUnit = f.unitValue;
  f.result = e.type;
  f.unitValue = isUnit(e.type);
  try {
    const lines =
      e.kind === "if"
        ? [
            `if ${expression(f, e.test)} {`,
            `    ${returnStatement(f, e.yes)}`,
            "}",
            returnStatement(f, e.no),
          ]
        : match(
            f,
            {
              kind: "match",
              value: e.value,
              ...(e.result ? { result: e.result } : {}),
              arms: e.arms.map(({ value, ...arm }) => ({
                ...arm,
                body: [{ kind: "return", value }],
              })),
            },
            "",
          );
    return `func() ${f.scope.type(e.type)} {\n${lines.join("\n")}\n}()`;
  } finally {
    f.result = outer;
    f.unitValue = outerUnit;
  }
}
/** A built-in Map operation. Integer keys are their decimal strings, as the
 * scaffold's map type states, since a *big.Int key compares by pointer. */
function mapOperation(
  f: Frame,
  e: Extract<ContractExpr, { kind: "map" }>,
): string {
  const map = e.map;
  if (!map) throw new GoUnsupported("Untyped map");
  const integerKey = isInteger(map.key),
    m = e.receiver ? expression(f, e.receiver) : "",
    [k, v] = e.args.map((a) => expression(f, a)),
    key = k && integerKey ? `${k}.String()` : k;
  switch (e.op) {
    case "empty":
      return `${f.scope.type(map)}{}`;
    case "size":
      f.scope.imports.add("math/big");
      return `big.NewInt(int64(len(${m})))`;
    case "insert":
      f.scope.helpers.add("pymthegMapInsert");
      return `pymthegMapInsert(${m}, ${key}, ${v})`;
    case "remove":
      f.scope.helpers.add("pymthegMapRemove");
      return `pymthegMapRemove(${m}, ${key})`;
    case "get": {
      const option = e.option;
      const some = option && f.scope.variant(option.unionId, "Some"),
        none = option && f.scope.variant(option.unionId, "None");
      if (!option || !some || !none)
        throw new GoUnsupported("Map lookup needs the built-in Option");
      const args = instance(f, option.unionArgs),
        result = f.scope.type({
          kind: "named",
          symbolId: option.unionId,
          ...(option.unionArgs ? { args: option.unionArgs } : {}),
        });
      return `func() ${result} { if found, ok := ${m}[${key}]; ok { return ${some}${args}{Value: found} }; return ${none}${args}{} }()`;
    }
  }
}
/**
 * A Set operation. A Go set is a map to struct{}, keyed as Map keys are:
 * a Nat or Int by its decimal text, a Bool as itself. Insert and remove make
 * new sets, as the design's operations do.
 */
function setOperation(
  f: Frame,
  e: Extract<ContractExpr, { kind: "set" }>,
): string {
  if (!e.element) throw new GoUnsupported("Untyped set");
  const s = e.receiver ? expression(f, e.receiver) : "",
    [x] = e.args.map((a) => expression(f, a)),
    key = x && isInteger(e.element) ? `${x}.String()` : x;
  switch (e.op) {
    case "empty":
      return `${f.scope.type({ kind: "set", element: e.element })}{}`;
    case "size":
      f.scope.imports.add("math/big");
      return `big.NewInt(int64(len(${s})))`;
    case "has":
      f.scope.helpers.add("pymthegSetHas");
      return `pymthegSetHas(${s}, ${key})`;
    case "insert":
      f.scope.helpers.add("pymthegMapInsert");
      return `pymthegMapInsert(${s}, ${key}, struct{}{})`;
    case "remove":
      f.scope.helpers.add("pymthegMapRemove");
      return `pymthegMapRemove(${s}, ${key})`;
  }
}
/**
 * `all`/`any` in a flow or rule: over a list's elements, or over the indices
 * below a Nat. A function literal that stops at the first element deciding
 * it; `all` of nothing is true and `any` of nothing false, as checking has it.
 */
function quantifier(
  f: Frame,
  e: Extract<ContractExpr, { kind: "quantifier" }>,
): string {
  const all = e.op === "all",
    source = expression(f, e.size),
    decided = all ? "false" : "true",
    outer = f.locals.get(e.binder);
  let head: string[];
  if (e.over === "list") {
    const binder = declare(f, e.binder, {
      rep: isInteger(e.element) ? "big" : "value",
      ...(e.element ? { type: e.element } : {}),
    });
    head = [`for _, ${binder} := range ${source} {`];
  } else {
    f.scope.imports.add("math/big");
    const limit = unique(f, "limit"),
      binder = declare(f, e.binder, { rep: "big" });
    head = [
      `${limit} := ${source}`,
      `for ${binder} := big.NewInt(0); ${binder}.Cmp(${limit}) < 0; ${binder} = new(big.Int).Add(${binder}, big.NewInt(1)) {`,
    ];
  }
  const binder = f.locals.get(e.binder)!.go,
    test = expression(f, e.body);
  // The binder is visible only in the body.
  if (outer) f.locals.set(e.binder, outer);
  else f.locals.delete(e.binder);
  return `func() bool { ${head.join("; ")} _ = ${binder}; if ${all ? `!(${test})` : test} { return ${decided} } }; return ${all ? "true" : "false"} }()`;
}
/** `[A, B]` naming a generic union's variant type with its arguments. */
const instance = (f: Frame, args: ContractType[] | undefined) =>
  args?.length ? `[${args.map((a) => f.scope.type(a)).join(", ")}]` : "";
/** A received value `received` (with `ok` false once the channel is closed
 * and drained) as the Option local the design binds. */
function receivedOption(
  f: Frame,
  r: ChannelReceive,
  received: string,
  ok: string,
  indent: string,
): string[] {
  const option: ContractType = {
    kind: "named",
    symbolId: r.option.unionId,
    ...(r.option.unionArgs ? { args: r.option.unionArgs } : {}),
  };
  const value = `\u0000${received}`;
  f.locals.set(value, {
    go: received,
    rep: isInteger(r.element) ? "big" : "value",
    type: r.element,
  });
  const variant = (name: string, payload: boolean) =>
    variantValue(f, {
      kind: "variant",
      name,
      payload: payload ? { kind: "local", name: value } : null,
      unionId: r.option.unionId,
      ...(r.option.unionArgs ? { unionArgs: r.option.unionArgs } : {}),
    });
  const go = declare(f, r.name, { rep: "value", type: option });
  return [
    `${indent}var ${go} ${f.scope.type(option)}`,
    `${indent}if ${ok} {`,
    `${indent}    ${go} = ${variant("Some", true)}`,
    `${indent}} else {`,
    `${indent}    ${go} = ${variant("None", false)}`,
    `${indent}}`,
    `${indent}_ = ${go}`,
  ];
}
function variantValue(
  f: Frame,
  e: Extract<ContractExpr, { kind: "variant" }>,
): string {
  const name = e.unionId && f.scope.variant(e.unionId, e.name);
  if (!name) throw new GoUnsupported(`Unresolved variant ${e.name}`);
  return `${name}${instance(f, e.unionArgs)}{${e.payload ? `Value: ${expression(f, e.payload)}` : ""}}`;
}
function callArgs(f: Frame, callee: GoCallee, args: ContractExpr[]): string {
  const out = args.map((a, i) => {
    const p = callee.params[i];
    if (!p) throw new GoUnsupported("Argument count mismatch");
    if (p.mode === "borrow" || p.mode === "borrow mut") {
      if (a.kind !== "local")
        throw new GoUnsupported("A borrowed argument must be a local");
      const local = lookup(f, a.name);
      return local.pointer ? local.go : `&${local.go}`;
    }
    return native(expression(f, a), p.rep);
  });
  if (callee.context) {
    if (!f.context) f.scope.imports.add("context");
    out.unshift(f.context ? "ctx" : "context.TODO()");
  }
  return out.join(", ");
}
/** Code that sets lastTag from a call's outcome. */
function tagOf(f: Frame, value: string, t: ContractType, err?: string) {
  const unionId =
    t.kind === "result"
      ? t.error.kind === "named"
        ? t.error.symbolId
        : undefined
      : t.kind === "named"
        ? t.symbolId
        : undefined;
  const union = t.kind === "result" ? t.error : t;
  const args = instance(f, union.kind === "named" ? union.args : undefined);
  const subject = t.kind === "result" ? err! : value;
  const cases = unionId
    ? f.scope
        .variants(unionId)
        .map(
          (v) =>
            `case ${v.type}${args}, *${v.type}${args}: lastTag = ${JSON.stringify(v.name)}`,
        )
    : [];
  return [
    `lastTag = ""`,
    ...(cases.length
      ? [`switch ${subject}.(type) {`, ...cases.map((c) => "    " + c), "}"]
      : []),
    ...(t.kind === "result"
      ? [`if ${err} == nil {`, `    lastTag = "Ok"`, "}"]
      : []),
  ];
}
const terminates = (body: ContractStatement[]): boolean => {
  const last = body.at(-1);
  if (!last) return false;
  if (last.kind === "return" || last.kind === "unknown") return true;
  if (last.kind === "if")
    return last.no.length > 0 && terminates(last.yes) && terminates(last.no);
  if (last.kind === "match") return last.arms.every((a) => terminates(a.body));
  return false;
};
function statements(
  f: Frame,
  body: ContractStatement[],
  indent: string,
): string[] {
  const out: string[] = [];
  const nested = (b: ContractStatement[]) => statements(f, b, indent + "    ");
  const use = (...names: string[]) =>
    out.push(
      `${indent}${names.map(() => "_").join(", ")} = ${names.join(", ")}`,
    );
  for (const s of body)
    switch (s.kind) {
      case "let": {
        if (s.type.kind === "result") {
          // A Result local is split into its value and error variables.
          const r = s.type,
            ok = isUnit(r.ok) ? null : unique(f, s.name + "Value"),
            err = unique(f, s.name + "Err");
          const local: Local = {
            go: err,
            rep: "value",
            split: { ok, err },
            type: r,
          };
          out.push(
            ...(ok ? [`${indent}var ${ok} ${f.scope.type(r.ok)}`] : []),
            `${indent}var ${err} error`,
          );
          use(...(ok ? [ok, err] : [err]));
          f.locals.set(s.name, local);
          out.push(...resultAssignLines(f, local, s.value, s.name, indent));
          break;
        }
        const value = expression(f, s.value);
        const go = declare(f, s.name, {
          rep: isInteger(s.type) ? "big" : "value",
          type: s.type,
        });
        out.push(`${indent}var ${go} ${f.scope.type(s.type)} = ${value}`);
        use(go);
        break;
      }
      case "assign": {
        const local = lookup(f, s.name);
        if (local.split) {
          out.push(...resultAssignLines(f, local, s.value, s.name, indent));
          break;
        }
        const value = expression(f, s.value);
        out.push(`${indent}${local.go} = ${value}`);
        break;
      }
      case "call": {
        const callee = f.scope.callee(s.symbolId);
        if (!callee) throw new GoUnsupported("Unknown callee");
        const target = s.receiver
          ? `${expression(f, s.receiver)}.${callee.name}`
          : callee.name;
        const call = `${target}(${callArgs(f, callee, s.args)})`,
          r = callee.result,
          name = s.binding ?? "outcome";
        if (r.kind === "result") {
          const ok = isUnit(r.ok) ? null : unique(f, name + "Value"),
            err = unique(f, name + "Err");
          if (s.binding)
            f.locals.set(s.binding, {
              go: err,
              rep: "value",
              split: { ok, err },
              type: r,
            });
          out.push(`${indent}${ok ? ok + ", " : ""}${err} := ${call}`);
          use(...(ok ? [ok, err] : [err]));
          if (f.tracksTag)
            out.push(...tagOf(f, ok ?? "", r, err).map((l) => indent + l));
        } else if (isUnit(r)) {
          out.push(indent + call);
          if (f.tracksTag) out.push(`${indent}lastTag = ""`);
        } else {
          const go = s.binding
            ? declare(f, s.binding, {
                rep: isInteger(r) ? "big" : "value",
                type: r,
              })
            : unique(f, "outcome");
          out.push(`${indent}${go} := ${call}`);
          use(go);
          if (f.tracksTag) out.push(...tagOf(f, go, r).map((l) => indent + l));
        }
        break;
      }
      case "channel": {
        const go = declare(f, s.name, { rep: "value" });
        out.push(
          `${indent}${go} := make(chan ${f.scope.type(s.element)}, ${s.capacity.kind === "integer" ? s.capacity.value : native(expression(f, s.capacity), "int")})`,
          `${indent}_ = ${go}`,
        );
        break;
      }
      case "branches": {
        // Each branch is a goroutine; the block ends when all have.
        f.scope.imports.add("sync");
        const group = unique(f, "group");
        out.push(
          `${indent}var ${group} sync.WaitGroup`,
          `${indent}${group}.Add(${s.branches.length})`,
        );
        for (const branch of s.branches)
          out.push(
            `${indent}go func() {`,
            `${indent}    defer ${group}.Done()`,
            ...nested(branch),
            `${indent}}()`,
          );
        out.push(`${indent}${group}.Wait()`);
        break;
      }
      case "send":
        out.push(
          `${indent}${lookup(f, s.channel).go} <- ${expression(f, s.value)}`,
        );
        break;
      case "close":
        out.push(`${indent}close(${lookup(f, s.channel).go})`);
        break;
      case "recv": {
        const received = unique(f, s.name + "Received"),
          ok = unique(f, "ok");
        out.push(
          `${indent}${received}, ${ok} := <-${lookup(f, s.channel).go}`,
          ...receivedOption(f, s, received, ok, indent),
        );
        break;
      }
      case "select": {
        out.push(`${indent}select {`);
        for (const arm of s.arms) {
          const channel = lookup(f, arm.channel).go;
          if (arm.op === "recv") {
            const received = unique(f, arm.name + "Received"),
              ok = unique(f, "ok");
            out.push(
              `${indent}case ${received}, ${ok} := <-${channel}:`,
              ...receivedOption(f, arm, received, ok, indent + "    "),
            );
          } else
            out.push(
              `${indent}case ${channel} <- ${expression(f, arm.value)}:`,
            );
          out.push(...nested(arm.body));
        }
        out.push(`${indent}}`);
        break;
      }
      case "parallel": {
        if (f.tracksTag)
          throw new GoUnsupported(
            "A parallel block inside a retry is not emitted yet",
          );
        if (s.each) {
          out.push(...fanOut(f, s, s.each, indent));
          break;
        }
        // Results are declared first, then each call runs in a goroutine.
        f.scope.imports.add("sync");
        const declared: string[] = [],
          calls: string[] = [],
          names: string[] = [];
        for (const c of s.calls) {
          const callee = f.scope.callee(c.symbolId);
          if (!callee) throw new GoUnsupported("Unknown callee");
          const call = `${callee.name}(${callArgs(f, callee, c.args)})`,
            r = callee.result,
            name = c.binding ?? "outcome";
          if (r.kind === "result") {
            const ok = isUnit(r.ok) ? null : unique(f, name + "Value"),
              err = unique(f, name + "Err");
            if (c.binding)
              f.locals.set(c.binding, {
                go: err,
                rep: "value",
                split: { ok, err },
                type: r,
              });
            if (ok) declared.push(`var ${ok} ${f.scope.type(r.ok)}`);
            declared.push(`var ${err} error`);
            calls.push(`${ok ? ok + ", " : ""}${err} = ${call}`);
            names.push(...(ok ? [ok, err] : [err]));
          } else if (isUnit(r)) calls.push(call);
          else {
            const go = c.binding
              ? declare(f, c.binding, {
                  rep: isInteger(r) ? "big" : "value",
                  type: r,
                })
              : unique(f, "outcome");
            declared.push(`var ${go} ${f.scope.type(r)}`);
            calls.push(`${go} = ${call}`);
            names.push(go);
          }
        }
        const group = unique(f, "group");
        out.push(
          ...declared.map((d) => indent + d),
          `${indent}var ${group} sync.WaitGroup`,
          `${indent}${group}.Add(${calls.length})`,
        );
        for (const call of calls)
          out.push(
            `${indent}go func() {`,
            `${indent}    defer ${group}.Done()`,
            `${indent}    ${call}`,
            `${indent}}()`,
          );
        out.push(`${indent}${group}.Wait()`);
        if (names.length) use(...names);
        break;
      }
      case "if":
        out.push(
          `${indent}if ${expression(f, s.test)} {`,
          ...nested(s.yes),
          ...(s.no.length ? [`${indent}} else {`, ...nested(s.no)] : []),
          `${indent}}`,
        );
        break;
      case "match":
        out.push(...match(f, s, indent));
        break;
      case "for": {
        const source = expression(f, s.source);
        if (s.over === "channel") {
          // Receives until the channel is closed and drained.
          const go = declare(f, s.name, {
            rep: isInteger(s.element) ? "big" : "value",
            ...(s.element ? { type: s.element } : {}),
          });
          out.push(`${indent}for ${go} := range ${source} {`);
        } else if (s.over === "list") {
          const go = declare(f, s.name, {
            rep: isInteger(s.element) ? "big" : "value",
            ...(s.element ? { type: s.element } : {}),
          });
          out.push(`${indent}for _, ${go} := range ${source} {`);
        } else {
          f.scope.imports.add("math/big");
          // The count is read once, before the loop.
          const limit = unique(f, "limit"),
            go = declare(f, s.name, { rep: "big" });
          out.push(
            `${indent}${limit} := ${source}`,
            `${indent}for ${go} := big.NewInt(0); ${go}.Cmp(${limit}) < 0; ${go} = new(big.Int).Add(${go}, big.NewInt(1)) {`,
          );
        }
        out.push(
          `${indent}    _ = ${f.locals.get(s.name)!.go}`,
          ...nested(s.body),
          `${indent}}`,
        );
        break;
      }
      case "while": {
        // The bound is read once, before the loop.
        const iterations = s.bound ? unique(f, "iterations") : null,
          bound = s.bound ? unique(f, "bound") : null;
        if (iterations) f.scope.imports.add("math/big");
        out.push(
          ...(iterations && bound && s.bound
            ? [
                `${indent}${bound} := ${expression(f, s.bound)}`,
                `${indent}${iterations} := big.NewInt(0)`,
              ]
            : []),
          `${indent}for ${expression(f, s.test)} {`,
          ...(iterations && bound
            ? [
                `${indent}    if ${iterations}.Cmp(${bound}) >= 0 {`,
                `${indent}        panic("while loop exceeded its bound")`,
                `${indent}    }`,
                `${indent}    ${iterations} = new(big.Int).Add(${iterations}, big.NewInt(1))`,
              ]
            : []),
          ...nested(s.body),
          `${indent}}`,
        );
        break;
      }
      case "retry": {
        f.scope.imports.add("math/big");
        const attempt = unique(f, "attempt"),
          attempts = unique(f, "attempts"),
          started = s.within ? unique(f, "started") : "",
          wait = s.backoff ? unique(f, "wait") : "";
        if (s.backoff || s.within) f.scope.imports.add("time");
        const between = [
          ...(s.backoff
            ? [
                `${indent}        // Backoff: ${s.backoff.text}.`,
                ...backoffWait(f, wait, `${indent}        `),
                `${indent}        ${wait} *= 2`,
                ...(s.backoff.cap
                  ? [
                      `${indent}        if ${wait} > ${expression(f, s.backoff.cap)} {`,
                      `${indent}            ${wait} = ${expression(f, s.backoff.cap)}`,
                      `${indent}        }`,
                    ]
                  : []),
              ]
            : []),
          ...(s.within
            ? [
                `${indent}        // Start no attempt once ${s.within.text} have passed.`,
                `${indent}        if time.Since(${started}) >= ${expression(f, s.within.limit)} {`,
                `${indent}            break`,
                `${indent}        }`,
              ]
            : []),
        ];
        out.push(
          `${indent}${attempts} := ${expression(f, s.count)}`,
          ...(s.within ? [`${indent}${started} := time.Now()`] : []),
          ...(s.backoff
            ? [`${indent}${wait} := ${expression(f, s.backoff.base)}`]
            : []),
          `${indent}for ${attempt} := big.NewInt(1); ${attempt}.Cmp(${attempts}) <= 0; ${attempt} = new(big.Int).Add(${attempt}, big.NewInt(1)) {`,
          ...(between.length
            ? [
                `${indent}    if ${attempt}.Cmp(big.NewInt(1)) > 0 {`,
                ...between,
                `${indent}    }`,
              ]
            : []),
          ...nested(s.body),
          `${indent}    if lastTag != ${JSON.stringify(s.outcome)} {`,
          `${indent}        break`,
          `${indent}    }`,
          `${indent}}`,
        );
        break;
      }
      case "return":
        // A Result chosen by a conditional returns from each branch.
        if (f.result.kind === "result" && isConditional(s.value))
          out.push(
            ...conditionalLines(
              f,
              s.value,
              (v) => [{ kind: "return", value: v }],
              indent,
            ),
          );
        else out.push(indent + returnStatement(f, s.value));
        break;
      case "assert":
        out.push(
          `${indent}if !${expression(f, s.value)} {`,
          `${indent}    panic("assertion failed")`,
          `${indent}}`,
        );
        break;
      case "note":
        out.push(`${indent}// ${s.text}`);
        break;
      case "unknown":
        out.push(
          `${indent}panic(${JSON.stringify("Open decision: " + s.reason)})`,
        );
        break;
      case "unreachable":
        out.push(`${indent}panic(${JSON.stringify(s.reason)})`);
        break;
      default: {
        // A statement kind added later is withheld, never dropped.
        const unhandled: never = s;
        throw new GoUnsupported(
          `Statement ${(unhandled as ContractStatement).kind} is not emitted in Go`,
        );
      }
    }
  return out;
}
/** Waits `wait` before a later attempt. With a context and an error result
 * a cancelled context ends the wait and returns its error; otherwise the
 * wait sleeps. */
function backoffWait(f: Frame, wait: string, indent: string): string[] {
  const r = f.result;
  if (!f.context || r.kind !== "result")
    return [`${indent}time.Sleep(${wait})`];
  const zero = isUnit(r.ok) ? "" : `*new(${f.scope.type(r.ok)}), `;
  return [
    `${indent}select {`,
    `${indent}case <-ctx.Done():`,
    `${indent}    return ${zero}ctx.Err()`,
    `${indent}case <-time.After(${wait}):`,
    `${indent}}`,
  ];
}
function returnStatement(f: Frame, value: ContractExpr): string {
  const r = f.result;
  if (isUnit(r)) return f.unitValue ? "return struct{}{}" : "return";
  if (r.kind !== "result") return `return ${expression(f, value)}`;
  return `return ${resultParts(f, r, value).join(", ")}`;
}
/**
 * A Result value as Go's (value, error) parts: the value part is absent when
 * the Ok type is Unit. Taken from an Ok or error variant, or a split local.
 */
function resultParts(
  f: Frame,
  r: Extract<ContractType, { kind: "result" }>,
  value: ContractExpr,
): string[] {
  const unitOk = isUnit(r.ok),
    zero = unitOk ? [] : [`*new(${f.scope.type(r.ok)})`];
  if (value.kind === "local") {
    const local = lookup(f, value.name);
    if (!local.split) throw new GoUnsupported("A non-Result local as a Result");
    return [...(local.split.ok ? [local.split.ok] : zero), local.split.err];
  }
  if (value.kind !== "variant")
    throw new GoUnsupported(
      "A Result is taken from a variant, a result or a conditional",
    );
  if (value.name === "Ok" && !value.unionId)
    return unitOk
      ? ["nil"]
      : [value.payload ? expression(f, value.payload) : "struct{}{}", "nil"];
  return [...zero, variantValue(f, value)];
}
const isConditional = (
  e: ContractExpr,
): e is Extract<ContractExpr, { kind: "if" | "match" }> =>
  e.kind === "if" || e.kind === "match";
/**
 * A conditional as statements: each arm's value goes to `body`, which gives
 * the statements that use it (a return, or an assignment to a split Result).
 */
function conditionalLines(
  f: Frame,
  e: Extract<ContractExpr, { kind: "if" | "match" }>,
  body: (value: ContractExpr) => ContractStatement[],
  indent: string,
): string[] {
  if (e.kind === "if")
    return [
      `${indent}if ${expression(f, e.test)} {`,
      ...statements(f, body(e.yes), indent + "    "),
      `${indent}} else {`,
      ...statements(f, body(e.no), indent + "    "),
      `${indent}}`,
    ];
  return match(
    f,
    {
      kind: "match",
      value: e.value,
      ...(e.result ? { result: e.result } : {}),
      arms: e.arms.map(({ value, ...arm }) => ({ ...arm, body: body(value) })),
    },
    indent,
  );
}
/** Assign a Result value to a split local: branch by branch for a conditional. */
function resultAssignLines(
  f: Frame,
  local: Local,
  value: ContractExpr,
  name: string,
  indent: string,
): string[] {
  const r = local.type;
  if (!local.split || r?.kind !== "result")
    throw new GoUnsupported("Assigning a Result to a non-Result local");
  if (isConditional(value))
    return conditionalLines(
      f,
      value,
      (v) => [{ kind: "assign", name, value: v }],
      indent,
    );
  const targets = [
    ...(local.split.ok ? [local.split.ok] : []),
    local.split.err,
  ];
  return [
    `${indent}${targets.join(", ")} = ${resultParts(f, r, value).join(", ")}`,
  ];
}
function match(
  f: Frame,
  s: Extract<ContractStatement, { kind: "match" }>,
  indent: string,
): string[] {
  const out: string[] = [];
  let subject: string;
  let split: Local["split"];
  if (s.value.kind === "local" && lookup(f, s.value.name).split) {
    split = lookup(f, s.value.name).split;
    subject = split!.err;
  } else {
    subject = unique(f, "matched");
    out.push(`${indent}${subject} := ${expression(f, s.value)}`);
  }
  const arms = s.arms.filter((a) => a.tag !== "Ok" || a.unionId),
    ok = split ? s.arms.find((a) => a.tag === "Ok" && !a.unionId) : undefined;
  const binds = arms.some((a) => a.binding && a.payload);
  const typed = binds ? unique(f, "outcome") : "";
  const bodyOf = (
    a: (typeof s.arms)[number],
    from: string,
    deeper: string,
  ): string[] => {
    const lines: string[] = [];
    if (a.binding && a.payload) {
      const go = declare(f, a.binding, {
        rep: isInteger(a.payload) ? "big" : "value",
        type: a.payload,
      });
      lines.push(`${deeper}${go} := ${from}`, `${deeper}_ = ${go}`);
    }
    return [...lines, ...statements(f, a.body, deeper)];
  };
  // An implementation may return a variant as a pointer (`&V{}`), which
  // satisfies the interface through the value methods. Normalise it to the
  // value first, so each arm matches one form.
  const pointer = arms.length ? unique(f, "pointer") : "";
  const variantTypes = arms.map((a) => {
    const variant = a.unionId && f.scope.variant(a.unionId, a.tag);
    if (!variant) throw new GoUnsupported(`Unresolved arm ${a.tag}`);
    return variant + instance(f, a.unionArgs);
  });
  const switchLines = (inner: string) => [
    ...(pointer
      ? [
          `${inner}switch ${pointer} := ${subject}.(type) {`,
          ...variantTypes.flatMap((t) => [
            `${inner}case *${t}:`,
            `${inner}    ${subject} = *${pointer}`,
          ]),
          `${inner}}`,
        ]
      : []),
    `${inner}switch ${typed ? typed + " := " : ""}${subject}.(type) {`,
    ...arms.flatMap((a, i) => [
      `${inner}case ${variantTypes[i]}:`,
      ...bodyOf(a, `${typed}.Value`, inner + "    "),
    ]),
    `${inner}default:`,
    `${inner}    panic("an outcome outside the design")`,
    `${inner}}`,
  ];
  if (!split) return [...out, ...switchLines(indent)];
  return [
    ...out,
    `${indent}if ${split.err} == nil {`,
    ...(ok
      ? bodyOf(ok, split.ok ?? "struct{}{}", indent + "    ")
      : [`${indent}    panic("an outcome outside the design")`]),
    `${indent}} else {`,
    ...switchLines(indent + "    "),
    `${indent}}`,
  ];
}
const hasRetry = (body: ContractStatement[]): boolean =>
  body.some(
    (s) =>
      s.kind === "retry" ||
      (s.kind === "if" && (hasRetry(s.yes) || hasRetry(s.no))) ||
      (s.kind === "match" && s.arms.some((a) => hasRetry(a.body))) ||
      ((s.kind === "for" || s.kind === "while") && hasRetry(s.body)),
  );

/** Function body lines for a lowered flow or rule; throws GoUnsupported. */
export function goBody(
  scope: GoScope,
  body: ContractBody,
  params: { name: string; go: string; rep: GoRep; pointer: boolean }[],
  context: boolean,
  result: ContractType,
): string[] {
  const f: Frame = {
    scope,
    locals: new Map(
      params.map((p) => [
        p.name,
        { go: p.go, rep: p.rep, ...(p.pointer ? { pointer: true } : {}) },
      ]),
    ),
    used: new Set([
      ...scope.reserved,
      "ctx",
      "lastTag",
      ...params.map((p) => p.go),
    ]),
    context,
    result,
    tracksTag: hasRetry(body.statements),
    temp: 0,
  };
  const lines = [
    ...(f.tracksTag ? ['    lastTag := ""', "    _ = lastTag"] : []),
    ...statements(f, body.statements, "    "),
  ];
  if (!isUnit(result) && !terminates(body.statements))
    lines.push('    panic("unreachable: every design path returns")');
  if (body.cancel?.length)
    lines.push(
      "    // On cancel the design runs cleanup; see the design's on cancel block.",
    );
  return lines;
}

/** A machine as a state struct plus plain functions; throws GoUnsupported. */
export function goMachine(
  scope: GoScope,
  m: ContractMachine,
  allocate: (name: string) => string,
): string[] {
  const stateType = allocate(upper(m.name) + "State"),
    base = upper(m.name),
    member = (name: string) => upper(machineIdentifier(name)),
    element = (t: string) =>
      t === "Bool" ? "bool" : t === "Enum" ? "string" : "int";
  // Exported field names differ only by case from their states, so `x` and
  // `X` need distinct fields, as record fields do.
  const stateFields = machineFields(m.states, upper);
  const field = (name: string) => stateFields.get(name)!;
  // Machine integers are Go ints; a wider range or literal is not narrowed.
  const wide = machineInt64Problem(m);
  if (wide) throw new GoUnsupported(wide);
  const frame = (): Frame => ({
    scope,
    locals: new Map(),
    used: new Set(scope.reserved),
    context: false,
    result: { kind: "primitive", name: "Unit" },
    machine: "state",
    stateFields,
    tracksTag: false,
    temp: 0,
  });
  const fn = (
    name: string,
    params: { name: string; size: string }[],
    result: string,
    body: (f: Frame) => string[],
  ) => {
    const f = frame();
    const ps = params.map((p) => `${declare(f, p.name, { rep: "int" })} int`);
    f.machine = unique(f, "state");
    return [
      `func ${name}(${[`${f.machine} ${stateType}`, ...ps].join(", ")}) ${result} {`,
      ...body(f),
      "}",
    ];
  };
  const init = frame();
  const lines = [
    `// Machine ${m.name}: one state struct and plain functions. A step requires its event to be enabled.`,
    ...(m.clock
      ? [
          `// Time is injected: call ${base + member(m.clock.event)} once per clock step of ${m.clock.stepMs} ms; it advances every timer. Durations and timers count steps; the machine reads no clock.`,
          `const ${allocate(base + "ClockStepMs")} = ${m.clock.stepMs}`,
        ]
      : []),
    `type ${stateType} struct {`,
    ...m.states.map(
      (s) => `    ${field(s.name)} ${s.size ? "[]" : ""}${element(s.type)}`,
    ),
    "}",
    `func ${allocate(base + "Initial")}() ${stateType} {`,
    `    return ${stateType}{${m.states
      .map((s) => {
        const value = expression(init, s.init);
        if (s.size) scope.helpers.add("pymthegFill");
        return `${field(s.name)}: ${s.size ? `pymthegFill(${s.size}, ${value})` : value}`;
      })
      .join(", ")}}`,
    "}",
  ];
  for (const e of m.events) {
    const enabled = allocate(base + member(e.name) + "Enabled");
    lines.push(
      ...fn(enabled, e.params, "bool", (f) => [
        `    return ${expression(f, e.guard)}`,
      ]),
      ...fn(allocate(base + member(e.name)), e.params, stateType, (f) => {
        const state = f.machine!,
          args = [state, ...e.params.map((p) => lookup(f, p.name).go)],
          next = unique(f, "next");
        const arrays = [
          ...new Set(e.updates.filter((u) => u.index).map((u) => u.name)),
        ];
        return [
          `    if !${enabled}(${args.join(", ")}) {`,
          `        panic(${JSON.stringify(`event ${e.name} is not enabled`)})`,
          "    }",
          `    ${next} := ${state}`,
          ...arrays.map(
            (a) =>
              `    ${next}.${field(a)} = append(${next}.${field(a)}[:0:0], ${state}.${field(a)}...)`,
          ),
          ...e.updates.map(
            (u) =>
              `    ${next}.${stateField(f, u.name)}${u.index ? `[${expression(f, u.index)}]` : ""} = ${expression(f, u.value)}`,
          ),
          `    return ${next}`,
        ];
      }),
    );
  }
  for (const i of m.invariants)
    lines.push(
      ...fn(allocate(base + member(i.name)), i.params, "bool", (f) => [
        `    return ${expression(f, i.value)}`,
      ]),
    );
  return lines;
}

/**
 * `parallel for` as an errgroup: the list is read once, every call runs in
 * a goroutine under a cancellable context, the first error is kept and
 * cancels the context, so calls that take a context are stopped and calls
 * not yet begun are skipped.
 */
function fanOut(
  f: Frame,
  s: Extract<ContractStatement, { kind: "parallel" }>,
  each: NonNullable<Extract<ContractStatement, { kind: "parallel" }>["each"]>,
  indent: string,
): string[] {
  const c = s.calls[0]!,
    callee = f.scope.callee(c.symbolId);
  if (!callee) throw new GoUnsupported("Unknown callee");
  const r = callee.result;
  if (!(isUnit(r) || (r.kind === "result" && isUnit(r.ok))))
    throw new GoUnsupported(
      "A parallel for call returns Unit or Result<Unit, E>",
    );
  f.scope.imports.add("sync");
  f.scope.imports.add("context");
  const source = expression(f, each.source),
    items = unique(f, "items"),
    first = unique(f, "first"),
    once = unique(f, "once"),
    group = unique(f, "group"),
    groupCtx = unique(f, "groupCtx"),
    cancel = unique(f, "cancel"),
    big = each.over === "count";
  const element = declare(f, each.name, {
    rep: big || isInteger(each.element) ? "big" : "value",
    ...(each.element ? { type: each.element } : {}),
  });
  const elementType = big ? "*big.Int" : f.scope.type(each.element!);
  // Inside each goroutine `ctx` is the group's context.
  const outer = f.context;
  f.context = true;
  const call = `${callee.name}(${callArgs(f, callee, c.args)})`;
  f.context = outer;
  const out: string[] = [];
  if (big) {
    f.scope.imports.add("math/big");
    const limit = unique(f, "limit"),
      i = unique(f, "index");
    out.push(
      `${indent}${limit} := ${source}`,
      `${indent}${items} := []*big.Int{}`,
      `${indent}for ${i} := big.NewInt(0); ${i}.Cmp(${limit}) < 0; ${i} = new(big.Int).Add(${i}, big.NewInt(1)) {`,
      `${indent}    ${items} = append(${items}, ${i})`,
      `${indent}}`,
    );
  } else out.push(`${indent}${items} := ${source}`);
  out.push(
    ...(isUnit(r)
      ? []
      : [`${indent}var ${first} error`, `${indent}var ${once} sync.Once`]),
    `${indent}var ${group} sync.WaitGroup`,
    `${indent}${groupCtx}, ${cancel} := context.WithCancel(${outer ? "ctx" : "context.Background()"})`,
    `${indent}for _, ${element} := range ${items} {`,
    `${indent}    ${group}.Add(1)`,
    `${indent}    go func(${element} ${elementType}) {`,
    `${indent}        defer ${group}.Done()`,
    `${indent}        if ${groupCtx}.Err() != nil {`,
    `${indent}            return // the fan-out already failed: skip this call`,
    `${indent}        }`,
    `${indent}        ctx := ${groupCtx}`,
    `${indent}        _ = ctx`,
    ...(isUnit(r)
      ? [`${indent}        ${call}`]
      : [
          `${indent}        if err := ${call}; err != nil {`,
          `${indent}            ${once}.Do(func() { ${first} = err; ${cancel}() })`,
          `${indent}        }`,
        ]),
    `${indent}    }(${element})`,
    `${indent}}`,
    `${indent}${group}.Wait()`,
    `${indent}${cancel}()`,
  );
  if (c.binding && r.kind === "result")
    f.locals.set(c.binding, {
      go: first,
      rep: "value",
      split: { ok: null, err: first },
      type: r,
    });
  else if (c.binding) {
    // A Unit call's binding is unit once every call has finished.
    const unit = declare(f, c.binding, { rep: "value", type: r });
    out.push(`${indent}${unit} := struct{}{}`, `${indent}_ = ${unit}`);
  }
  if (!isUnit(r)) out.push(`${indent}_ = ${first}`);
  return out;
}
