// SPDX-License-Identifier: MIT
import {
  defaultScaffoldBodyMode,
  type ScaffoldBodyMode,
  type OutputMode,
  outputTargetIds,
  outputTargets,
  type BuiltinTarget,
} from "../shared/outputs.js";
export type { BuiltinTarget } from "../shared/outputs.js";
import { contractManifest, type ContractManifest } from "./manifest.js";
import type { ProjectIR } from "../semantic/core.js";
import {
  contractDocument,
  type ContractDocument,
  type ContractMethod,
  type ContractType,
} from "./document.js";
import { emitRust, emitGo, generics, typeParameterNames } from "./targets.js";
import { portableContractDocument } from "./portable.js";
import {
  typeScriptBody,
  typeScriptHelpers,
  typeScriptMachine,
  TypeScriptUnsupported,
  type TypeScriptHelper,
  type TypeScriptScope,
} from "./typescript-body.js";

export interface Emission {
  source: string;
  symbols: { name: string; symbolId: string }[];
  notes: string[];
  dependencies: string[];
  /** Contract material this target cannot express, beyond the document's. */
  omitted?: ContractDocument["omitted"];
}
export interface Scaffold extends Omit<Emission, "symbols"> {
  symbols: (Emission["symbols"][number] & {
    span: import("../shared/identity.js").Span;
  })[];
  format: string;
  extension: string;
  snapshotId: string;
  implementation: ScaffoldBodyMode | "plugin_defined" | "declarations";
  mode?: OutputMode;
  contractManifest?: ContractManifest;
  assurance: "builtin_scaffold" | "plugin_declared";
  omitted: ContractDocument["omitted"];
}
export const builtinTargets = outputTargetIds;
/** Design text (an unknown's reason, say) for a generated comment: nothing
 * in it may end the comment. TypeScript ends a line at U+2028 and U+2029 as
 * well as CR and LF, so each becomes a space. */
export const cleanComment = (s: string) =>
  s
    .replaceAll("*/", "* /")
    .replaceAll("\r", "")
    .replace(/[\n\u0085\u2028\u2029]/g, " ");
const tsReserved = new Set(
  "string boolean bigint number symbol object any unknown never undefined Error Promise BigInt Number Array Object eval arguments await yield pymthegEqual pymthegOpen pymthegAt pymthegSlice PymthegChannel pymthegChannel pymthegChanged pymthegReady pymthegWait pymthegPut pymthegTake pymthegClose pymthegSend pymthegRecv pymthegInRange RangeError break case catch continue debugger do else finally for if in instanceof switch throw try typeof while with private protected public package implements default class function delete new return var let const export import extends interface type enum static super this void null true false Result ReadonlyArray Parameters PymthegContracts PymthegSameInputs PymthegExactInputs PymthegImplementation".split(
    " ",
  ),
);
export function nameMap(
  doc: ContractDocument,
  reserved: ReadonlySet<string>,
  transform: (
    name: string,
    declaration: ContractDocument["declarations"][number],
  ) => string = (s) => s,
) {
  const transformed = doc.declarations.map((d) => transform(d.name, d));
  const allocated = outputNames(
    doc.declarations.map((d) => d.name),
    reserved,
    (_, i) => transformed[i]!,
    "Contract",
  );
  return new Map(doc.declarations.map((d, i) => [d.symbolId, allocated[i]!]));
}
/** Allocate transformed names without stealing another declaration's exact spelling. */
export function outputNames(
  originals: string[],
  reserved: ReadonlySet<string>,
  transform: (name: string, index: number) => string = (s) => s,
  reservedSuffix = "Value",
) {
  const transformed = originals.map(transform);
  const exact = new Set(
    originals.filter(
      (name, i) => name === transformed[i] && !reserved.has(name),
    ),
  );
  const used = new Set(reserved);
  return transformed.map((baseName, i) => {
    const base = reserved.has(baseName) ? baseName + reservedSuffix : baseName;
    let name = base;
    let n = 2;
    while (used.has(name) || (exact.has(name) && originals[i] !== name))
      name = base + n++;
    used.add(name);
    return name;
  });
}
function emitTypeScript(
  doc: ContractDocument,
  body: ScaffoldBodyMode,
): Emission {
  const names = nameMap(doc, tsReserved, implementationName),
    symbols: Emission["symbols"] = [];
  // The current declaration's type parameter names (see typeParameterNames).
  let typeParams: ReadonlyMap<string, string> = new Map();
  const typeParameter = (name: string) => typeParams.get(name) ?? name,
    typeReserved = new Set([...tsReserved, ...names.values()]);
  const type = (t: ContractType): string => {
    switch (t.kind) {
      case "primitive":
        return {
          Bool: "boolean",
          Int: "bigint",
          Nat: "bigint",
          String: "string",
          Unit: "void",
          // Milliseconds, as setTimeout and Date arithmetic use.
          Duration: "number",
        }[t.name];
      case "named":
        return (
          names.get(t.symbolId)! +
          (t.args?.length ? `<${t.args.map(type).join(", ")}>` : "")
        );
      case "parameter":
        return typeParameter(t.name);
      case "list":
        return `ReadonlyArray<${type(t.element)}>`;
      case "map":
        return `ReadonlyMap<${type(t.key)}, ${type(t.value)}>`;
      case "set":
        return `ReadonlySet<${type(t.element)}>`;
      case "result":
        return `Result<${type(t.ok)}, ${type(t.error)}>`;
    }
  };
  const signature = (m: ContractMethod) => {
    const ps = outputNames(
      m.parameters.map((p) => p.name),
      tsReserved,
    );
    const result = type(m.result);
    const key = /^[A-Za-z_$][\w$]*$/.test(m.name)
      ? m.name
      : JSON.stringify(m.name);
    return `${key}(${m.parameters.map((p, i) => `${ps[i]}: ${type(p.type)}`).join(", ")}): ${m.maySuspend ? `Promise<${result}>` : result}`;
  };
  const methods: string[] = [];
  const contractsOnly = doc.outputMode === "contracts";
  const callables = new Map(
    doc.declarations.flatMap((d) =>
      d.kind === "callable" ? [[d.symbolId, d] as const] : [],
    ),
  );
  // Interface and implementation methods, called on their receiver.
  const methodsById = new Map(
    doc.declarations.flatMap((d) =>
      d.kind === "interface" || d.kind === "implementation"
        ? d.methods.map((m) => [m.symbolId, m] as const)
        : [],
    ),
  );
  const adapters = new Map(
    doc.declarations.flatMap((d) =>
      d.kind === "implementation"
        ? [[`${d.target}\u0000${d.interface}`, names.get(d.symbolId)!] as const]
        : [],
    ),
  );
  const scope: TypeScriptScope = {
    callee: (id) => {
      const d = callables.get(id),
        m = methodsById.get(id);
      return d
        ? { name: names.get(id)!, async: !!d.maySuspend }
        : m
          ? { name: m.name, async: !!m.maySuspend }
          : undefined;
    },
    adapter: (type, iface) => adapters.get(`${type}\u0000${iface}`),
    type,
    reserved: new Set([...tsReserved, ...names.values()]),
    helpers: new Set<TypeScriptHelper>(),
  };
  const lines = [
    contractsOnly
      ? "// Generated contracts. Implement PymthegContracts in a separate file; safe to regenerate this file."
      : body === "fail-fast"
        ? "// Generated from a frozen Pymtheg specification. Stubs throw until implemented."
        : "// Generated from a frozen Pymtheg specification. Empty bodies may fail return checking.",
    "// Nat is bigint; nonnegativity, effects and ownership remain obligations.",
    "",
    'export type Result<Success, Failure> = { readonly tag: "Ok"; readonly value: Success } | Failure;',
    "",
  ];
  const helpersAt = lines.length;
  for (const d of doc.declarations) {
    const name = names.get(d.symbolId)!;
    typeParams = typeParameterNames(
      "typeParameters" in d ? d.typeParameters : undefined,
      typeReserved,
    );
    symbols.push({ name, symbolId: d.symbolId });
    if (!(contractsOnly && d.kind === "callable"))
      lines.push(...d.notes.map((n) => "// " + cleanComment(n)));
    switch (d.kind) {
      case "record":
        lines.push(
          `export interface ${name}${generics(d.typeParameters, "", "<>", typeParameter)} {`,
          ...d.fields.map(
            (f) => `  readonly ${JSON.stringify(f.name)}: ${type(f.type)};`,
          ),
          "}",
        );
        break;
      case "union":
        lines.push(
          `export type ${name}${generics(d.typeParameters, "", "<>", typeParameter)} = ${d.variants.map((v) => `{ readonly tag: ${JSON.stringify(v.name)}${v.payload ? `; readonly value: ${type(v.payload)}` : ""} }`).join(" | ")};`,
        );
        break;
      case "resource":
        lines.push(
          `export interface ${name} {`,
          `  readonly resourceKind: ${JSON.stringify(d.name)};`,
          `  readonly state: ${d.states.map((s) => JSON.stringify(s)).join(" | ")};`,
          "}",
        );
        break;
      case "interface":
        lines.push(
          `export interface ${name} {`,
          ...d.methods.flatMap((m) => [
            ...m.notes.map((n) => "  // " + cleanComment(n)),
            `  ${signature(m)};`,
          ]),
          "}",
        );
        break;
      case "implementation": {
        lines.push(
          `// ${names.get(d.target)!} implements ${names.get(d.interface)!}`,
        );
        if (contractsOnly) break;
        const iface = doc.declarations.find((x) => x.symbolId === d.interface);
        const methods = [
          ...d.methods,
          ...(iface?.kind === "interface"
            ? iface.methods.filter(
                (m) => !d.methods.some((own) => own.name === m.name),
              )
            : []),
        ];
        lines.push(
          `export function ${name}(self: ${names.get(d.target)!}): ${names.get(d.interface)!} {`,
          "  void self;",
          "  return {",
          ...methods.flatMap((m) => [
            `    ${signature(m)} {`,
            body === "fail-fast"
              ? '      throw new Error("Not implemented");'
              : "      // Implementation intentionally left empty.",
            "    },",
          ]),
          "  };",
          "}",
        );
        break;
      }
      case "callable": {
        const names = outputNames(
          d.parameters.map((p) => p.name),
          tsReserved,
        );
        const ps = d.parameters.map((p, i) => `${names[i]}: ${type(p.type)}`);
        const resultType = d.maySuspend
          ? `Promise<${type(d.result)}>`
          : type(d.result);
        if (contractsOnly) {
          methods.push(
            ...d.notes.map((n) => "  // " + cleanComment(n)),
            `  ${name}${generics(d.typeParameters, "", "<>", typeParameter)}(${ps.join(", ")}): ${resultType};`,
          );
          break;
        }
        let designed: string[] | undefined;
        let skipped = d.bodyUnsupported;
        if (d.body)
          try {
            designed = typeScriptBody(
              scope,
              d.body,
              d.parameters.map((p, i) => [p.name, names[i]!]),
              !!d.maySuspend,
              d.result.kind === "primitive" && d.result.name === "Unit",
            );
          } catch (error) {
            if (!(error instanceof TypeScriptUnsupported)) throw error;
            skipped = error.message;
          }
        lines.push(
          ...(skipped
            ? ["// Design body not emitted: " + cleanComment(skipped)]
            : []),
          `export ${d.maySuspend ? "async " : ""}function ${name}${generics(d.typeParameters, "", "<>", typeParameter)}(${ps.join(", ")}): ${resultType} {`,
          ...(designed ??
            (body === "fail-fast"
              ? ['  throw new Error("Not implemented");']
              : ["  // Implementation intentionally left empty."])),
          "}",
        );
        break;
      }
    }
    lines.push("");
  }
  if (!contractsOnly) {
    const used = new Set([...tsReserved, ...names.values()]);
    const allocate = (raw: string) => {
      let name = raw;
      for (let n = 2; used.has(name); n++) name = raw + n;
      used.add(name);
      return name;
    };
    for (const m of doc.machines ?? []) {
      let emitted: string[] | undefined,
        reason = m.unsupported;
      if (!reason)
        try {
          emitted = typeScriptMachine(scope, m, allocate);
        } catch (error) {
          if (!(error instanceof TypeScriptUnsupported)) throw error;
          reason = error.message;
        }
      lines.push(
        ...(emitted ?? [
          `// Machine ${m.name} not emitted: ${cleanComment(reason ?? "")}`,
        ]),
        "",
      );
    }
    const helpers = [...scope.helpers].sort();
    if (helpers.length)
      lines.splice(
        helpersAt,
        0,
        ...helpers.flatMap((h) => [...typeScriptHelpers[h], ""]),
      );
  }
  if (contractsOnly)
    lines.push(
      "export interface PymthegContracts {",
      ...methods,
      "}",
      "",
      "// Required in the implementation file to catch added or removed inputs:",
      "// export type ContractCheck = PymthegImplementation<YourImplementation>;",
      "// A bare implements clause permits fewer parameters in TypeScript.",
      "type PymthegSameInputs<A, B> = [A] extends [B] ? [B] extends [A] ? true : false : false;",
      "type PymthegExactInputs<T extends PymthegContracts> = {",
      "  [K in keyof PymthegContracts]: PymthegSameInputs<Parameters<T[K]>, Parameters<PymthegContracts[K]>> extends true ? T[K] : never;",
      "};",
      "export type PymthegImplementation<T extends PymthegContracts & PymthegExactInputs<T>> = T;",
      "",
    );
  return {
    source: lines.join("\n").replace(/\n{3,}/g, "\n\n"),
    symbols,
    dependencies: [],
    notes: [
      contractsOnly
        ? "Implement PymthegContracts in a separate file and add export type ContractCheck = PymthegImplementation<YourImplementation> to enforce exact input lists. Regenerate this contract file after design changes."
        : body === "fail-fast"
          ? "Flow and rule bodies follow the design; abstract operations fail with Not implemented."
          : "Flow and rule bodies follow the design; abstract operation bodies are empty and may fail return checking until implemented.",
      ...(contractsOnly
        ? []
        : [
            "Machines are a state record with initial, enabled, step and invariant functions.",
          ]),
      "A checked model does not establish that handwritten code follows its contracts.",
    ],
  };
}
/** An implementation is emitted under `<Target>As<Interface>`. */
export const implementationName = (
  name: string,
  d: ContractDocument["declarations"][number],
) => {
  if (d.kind !== "implementation") return name;
  const [iface, target] = name.split(" for ");
  const local = (n = "") => n.slice(n.lastIndexOf(".") + 1);
  return `${local(target)}As${local(iface)}`;
};
export function emitDocument(
  doc: ContractDocument,
  target: BuiltinTarget = "typescript",
  body: ScaffoldBodyMode = defaultScaffoldBodyMode,
): Scaffold {
  doc = portableContractDocument(doc);
  const origins = new Map(doc.declarations.map((d) => [d.symbolId, d.span]));
  const emitters = {
    typescript: emitTypeScript,
    rust: emitRust,
    go: emitGo,
  } satisfies Record<
    BuiltinTarget,
    (document: ContractDocument, body: ScaffoldBodyMode) => Emission
  >;
  const emitted = emitters[target](doc, body);
  return {
    ...emitted,
    symbols: emitted.symbols.map((s) => ({
      ...s,
      span: origins.get(s.symbolId)!,
    })),
    format: target,
    extension: outputTargets[target].extension,
    snapshotId: doc.snapshotId,
    implementation: doc.outputMode === "contracts" ? "declarations" : body,
    mode: doc.outputMode ?? "stubs",
    contractManifest: contractManifest(doc),
    assurance: "builtin_scaffold",
    omitted: [...doc.omitted, ...(emitted.omitted ?? [])],
  };
}
export function scaffold(
  ir: ProjectIR,
  target: BuiltinTarget = "typescript",
  body: ScaffoldBodyMode = defaultScaffoldBodyMode,
  mode: OutputMode = "stubs",
): Scaffold {
  return emitDocument(
    { ...contractDocument(ir), outputMode: mode },
    target,
    body,
  );
}
