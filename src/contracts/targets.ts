// SPDX-License-Identifier: MIT
import { recursiveLayout } from "./layout.js";
import type { ScaffoldBodyMode } from "../shared/outputs.js";
import type {
  ContractDocument,
  ContractMethod,
  ContractType,
} from "./document.js";
import {
  rustBody,
  rustBodyAllow,
  rustMachine,
  RustUnsupported,
  SLEEP,
  rustRangeHelper,
  rustSleepHelper,
  rustChannelHelper,
  rustChannelNames,
  snake,
  type RustScope,
} from "./rust-body.js";
import {
  goBody,
  goHelpers,
  goMachine,
  GoUnsupported,
  type GoHelper,
  type GoRep,
  type GoScope,
} from "./go-body.js";
import {
  implementationName,
  nameMap,
  outputNames,
  cleanComment,
  type Emission,
} from "./scaffold.js";
const rustReserved = new Set(
  "PymthegContracts pymtheg_in_range bool std num_bigint _ as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while abstract become box do final macro override priv typeof unsized virtual yield try".split(
    " ",
  ),
);
const goReserved = new Set(
  [
    "PymthegContracts pymthegInRange panic big _ break default func interface select case defer go map struct chan else goto package switch const fallthrough if range type continue for import return var Result ResultOk ResultErr",
    // Predeclared identifiers: a parameter or local of the same name would
    // shadow the builtin that generated bodies call.
    "any bool byte comparable complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr true false iota nil append cap clear close complex copy delete imag len make max min new print println real recover",
  ]
    .join(" ")
    .split(" "),
);
const upper = (name: string) => {
  const publicName = name.replace(/^_+/, "");
  if (!publicName) return "Value";
  if (/^[0-9]/.test(publicName)) return "Value" + publicName;
  return publicName.charAt(0).toUpperCase() + publicName.slice(1);
};
function allocator(initial: Iterable<string>) {
  const used = new Set(initial);
  return (raw: string) => {
    let name = raw,
      n = 2;
    while (used.has(name)) name = raw + n++;
    used.add(name);
    return name;
  };
}
/** Each interface's method names, allocated once after the target's case
 * transform so distinct members never meet (`x` and `X` in Go or Rust); every
 * implementation of the interface uses the same names. */
function methodNames(
  doc: ContractDocument,
  reserved: ReadonlySet<string>,
  transform: (s: string) => string,
  reservedSuffix: string,
) {
  const byInterface = new Map<string, Map<string, string>>();
  for (const d of doc.declarations)
    if (d.kind === "interface") {
      const names = outputNames(
        d.methods.map((m) => m.name),
        reserved,
        transform,
        reservedSuffix,
      );
      byInterface.set(
        d.symbolId,
        new Map(d.methods.map((m, i) => [m.name, names[i]!])),
      );
    }
  return (iface: string, m: ContractMethod) =>
    byInterface.get(iface)?.get(m.name) ??
    outputNames([m.name], reserved, transform, reservedSuffix)[0]!;
}
/** Each interface or implementation method by its symbol, with the interface
 * whose method names it uses; calls through either reach it on a receiver. */
function methodsBySymbol(doc: ContractDocument) {
  return new Map(
    doc.declarations.flatMap((d) =>
      d.kind === "interface" || d.kind === "implementation"
        ? d.methods.map(
            (m) =>
              [
                m.symbolId,
                {
                  method: m,
                  iface: d.kind === "interface" ? d.symbolId : d.interface,
                },
              ] as const,
          )
        : [],
    ),
  );
}
function localNames(
  names: string[],
  reserved: ReadonlySet<string>,
  transform = (s: string) => s,
  reservedSuffix = "Value",
) {
  return outputNames(names, reserved, transform, reservedSuffix);
}
function hasDuration(t: ContractType): boolean {
  switch (t.kind) {
    case "primitive":
      return t.name === "Duration";
    case "named":
      return (t.args ?? []).some(hasDuration);
    case "parameter":
      return false;
    case "list":
      return hasDuration(t.element);
    case "map":
      return hasDuration(t.key) || hasDuration(t.value);
    case "set":
      return hasDuration(t.element);
    case "result":
      return hasDuration(t.ok) || hasDuration(t.error);
  }
}
function hasIntegers(t: ContractType): boolean {
  switch (t.kind) {
    case "primitive":
      return t.name === "Int" || t.name === "Nat";
    case "named":
      return (t.args ?? []).some(hasIntegers);
    case "parameter":
      return false;
    case "list":
      return hasIntegers(t.element);
    case "map":
      return hasIntegers(t.key) || hasIntegers(t.value);
    case "set":
      return hasIntegers(t.element);
    case "result":
      return hasIntegers(t.ok) || hasIntegers(t.error);
  }
}
type Parameter = Extract<
  ContractDocument["declarations"][number],
  { kind: "callable" }
>["parameters"][number];
/** The smallest listed native type that holds a bounded Nat parameter. */
function nativeNat(
  p: Parameter,
  native: readonly (readonly [bigint, string])[],
): string | undefined {
  if (p.bound === undefined) return undefined;
  const bound = BigInt(p.bound);
  return native.find(([max]) => bound <= max)?.[1];
}
const rustNat = [[2n ** 64n - 1n, "u64"]] as const,
  goNat = [
    [2n ** 31n - 1n, "int"],
    [2n ** 63n - 1n, "int64"],
    [2n ** 64n - 1n, "uint64"],
  ] as const;
function types(
  doc: ContractDocument,
  native: readonly (readonly [bigint, string])[],
): ContractType[] {
  return doc.declarations.flatMap((d) =>
    d.kind === "record"
      ? d.fields.map((f) => f.type)
      : d.kind === "union"
        ? d.variants.flatMap((v) => (v.payload ? [v.payload] : []))
        : d.kind === "callable"
          ? [
              ...d.parameters
                .filter((p) => !nativeNat(p, native))
                .map((p) => p.type),
              d.result,
            ]
          : d.kind === "interface" || d.kind === "implementation"
            ? d.methods.flatMap((m) => [
                ...m.parameters
                  .filter((p) => !nativeNat(p, native))
                  .map((p) => p.type),
                m.result,
              ])
            : [],
  );
}
/** `<T, U>` (or `[T any, U any]` for Go) after a generic declaration's name. */
export function generics(
  params: readonly string[] | undefined,
  bound: string,
  brackets = "<>",
  rename: (name: string) => string = (name) => name,
): string {
  return params?.length
    ? brackets[0] +
        params.map((p) => rename(p) + bound).join(", ") +
        brackets[1]
    : "";
}
/** A declaration's type parameters, allocated together: one named like a
 * reserved word or another name in scope gets a suffix, and never takes the
 * spelling of another of its parameters (`error` and `errorT`). */
export function typeParameterNames(
  params: readonly string[] | undefined,
  reserved: ReadonlySet<string>,
): ReadonlyMap<string, string> {
  const list = [...(params ?? [])],
    allocated = outputNames(list, reserved, (s) => s, "T");
  return new Map(list.map((p, i) => [p, allocated[i]!]));
}
/** A Go map key (keys are String, Int, Nat or Bool): a *big.Int would
 * compare by pointer, so integer keys are their decimal strings. */
const goKey = (t: ContractType): string =>
  t.kind === "primitive" && t.name === "Bool" ? "bool" : "string";
const isUnit = (t: ContractType) => t.kind === "primitive" && t.name === "Unit";
export function emitRust(
  doc: ContractDocument,
  body: ScaffoldBodyMode,
): Emission {
  const layout = recursiveLayout(doc, "rust");
  const names = nameMap(doc, rustReserved, (name, d) => {
      if (d.kind === "implementation") return implementationName(name, d);
      if (d.kind !== "callable") return name;
      const callable = snake(name);
      return rustReserved.has(callable) ? callable + "_contract" : callable;
    }),
    alloc = allocator(names.values()),
    symbols: Emission["symbols"] = [],
    integers = types(doc, rustNat).some(hasIntegers),
    interfaces = new Set(
      doc.declarations
        .filter((d) => d.kind === "interface")
        .map((d) => d.symbolId),
    );
  // The current declaration's type parameter names (see typeParameterNames).
  let typeParams: ReadonlyMap<string, string> = new Map();
  const typeParameter = (name: string) => typeParams.get(name) ?? name;
  const type = (t: ContractType, owner?: string): string => {
    switch (t.kind) {
      case "primitive":
        return {
          Bool: "bool",
          Int: "num_bigint::BigInt",
          Nat: "num_bigint::BigUint",
          String: "std::string::String",
          Unit: "()",
          Duration: "std::time::Duration",
        }[t.name];
      case "named": {
        if (interfaces.has(t.symbolId))
          return `std::sync::Arc<dyn ${names.get(t.symbolId)!}>`;
        const named =
          names.get(t.symbolId)! +
          (t.args?.length
            ? `<${t.args.map((a) => type(a, owner)).join(", ")}>`
            : "");
        return layout.needsIndirection(owner, t.symbolId)
          ? `std::boxed::Box<${named}>`
          : named;
      }
      case "parameter":
        return typeParameter(t.name);
      case "list":
        return `std::vec::Vec<${type(t.element)}>`;
      // Ordered, so iteration and debug output are stable.
      case "map":
        return `std::collections::BTreeMap<${type(t.key)}, ${type(t.value, owner)}>`;
      case "set":
        return `std::collections::BTreeSet<${type(t.element)}>`;
      case "result":
        return `std::result::Result<${type(t.ok, owner)}, ${type(t.error, owner)}>`;
    }
  };
  // Values of an interface type are shared trait objects, which have no
  // equality; types holding one (directly or through another) derive less.
  const noEquality = new Set<string>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const d of doc.declarations) {
      if (noEquality.has(d.symbolId)) continue;
      const held =
        d.kind === "record"
          ? d.fields.map((f) => f.type)
          : d.kind === "union"
            ? d.variants.flatMap((v) => (v.payload ? [v.payload] : []))
            : [];
      const pending = [...held];
      let found = false;
      while (pending.length && !found) {
        const t = pending.pop()!;
        if (t.kind === "named") {
          found = interfaces.has(t.symbolId) || noEquality.has(t.symbolId);
          pending.push(...(t.args ?? []));
        } else if (t.kind === "list") pending.push(t.element);
        else if (t.kind === "result") pending.push(t.ok, t.error);
      }
      if (found) {
        noEquality.add(d.symbolId);
        changed = true;
      }
    }
  }
  const derive = (id: string) =>
    noEquality.has(id)
      ? "#[derive(Debug, Clone)]"
      : "#[derive(Debug, Clone, PartialEq)]";
  const stub =
    body === "fail-fast"
      ? 'todo!("Not implemented")'
      : "// Implementation intentionally left empty.";
  const methodName = methodNames(doc, rustReserved, snake, "_contract");
  const method = (m: ContractMethod, iface: string) => {
    const ps = localNames(
      m.parameters.map((p) => p.name),
      rustReserved,
      snake,
      "_value",
    );
    const self =
      m.receiver === "take"
        ? "self"
        : m.receiver === "borrow mut"
          ? "&mut self"
          : "&self";
    // A trait with async methods cannot be a trait object, so a suspending
    // method returns a boxed future, as async-trait expansions do.
    const result = m.maySuspend
      ? `std::pin::Pin<std::boxed::Box<dyn std::future::Future<Output = ${type(m.result)}> + Send + '_>>`
      : type(m.result);
    return `fn ${methodName(iface, m)}(${[self, ...m.parameters.map((p, i) => `${ps[i]}: ${p.mode === "borrow" ? "&" : p.mode === "borrow mut" ? "&mut " : ""}${nativeNat(p, rustNat) ?? type(p.type)}`)].join(", ")}) -> ${result}${m.receiver === "take" ? " where Self: Sized" : ""}`;
  };
  const methodBody = (m: ContractMethod) =>
    m.maySuspend && body === "fail-fast"
      ? 'std::boxed::Box::pin(async move { todo!("Not implemented") })'
      : stub;
  const contractsOnly = doc.outputMode === "contracts",
    methods: string[] = [];
  // Variant and field names for bodies, the same names the declarations use.
  const variantNames = new Map<string, string[]>(),
    fieldNames = new Map<string, string[]>();
  for (const d of doc.declarations) {
    if (d.kind === "union")
      variantNames.set(
        d.symbolId,
        localNames(
          d.variants.map((v) => v.name),
          rustReserved,
        ),
      );
    if (d.kind === "record")
      fieldNames.set(
        d.symbolId,
        localNames(
          d.fields.map((f) => f.name),
          rustReserved,
          snake,
          "_value",
        ),
      );
  }
  const declared = new Map(doc.declarations.map((d) => [d.symbolId, d]));
  const boxed = (owner: string, t: ContractType | null | undefined) =>
    t?.kind === "named" && layout.needsIndirection(owner, t.symbolId);
  const methodSymbols = methodsBySymbol(doc);
  const scope: RustScope = {
    callee: (id) => {
      const found = methodSymbols.get(id);
      if (found)
        return {
          name: methodName(found.iface, found.method),
          async: !!found.method.maySuspend,
          ...(found.method.cycle ? { cycle: found.method.cycle } : {}),
          params: found.method.parameters.map((p) => {
            const native = nativeNat(p, rustNat);
            return {
              mode: p.mode,
              type: p.type,
              ...(native ? { native } : {}),
            };
          }),
          result: found.method.result,
        };
      const d = declared.get(id);
      return d?.kind === "callable"
        ? {
            name: names.get(id)!,
            async: !!d.maySuspend,
            ...(d.cycle ? { cycle: d.cycle } : {}),
            params: d.parameters.map((p) => {
              const native = nativeNat(p, rustNat);
              return {
                mode: p.mode,
                type: p.type,
                ...(native ? { native } : {}),
              };
            }),
            result: d.result,
          }
        : undefined;
    },
    type: (t) => type(t),
    variant: (unionId, name) => {
      const d = declared.get(unionId);
      if (d?.kind !== "union") return undefined;
      const i = d.variants.findIndex((v) => v.name === name);
      if (i < 0) return undefined;
      const payload = d.variants[i]!.payload;
      return {
        path: `${names.get(unionId)!}::${variantNames.get(unionId)![i]!}`,
        payload,
        boxed: !!boxed(unionId, payload),
      };
    },
    variants: (unionId) => {
      const d = declared.get(unionId);
      return d?.kind === "union"
        ? d.variants.map((v, i) => ({
            name: v.name,
            path: `${names.get(unionId)!}::${variantNames.get(unionId)![i]!}`,
          }))
        : [];
    },
    record: (id) =>
      declared.get(id)?.kind === "record" ? names.get(id) : undefined,
    field: (recordId, name) => {
      const d = declared.get(recordId);
      if (d?.kind !== "record") return undefined;
      const i = d.fields.findIndex((f) => f.name === name);
      return i < 0
        ? undefined
        : {
            name: fieldNames.get(recordId)![i]!,
            type: d.fields[i]!.type,
            boxed: !!boxed(recordId, d.fields[i]!.type),
          };
    },
    reserved: new Set([
      ...rustReserved,
      ...names.values(),
      SLEEP,
      ...rustChannelNames,
    ]),
    usage: { bigint: false },
  };
  const lines = [
    contractsOnly
      ? "// Generated contracts. Implement PymthegContracts separately; regenerate this file safely."
      : body === "fail-fast"
        ? "// Generated from a frozen Pymtheg specification; stubs fail until implemented."
        : "// Generated from a frozen Pymtheg specification; bodies are intentionally empty.",
    "// Contracts are not implementation proofs.",
    ...(layout.recursive
      ? [
          "// Recursive inline fields use Box for finite Rust layout; source contracts remain obligations.",
        ]
      : []),
    ...(integers
      ? [
          '// Add num-bigint = "0.4" to Cargo.toml for arbitrary-precision integers.',
        ]
      : []),
    "",
  ];
  for (const d of doc.declarations) {
    const name = names.get(d.symbolId)!;
    typeParams = typeParameterNames(
      "typeParameters" in d ? d.typeParameters : undefined,
      scope.reserved,
    );
    // An implementation is methods on its target, not a symbol of its own.
    if (d.kind !== "implementation")
      symbols.push({ name, symbolId: d.symbolId });
    if (!(contractsOnly && d.kind === "callable"))
      lines.push(...d.notes.map((n) => "// " + cleanComment(n)));
    switch (d.kind) {
      case "record": {
        const fields = fieldNames.get(d.symbolId)!;
        lines.push(
          derive(d.symbolId),
          `pub struct ${name}${generics(d.typeParameters, "", "<>", typeParameter)} {`,
          ...d.fields.map(
            (f, i) => `    pub ${fields[i]}: ${type(f.type, d.symbolId)},`,
          ),
          "}",
        );
        break;
      }
      case "union": {
        const variants = variantNames.get(d.symbolId)!;
        lines.push(
          derive(d.symbolId),
          `pub enum ${name}${generics(d.typeParameters, "", "<>", typeParameter)} {`,
          ...d.variants.map(
            (v, i) =>
              `    ${variants[i]}${v.payload ? `(${type(v.payload, d.symbolId)})` : ""},`,
          ),
          "}",
        );
        break;
      }
      case "resource": {
        const state = alloc(name + "State");
        lines.push(
          "#[derive(Debug, Clone, PartialEq)]",
          `pub enum ${state} {`,
          ...localNames(d.states, rustReserved).map((s) => `    ${s},`),
          "}",
          "#[derive(Debug, Clone, PartialEq)]",
          `pub struct ${name} {`,
          `    pub state: ${state},`,
          "}",
        );
        break;
      }
      case "interface":
        lines.push(
          `pub trait ${name}: std::fmt::Debug {`,
          ...d.methods.flatMap((m) => [
            ...m.notes.map((n) => "    // " + cleanComment(n)),
            ...(m.provided
              ? [
                  `    ${method(m, d.symbolId)} {`,
                  `        ${methodBody(m)}`,
                  "    }",
                ]
              : [`    ${method(m, d.symbolId)};`]),
          ]),
          "}",
        );
        break;
      case "implementation":
        if (contractsOnly) {
          lines.push(
            `// ${names.get(d.target)!} implements ${names.get(d.interface)!}`,
          );
          break;
        }
        lines.push(
          `impl ${names.get(d.interface)!} for ${names.get(d.target)!} {`,
          ...d.methods.flatMap((m) => [
            "    #[allow(unused_variables)]",
            `    ${method(m, d.interface)} {`,
            `        ${methodBody(m)}`,
            "    }",
          ]),
          "}",
        );
        break;
      case "callable": {
        const ps = localNames(
          d.parameters.map((p) => p.name),
          rustReserved,
          snake,
          "_value",
        );
        const params = d.parameters.map(
            (p, i) =>
              `${ps[i]}: ${p.mode === "borrow" ? "&" : p.mode === "borrow mut" ? "&mut " : ""}${nativeNat(p, rustNat) ?? type(p.type)}`,
          ),
          prefix = d.maySuspend ? "async fn" : "fn";
        if (contractsOnly) {
          methods.push(
            ...d.notes.map((n) => "    // " + cleanComment(n)),
            `    ${prefix} ${name}${generics(d.typeParameters, "", "<>", typeParameter)}(${["&self", ...params].join(", ")}) -> ${type(d.result)};`,
          );
          break;
        }
        let designed: string[] | undefined;
        let skipped = d.bodyUnsupported;
        if (d.body)
          try {
            designed = rustBody(
              scope,
              d.body,
              d.parameters.map((p, i) => ({
                name: p.name,
                rust: ps[i]!,
                type: p.type,
                mode: p.mode,
              })),
              !!d.maySuspend,
              d.result,
              d.cycle,
            );
          } catch (error) {
            if (!(error instanceof RustUnsupported)) throw error;
            skipped = error.message;
          }
        lines.push(
          ...(skipped
            ? ["// Design body not emitted: " + cleanComment(skipped)]
            : []),
          designed ? rustBodyAllow : "#[allow(unused_variables)]",
          // A designed body clones and compares its values.
          `pub ${prefix} ${name}${generics(d.typeParameters, designed ? ": Clone + PartialEq" : "", "<>", typeParameter)}(${(designed
            ? // A designed body may mutably borrow an owned parameter.
              params.map((p, i) =>
                d.parameters[i]!.mode === "value" ||
                d.parameters[i]!.mode === "take"
                  ? "mut " + p
                  : p,
              )
            : params
          ).join(", ")}) -> ${type(d.result)} {`,
          ...(designed ??
            (body === "fail-fast"
              ? ['    todo!("Not implemented");']
              : ["    // Implementation intentionally left empty."])),
          "}",
        );
        break;
      }
    }
    lines.push("");
  }
  if (contractsOnly)
    lines.push(
      ...(doc.declarations.some((d) => d.kind === "callable" && d.maySuspend)
        ? ["#[allow(async_fn_in_trait)]"]
        : []),
      "pub trait PymthegContracts {",
      ...methods,
      "}",
      "",
    );
  else
    for (const m of doc.machines ?? []) {
      let emitted: string[] | undefined,
        reason = m.unsupported;
      if (!reason)
        try {
          emitted = rustMachine(scope, m, alloc);
        } catch (error) {
          if (!(error instanceof RustUnsupported)) throw error;
          reason = error.message;
        }
      lines.push(
        ...(emitted ?? [
          `// Machine ${m.name} not emitted: ${cleanComment(reason ?? "")}`,
        ]),
        "",
      );
    }
  if (scope.usage.sleep) lines.push(...rustSleepHelper, "");
  if (scope.usage.range) lines.push(...rustRangeHelper, "");
  if (scope.usage.channel) lines.push(...rustChannelHelper, "");
  const bigints = integers || scope.usage.bigint;
  if (bigints && !integers)
    lines.splice(
      lines.indexOf(""),
      0,
      '// Add num-bigint = "0.4" to Cargo.toml for arbitrary-precision integers.',
    );
  return {
    source: lines.join("\n"),
    symbols,
    dependencies: bigints ? ["num-bigint 0.4"] : [],
    notes: [
      "Rust owns value/take parameters, borrows borrow parameters and mutably borrows borrow mut parameters; domain lifecycle rules still need implementation.",
      "Unbounded integers are never silently narrowed; a Nat parameter with a stated bound uses u64.",
      "Callables with remote or io effects are async.",
      ...(layout.recursive
        ? [
            "Recursive value storage uses Box; no allocation or construction logic is generated.",
          ]
        : []),
      contractsOnly
        ? "Implement PymthegContracts separately; regenerating this file does not rewrite implementation bodies."
        : body === "fail-fast"
          ? "Flow and rule bodies follow the design; abstract operations fail with Not implemented. Machines are a state struct with initial, enabled, step and invariant functions."
          : "Flow and rule bodies follow the design; abstract operation bodies are empty and fail return checking until implemented.",
    ],
  };
}
export function emitGo(
  doc: ContractDocument,
  body: ScaffoldBodyMode,
): Emission {
  const layout = recursiveLayout(doc, "go");
  const omitted: NonNullable<Emission["omitted"]> = [];
  const names = nameMap(doc, goReserved, (name, d) =>
      upper(implementationName(name, d)),
    ),
    alloc = allocator([...names.values(), "Result", "ResultOk", "ResultErr"]),
    symbols: Emission["symbols"] = [],
    integers = types(doc, goNat).some(hasIntegers),
    suspends = doc.declarations.some((d) =>
      d.kind === "callable"
        ? d.maySuspend
        : d.kind === "interface" || d.kind === "implementation"
          ? d.methods.some((m) => m.maySuspend)
          : false,
    );
  // A callable's own Result is the idiomatic (value, error) return, so its
  // error types implement error. Result elsewhere keeps the generic types.
  const errors = new Set<string>();
  let nestedResult = false;
  const scan = (t: ContractType, top = false) => {
    if (t.kind === "list") scan(t.element);
    if (t.kind !== "result") return;
    if (!top) nestedResult = true;
    if (t.error.kind === "named") errors.add(t.error.symbolId);
    scan(t.ok);
    scan(t.error);
  };
  for (const d of doc.declarations)
    if (d.kind === "callable") {
      scan(d.result, true);
      d.parameters.forEach((p) => scan(p.type));
    } else if (d.kind === "interface" || d.kind === "implementation")
      d.methods.forEach((m) => {
        scan(m.result, true);
        m.parameters.forEach((p) => scan(p.type));
      });
    else
      (d.kind === "record"
        ? d.fields.map((f) => f.type)
        : d.kind === "union"
          ? d.variants.flatMap((v) => (v.payload ? [v.payload] : []))
          : []
      ).forEach((t) => scan(t));
  // The current declaration's type parameter names (see typeParameterNames).
  let typeParams: ReadonlyMap<string, string> = new Map();
  const typeParameter = (name: string) => typeParams.get(name) ?? name;
  const type = (t: ContractType, owner?: string): string => {
    switch (t.kind) {
      case "primitive":
        return {
          Bool: "bool",
          Int: "*big.Int",
          Nat: "*big.Int",
          String: "string",
          Unit: "struct{}",
          Duration: "time.Duration",
        }[t.name];
      case "named":
        return (
          (layout.needsIndirection(owner, t.symbolId) ? "*" : "") +
          names.get(t.symbolId)! +
          (t.args?.length
            ? `[${t.args.map((a) => type(a, owner)).join(", ")}]`
            : "")
        );
      case "parameter":
        return typeParameter(t.name);
      case "list":
        return `[]${type(t.element)}`;
      case "map":
        return `map[${goKey(t.key)}]${type(t.value, owner)}`;
      case "set":
        return `map[${goKey(t.element)}]struct{}`;
      case "result":
        return `Result[${type(t.ok)}, ${type(t.error)}]`;
    }
  };
  // Parameters and returns of a callable or method: a context first when it
  // may suspend, and a Result becomes the idiomatic (value, error).
  const shape = (d: {
    parameters: ContractMethod["parameters"];
    result: ContractType;
    maySuspend?: boolean;
    typeParameters?: string[];
  }) => {
    // Type and value parameters share one Go namespace: a value parameter
    // never takes a type parameter's name.
    const ps = localNames(
      d.parameters.map((p) => p.name),
      new Set([
        ...goReserved,
        ...(d.maySuspend ? ["ctx"] : []),
        ...typeParams.values(),
      ]),
    );
    const params = [
        ...(d.maySuspend ? ["ctx context.Context"] : []),
        ...d.parameters.map(
          (p, i) =>
            `${ps[i]} ${p.mode === "borrow" || p.mode === "borrow mut" ? "*" : ""}${nativeNat(p, goNat) ?? type(p.type)}`,
        ),
      ].join(", "),
      r = d.result,
      returns =
        r.kind === "result"
          ? isUnit(r.ok)
            ? " error"
            : ` (${type(r.ok)}, error)`
          : isUnit(r)
            ? ""
            : " " + type(r),
      errorNote =
        r.kind === "result"
          ? [
              `Errors: ${r.error.kind === "named" ? names.get(r.error.symbolId)! : type(r.error)}`,
            ]
          : [];
    return { ps, params, returns, errorNote };
  };
  const methodName = methodNames(doc, goReserved, upper, "Value");
  const signature = (m: ContractMethod, iface: string) => {
    const { params, returns } = shape(m);
    return `${methodName(iface, m)}(${params})${returns}`;
  };
  const contractsOnly = doc.outputMode === "contracts",
    methods: string[] = [];
  const lines = [
    contractsOnly
      ? "// Generated contracts. Implement PymthegContracts separately; regenerate this file safely."
      : body === "fail-fast"
        ? "// Generated from a frozen Pymtheg specification; stubs fail until implemented."
        : "// Generated from a frozen Pymtheg specification; bodies are intentionally empty.",
    "// Nat nonnegativity, ownership, effects and lifecycle obligations require implementation.",
    ...(layout.recursive
      ? [
          "// Recursive record fields use pointers; nil validity must follow the source contract.",
        ]
      : []),
    "package contracts",
    "",
    ...(nestedResult
      ? [
          "type Result[S any, E any] interface { isResult(S, E) }",
          "type ResultOk[S any, E any] struct { Value S }",
          "type ResultErr[S any, E any] struct { Value E }",
          "func (ResultOk[S, E]) isResult(S, E) {}",
          "func (ResultErr[S, E]) isResult(S, E) {}",
          "",
        ]
      : []),
  ];
  const errorMethod = (receiver: string, text: string) =>
    `func (${receiver}) Error() string { return ${JSON.stringify(text)} }`;
  // Variant, state and field names, allocated in declaration order so that
  // bodies can refer to declarations that come later in the file.
  const variantNames = new Map<string, { name: string; type: string }[]>(),
    stateNames = new Map<string, { type: string; values: string[] }>(),
    fieldNames = new Map<string, string[]>();
  for (const d of doc.declarations) {
    const name = names.get(d.symbolId)!;
    if (d.kind === "union")
      variantNames.set(
        d.symbolId,
        d.variants.map((v) => ({
          name: v.name,
          type: alloc(name + "_" + upper(v.name)),
        })),
      );
    if (d.kind === "resource") {
      const state = alloc(name + "State");
      stateNames.set(d.symbolId, {
        type: state,
        values: d.states.map((s) => alloc(state + "_" + upper(s))),
      });
    }
    if (d.kind === "record")
      fieldNames.set(
        d.symbolId,
        localNames(
          d.fields.map((f) => f.name),
          goReserved,
          upper,
        ),
      );
  }
  const imports = new Set<string>([
    ...(suspends ? ["context"] : []),
    ...(integers ? ["math/big"] : []),
    ...(types(doc, goNat).some(hasDuration) ? ["time"] : []),
  ]);
  const callables = new Map(
    doc.declarations.flatMap((d) =>
      d.kind === "callable" ? [[d.symbolId, d] as const] : [],
    ),
  );
  const methodSymbols = methodsBySymbol(doc);
  const scope: GoScope = {
    callee: (id) => {
      const found = methodSymbols.get(id);
      if (found)
        return {
          name: methodName(found.iface, found.method),
          context: !!found.method.maySuspend,
          params: found.method.parameters.map((p) => ({
            mode: p.mode,
            rep: (nativeNat(p, goNat) as GoRep | undefined) ?? "value",
          })),
          result: found.method.result,
        };
      const d = callables.get(id);
      return d
        ? {
            name: names.get(id)!,
            context: !!d.maySuspend,
            params: d.parameters.map((p) => ({
              mode: p.mode,
              rep: (nativeNat(p, goNat) as GoRep | undefined) ?? "value",
            })),
            result: d.result,
          }
        : undefined;
    },
    type: (t) => type(t),
    variant: (unionId, name) =>
      variantNames.get(unionId)?.find((v) => v.name === name)?.type,
    variants: (unionId) => variantNames.get(unionId) ?? [],
    implementation: (type, iface) => {
      const impl = doc.declarations.some(
        (x) =>
          x.kind === "implementation" &&
          x.target === type &&
          x.interface === iface,
      );
      const target = doc.declarations.find((x) => x.symbolId === type);
      return !impl
        ? undefined
        : target?.kind === "union"
          ? target.typeParameters?.length
            ? undefined
            : "value"
          : "pointer";
    },
    field: (recordId, name) => {
      const d = doc.declarations.find((x) => x.symbolId === recordId);
      const i =
        d?.kind === "record" ? d.fields.findIndex((f) => f.name === name) : -1;
      return i < 0 ? undefined : fieldNames.get(recordId)?.[i];
    },
    reserved: new Set([
      ...goReserved,
      ...names.values(),
      "context",
      "big",
      "reflect",
      ...Object.keys(goHelpers),
    ]),
    imports,
    helpers: new Set<GoHelper>(),
  };
  for (const d of doc.declarations) {
    const name = names.get(d.symbolId)!;
    typeParams = typeParameterNames(
      "typeParameters" in d ? d.typeParameters : undefined,
      scope.reserved,
    );
    // An implementation is methods on its target, not a symbol of its own.
    if (d.kind !== "implementation")
      symbols.push({ name, symbolId: d.symbolId });
    if (!(contractsOnly && d.kind === "callable"))
      lines.push(...d.notes.map((n) => "// " + cleanComment(n)));
    switch (d.kind) {
      case "record": {
        const fields = fieldNames.get(d.symbolId)!;
        lines.push(
          `type ${name}${generics(d.typeParameters, " any", "[]", typeParameter)} struct {`,
          ...d.fields.map(
            (f, i) =>
              `    ${fields[i]} ${type(f.type, d.symbolId)} // source field: ${cleanComment(f.name)}`,
          ),
          "}",
          ...(errors.has(d.symbolId) ? [errorMethod(name, d.name)] : []),
        );
        break;
      }
      case "union": {
        const marker = "is" + name,
          params = generics(d.typeParameters, " any", "[]", typeParameter),
          applied = generics(d.typeParameters, "", "[]", typeParameter),
          error = errors.has(d.symbolId);
        // A union implementing an interface embeds it: every variant
        // provides its methods, so a value of the union is one.
        const implemented = doc.declarations.flatMap((x) =>
          x.kind === "implementation" &&
          x.target === d.symbolId &&
          !d.typeParameters?.length
            ? [names.get(x.interface)! + "; "]
            : [],
        );
        lines.push(
          `type ${name}${params} interface { ${error ? "error; " : ""}${implemented.join("")}${marker}() }`,
        );
        for (const [i, v] of d.variants.entries()) {
          const variant = variantNames.get(d.symbolId)![i]!.type;
          lines.push(
            `type ${variant}${params} struct { ${v.payload ? "Value " + type(v.payload) : ""} }`,
            `func (${variant}${applied}) ${marker}() {}`,
            ...(error
              ? [errorMethod(variant + applied, `${d.name}.${v.name}`)]
              : []),
          );
        }
        break;
      }
      case "resource": {
        const { type: state, values } = stateNames.get(d.symbolId)!;
        lines.push(
          `type ${state} string`,
          "const (",
          ...d.states.map(
            (s, i) => `    ${values[i]} ${state} = ${JSON.stringify(s)}`,
          ),
          ")",
          `type ${name} struct { State ${state} }`,
        );
        break;
      }
      case "interface":
        lines.push(
          `type ${name} interface {`,
          ...d.methods.flatMap((m) => [
            ...m.notes.map((n) => "    // " + cleanComment(n)),
            `    ${signature(m, d.symbolId)}`,
          ]),
          "}",
        );
        break;
      case "implementation": {
        const target = doc.declarations.find((x) => x.symbolId === d.target),
          iface = doc.declarations.find((x) => x.symbolId === d.interface),
          typeName = names.get(d.target)!;
        lines.push(`// ${typeName} implements ${names.get(d.interface)!}`);
        if (contractsOnly) break;
        const receivers =
          target?.kind === "union"
            ? target.typeParameters?.length
              ? null
              : variantNames.get(target.symbolId)!.map((v) => v.type)
            : [`*${typeName}`];
        if (!receivers) {
          lines.push(
            "// A generic union's variants cannot implement an interface here yet.",
          );
          break;
        }
        // Go has no default methods: an interface default is emitted too.
        const all = [
          ...d.methods,
          ...(iface?.kind === "interface"
            ? iface.methods.filter(
                (m) => !d.methods.some((own) => own.name === m.name),
              )
            : []),
        ];
        // A record's methods take a pointer receiver; a union's variants are
        // values held in the union interface, so theirs take the value.
        for (const receiver of receivers)
          for (const m of all)
            lines.push(
              `func (self ${receiver}) ${signature(m, d.interface)} {`,
              body === "fail-fast"
                ? '    panic("Not implemented")'
                : "    // Implementation intentionally left empty.",
              "}",
            );
        lines.push(
          `var _ ${names.get(d.interface)!} = (${target?.kind === "union" ? typeName : `*${typeName}`})(nil)`,
        );
        break;
      }
      case "callable": {
        const { ps, params, returns, errorNote } = shape(d);
        if (contractsOnly) {
          // Go interface methods cannot take type parameters, so the
          // interface cannot check a generic operation: it is omitted, and
          // the contracts are incomplete rather than silently assured.
          if (d.typeParameters?.length)
            omitted.push({
              name: d.name,
              reason: `Go interface methods cannot take type parameters; implement func ${name}${generics(d.typeParameters, " any", "[]", typeParameter)}(${params})${returns} separately.`,
            });
          methods.push(
            ...[...d.notes, ...errorNote].map(
              (n) => "    // " + cleanComment(n),
            ),
            d.typeParameters?.length
              ? `    // ${name} is generic; Go interface methods cannot take type parameters, so implement func ${name}${generics(d.typeParameters, " any", "[]", typeParameter)}(${params})${returns} separately.`
              : `    ${name}(${params})${returns}`,
          );
          break;
        }
        let designed: string[] | undefined;
        let skipped = d.bodyUnsupported;
        if (d.body)
          try {
            designed = goBody(
              scope,
              d.body,
              d.parameters.map((p, i) => ({
                name: p.name,
                go: ps[i]!,
                rep: (nativeNat(p, goNat) as GoRep | undefined) ?? "value",
                pointer: p.mode === "borrow" || p.mode === "borrow mut",
              })),
              !!d.maySuspend,
              d.result,
            );
          } catch (error) {
            if (!(error instanceof GoUnsupported)) throw error;
            skipped = error.message;
          }
        lines.push(
          ...errorNote.map((n) => "// " + n),
          ...(skipped
            ? ["// Design body not emitted: " + cleanComment(skipped)]
            : []),
          `func ${name}${generics(d.typeParameters, " any", "[]", typeParameter)}(${params})${returns} {`,
          ...(designed ??
            (body === "fail-fast"
              ? ['    panic("Not implemented")']
              : ["    // Implementation intentionally left empty."])),
          "}",
        );
        break;
      }
    }
    lines.push("");
  }
  if (contractsOnly)
    lines.push(
      "type PymthegContracts interface {",
      ...methods,
      "}",
      "",
      "// Required in your implementation file to check this interface:",
      "// var _ PymthegContracts = (*YourImplementation)(nil)",
      "",
    );
  else {
    for (const m of doc.machines ?? []) {
      let emitted: string[] | undefined,
        reason = m.unsupported;
      if (!reason)
        try {
          emitted = goMachine(scope, m, alloc);
        } catch (error) {
          if (!(error instanceof GoUnsupported)) throw error;
          reason = error.message;
        }
      lines.push(
        ...(emitted ?? [
          `// Machine ${m.name} not emitted: ${cleanComment(reason ?? "")}`,
        ]),
        "",
      );
    }
    for (const helper of [...scope.helpers].sort())
      lines.push(...goHelpers[helper], "");
  }
  const at = lines.indexOf("package contracts") + 2;
  lines.splice(
    at,
    0,
    ...[...imports].sort().map((i) => `import ${JSON.stringify(i)}`),
    ...(imports.size ? [""] : []),
  );
  return {
    source: lines.join("\n"),
    symbols,
    ...(omitted.length ? { omitted } : {}),
    dependencies: imports.has("math/big")
      ? ["Go standard library math/big"]
      : [],
    notes: [
      "Go has no affine ownership or immutable slices; take/borrow and nonnegativity remain documented obligations.",
      "Tagged unions use sealed interfaces and empty marker methods; no business implementation is generated.",
      "A callable's Result is returned as (value, error); its error types implement error. Callables with remote or io effects take ctx context.Context first. A Nat parameter with a stated bound uses int, int64 or uint64.",
      ...(layout.recursive
        ? [
            "Recursive records use pointers for finite layout; nil is not automatically a valid source value.",
          ]
        : []),
      contractsOnly
        ? "Implement PymthegContracts separately; regenerating this file does not rewrite implementation bodies."
        : body === "fail-fast"
          ? "Flow and rule bodies follow the design; abstract operations fail with Not implemented. Machines are a state struct with initial, enabled, step and invariant functions."
          : "Flow and rule bodies follow the design; abstract operation bodies are empty and fail return checking until implemented.",
    ],
  };
}
