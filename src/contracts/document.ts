// SPDX-License-Identifier: MIT
import {
  defaultScaffoldBodyMode,
  type ScaffoldBodyMode,
  type OutputMode,
} from "../shared/outputs.js";
import { portableContractDocument } from "./portable.js";
import { contractExpression } from "./expression.js";
import {
  blockedSymbols,
  diagnosticsBySymbol,
  callable,
  type ProjectIR,
  type Type,
} from "../semantic/core.js";
import {
  nodeKey,
  type Callable,
  type Decl,
  type PassMode,
  type TypeRef,
} from "../language/ast.js";
import type { Span } from "../shared/identity.js";
export type ContractType =
  | { kind: "primitive"; name: "Bool" | "Int" | "Nat" | "String" | "Unit" }
  | { kind: "named"; symbolId: string; args?: ContractType[] }
  // A type parameter of the generic declaration that uses it.
  | { kind: "parameter"; name: string }
  | { kind: "list"; element: ContractType }
  | { kind: "result"; ok: ContractType; error: ContractType };
interface Origin {
  symbolId: string;
  name: string;
  span: Span;
  notes: string[];
  implementationNotes?: string[];
}
export type ContractDeclaration = Origin &
  (
    | {
        kind: "record";
        typeParameters?: string[];
        fields: { name: string; type: ContractType }[];
      }
    | {
        kind: "union";
        typeParameters?: string[];
        variants: { name: string; payload: ContractType | null }[];
      }
    | {
        kind: "resource";
        states: string[];
        initial: string;
        terminal: string[];
      }
    | ContractCallable
    | { kind: "interface"; methods: ContractMethod[] }
    | {
        kind: "implementation";
        interface: string;
        target: string;
        methods: ContractMethod[];
      }
  );
interface ContractCallable {
  kind: "callable";
  parameters: {
    name: string;
    mode: PassMode;
    type: ContractType;
    /** Stated `bound name <= N` of a Nat parameter, as a decimal. */
    bound?: string;
  }[];
  result: ContractType;
  maySuspend?: boolean;
}
/** A member of an interface or implementation: its parameters exclude the
 * receiver, passed with `receiver` mode. `provided` marks a member with a
 * body in the design (an interface default, or any implementation flow). */
export type ContractMethod = Origin &
  ContractCallable & {
    receiver: PassMode;
    provided?: true;
  };
export interface ContractDocument {
  schema: "pymtheg.contracts/v1";
  snapshotId: string;
  bodyPolicy?: ScaffoldBodyMode;
  outputMode?: OutputMode;
  sourceRoot?: string;
  declarations: ContractDeclaration[];
  omitted: ContractOmission[];
}
/**
 * Contract material the output should cover but cannot (unresolved source,
 * dependency or type, or an unsupported construct). No `applicability` field:
 * every omission without the explicit not-applicable marker below, including
 * those added by plugins or read from older documents, blocks any claim of
 * complete contracts.
 */
export interface UnresolvedContractOmission {
  name: string;
  reason: string;
  applicability?: never;
}
/**
 * A declaration that is not interface-contract material at all (a behavioural
 * machine). It is still listed so no output claims to cover it, but it does not
 * make the contracts incomplete for an implementation check.
 */
export interface NotApplicableContractOmission {
  name: string;
  reason: string;
  applicability: "not-contract-material";
}
export type ContractOmission =
  | UnresolvedContractOmission
  | NotApplicableContractOmission;
/** True only for the explicit marker; anything else is treated as unresolved. */
export const isNotContractMaterial = (
  omission: ContractOmission,
): omission is NotApplicableContractOmission =>
  omission.applicability === "not-contract-material";
/** The sole typed-IR to output boundary. No emitter makes semantic decisions. */
export function contractDocument(
  ir: ProjectIR,
  bodyPolicy: ScaffoldBodyMode = defaultScaffoldBodyMode,
): ContractDocument {
  const diagnostics = diagnosticsBySymbol(ir);
  const recoveredFiles = new Set(
    ir.snapshot.sources.filter((s) => s.recovered).map((s) => s.file),
  );
  const seenIds = new Set<string>(),
    duplicateIds = new Set<string>();
  for (const declaration of ir.declarations) {
    if (seenIds.has(declaration.id)) duplicateIds.add(declaration.id);
    seenIds.add(declaration.id);
  }
  const blocked = blockedSymbols(ir),
    declarations: ContractDeclaration[] = [],
    omitted: ContractDocument["omitted"] = [];
  for (const file of recoveredFiles)
    if (!ir.declarations.some((d) => d.span.file === file))
      omitted.push({
        name: file,
        reason: "Source could not be parsed; contract coverage is unknown.",
      });
  const type = (t: Type): ContractType => {
    switch (t.kind) {
      case "error":
        throw Error("Unresolved type");
      case "primitive":
        return t;
      case "nominal":
        if (blocked.has(t.id))
          throw Error("Referenced type or resource is unresolved");
        return t.args?.length
          ? { kind: "named", symbolId: t.id, args: t.args.map(type) }
          : { kind: "named", symbolId: t.id };
      case "param":
        return { kind: "parameter", name: t.name };
      case "list":
        return { kind: "list", element: type(t.element) };
      case "result":
        return { kind: "result", ok: type(t.ok), error: type(t.error) };
    }
  };
  const ref = (t: TypeRef) => {
    const resolved = ir.types.get(nodeKey(t.span));
    if (!resolved) throw Error("Unresolved type");
    return type(resolved);
  };
  const headerInvalid = (d: Decl) => {
    const headerEnd = callable(d)
      ? (d.body?.[0]?.span.start ?? d.expr?.span.start ?? d.span.end)
      : d.span.end;
    return diagnostics
      .get(d.id)
      ?.some((f) => f.severity === "error" && f.span.start < headerEnd);
  };
  const origin = (d: Decl) => ({
    symbolId: d.id,
    name: d.name,
    span: d.span,
    notes: [] as string[],
  });
  const callableContract = (
    d: Callable,
  ): Extract<ContractDeclaration, { kind: "callable" }> => {
    const implementationNotes = [
      `Source: ${d.name} (${d.kind})`,
      ...(blocked.has(d.id)
        ? [
            "Body or dependent implementation is incomplete; this output preserves the declared interface only.",
          ]
        : []),
      ...(diagnostics.get(d.id) ?? [])
        .filter((f) => f.code === "U001")
        .map((f) => "Open decision: " + f.message),
    ];
    return {
      ...origin(d),
      kind: "callable",
      parameters: d.params.map((p) => {
        const t = ref(p.type),
          bound = d.meta.bounds[p.name];
        return {
          name: p.name,
          mode: p.mode,
          type: t,
          ...(bound !== undefined && t.kind === "primitive" && t.name === "Nat"
            ? { bound: String(bound) }
            : {}),
        };
      }),
      result: ref(d.result),
      ...([...(ir.effects.get(d.id) ?? [])].some((effect) =>
        /^(remote|io)\./.test(effect),
      )
        ? { maySuspend: true }
        : {}),
      implementationNotes,
      notes: [
        ...implementationNotes,
        ...d.params
          .filter((p) => p.mode !== "value")
          .map(
            (p) =>
              `${p.mode} ${p.name}: ${p.mode === "take" ? "ownership is transferred" : p.mode === "borrow mut" ? "mutable borrow for this call; lifecycle state and ownership stay with the caller" : "read-only borrow for this call"}`,
          ),
        ...(d.meta.effects.length
          ? ["Effects: " + d.meta.effects.join(", ")]
          : []),
        ...(d.meta.stable ? ["Stable: declared"] : []),
        ...(d.meta.atomic ? ["Atomic: declared"] : []),
        ...(d.meta.creates ? ["Creates: fresh owned resource"] : []),
        ...Object.entries(d.meta.bounds).map(
          ([name, bound]) => `Bound: ${name} <= ${bound}`,
        ),
        ...d.meta.costs.map(
          (c) =>
            `${c.kind} ${c.metric} ${c.quality}: ${contractExpression(c.expr)}`,
        ),
        ...d.meta.requires.map((e) => "Requires: " + contractExpression(e)),
        ...d.meta.ensures.map((e) => "Ensures: " + contractExpression(e)),
        ...d.meta.settles.map(
          (s) => "Settles: " + s.param + " on " + s.outcomes.join(", "),
        ),
      ],
    };
  };
  for (const d of ir.declarations) {
    if (d.kind === "machine") {
      // In a partially parsed file the machine says nothing about which
      // contracts were lost, so coverage there stays unresolved.
      omitted.push(
        recoveredFiles.has(d.span.file)
          ? {
              name: d.name,
              reason:
                "Source could not be fully parsed; contract coverage of this file is unknown.",
            }
          : {
              name: d.name,
              reason:
                "Behavioural machines are specifications, not callable implementation contracts.",
              applicability: "not-contract-material",
            },
      );
      continue;
    }
    if (d.kind === "type" && d.alias) {
      omitted.push({
        name: d.name,
        reason:
          "Type alias; every use is expanded to its target type in the contracts.",
        applicability: "not-contract-material",
      });
      continue;
    }
    // Members are emitted inside their interface or implementation.
    if (callable(d) && d.member) continue;
    const invalidHeader = headerInvalid(d);
    if (
      recoveredFiles.has(d.span.file) ||
      duplicateIds.has(d.id) ||
      (!callable(d) && blocked.has(d.id)) ||
      (callable(d) && invalidHeader)
    ) {
      omitted.push({
        name: d.name,
        reason: "Unresolved source or dependency; no contract was invented.",
      });
      continue;
    }
    try {
      const base = {
        symbolId: d.id,
        name: d.name,
        span: d.span,
        notes: [] as string[],
      };
      const generic =
        d.kind === "type" && d.params ? { typeParameters: d.params } : {};
      if (d.kind === "type")
        declarations.push(
          d.fields !== null
            ? {
                ...base,
                ...generic,
                kind: "record",
                fields: d.fields.map((f) => ({
                  name: f.name,
                  type: ref(f.type),
                })),
              }
            : {
                ...base,
                ...generic,
                kind: "union",
                variants: d.variants.map((v) => ({
                  name: v.name,
                  payload: v.payload ? ref(v.payload) : null,
                })),
              },
        );
      else if (d.kind === "resource")
        declarations.push({
          ...base,
          kind: "resource",
          states: d.states,
          initial: d.initial,
          terminal: d.terminal,
          notes: [
            "Owned resource; transitions and cleanup remain implementation obligations.",
            ...d.transitions.map(
              (t) => `Allowed transition: ${t.from} -> ${t.to}`,
            ),
          ],
        });
      else if (callable(d) && !d.member) declarations.push(callableContract(d));
      else if (d.kind === "interface" || d.kind === "impl") {
        const methods = ir.declarations
          .filter(
            (m): m is Callable =>
              callable(m) && m.member === d.name && m.span.file === d.span.file,
          )
          .map((m): ContractMethod => {
            if (headerInvalid(m))
              throw Error(
                `Member ${m.name} has an unresolved signature; no contract was invented.`,
              );
            const c = callableContract(m);
            return {
              ...c,
              name: m.name.slice(m.name.lastIndexOf(".") + 1),
              parameters: c.parameters.slice(1),
              receiver: c.parameters[0]?.mode ?? "value",
              ...(m.kind === "op" ? {} : { provided: true as const }),
            };
          });
        if (d.kind === "interface")
          declarations.push({ ...base, kind: "interface", methods });
        else {
          const iface = ir.types.get(nodeKey(d.interface.span)),
            target = ir.types.get(nodeKey(d.target.span));
          if (iface?.kind !== "nominal" || target?.kind !== "nominal")
            throw Error("Unresolved implementation");
          if (target.args?.length)
            throw Error(
              "Implementations for generic type instances are not emitted yet.",
            );
          declarations.push({
            ...base,
            kind: "implementation",
            interface: iface.id,
            target: target.id,
            methods,
          });
        }
      }
    } catch (error) {
      omitted.push({ name: d.name, reason: String(error) });
    }
  }
  return portableContractDocument(
    {
      schema: "pymtheg.contracts/v1",
      snapshotId: ir.snapshot.id,
      ...(ir.snapshot.root ? { sourceRoot: ir.snapshot.root } : {}),
      bodyPolicy,
      declarations,
      omitted,
    },
    ir.snapshot.sources.map((source) => source.file),
  );
}
