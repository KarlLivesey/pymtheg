// SPDX-License-Identifier: MIT
import {
  defaultScaffoldBodyMode,
  type ScaffoldBodyMode,
  type OutputMode,
} from "../shared/outputs.js";
import { portableContractDocument } from "./portable.js";
import { composeMachine } from "../behaviour/machine-compose.js";
import { lowerMachineData } from "../behaviour/machine-data.js";
import { ExpansionError } from "../behaviour/machine-expand.js";
import { contractExpression } from "./expression.js";
import {
  BodyUnsupported,
  lowerBody,
  lowerMachine,
  type ContractBody,
  type ContractMachine,
} from "./body.js";
import {
  blockedSymbols,
  diagnosticsBySymbol,
  callable,
  resourceResult,
  type ProjectIR,
  type Type,
} from "../semantic/core.js";
import { interfaceMember } from "../semantic/core-interfaces.js";
import {
  blocks,
  nodeKey,
  type Callable,
  type Decl,
  type PassMode,
  type Stmt,
  type TypeRef,
} from "../language/ast.js";
import type { Span } from "../shared/identity.js";
export type ContractType =
  | {
      kind: "primitive";
      /** Duration: a length of time, a whole number of milliseconds. */
      name: "Bool" | "Int" | "Nat" | "String" | "Unit" | "Duration";
    }
  | { kind: "named"; symbolId: string; args?: ContractType[] }
  // A type parameter of the generic declaration that uses it.
  | { kind: "parameter"; name: string }
  | { kind: "list"; element: ContractType }
  /** Built-in Map with a scalar key. */
  | { kind: "map"; key: ContractType; value: ContractType }
  /** Built-in Set with scalar elements. */
  | { kind: "set"; element: ContractType }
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
  typeParameters?: string[];
  parameters: {
    name: string;
    mode: PassMode;
    type: ContractType;
    /** Stated `bound name <= N` of a Nat parameter, as a decimal. */
    bound?: string;
  }[];
  result: ContractType;
  maySuspend?: boolean;
  /**
   * The recursive call cycle this callable is on (the same value for every
   * member): a target whose suspending recursion needs indirection (Rust's
   * boxed future) uses it.
   */
  cycle?: string;
  /** Flow and rule bodies; abstract ops have none. */
  body?: ContractBody;
  /** Why a flow or rule body was not lowered. */
  bodyUnsupported?: string;
}
/** A member of an interface or implementation: its parameters exclude the
 * receiver, passed with `receiver` mode. `provided` marks a member with a
 * body in the design (an interface default). */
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
  /** Behavioural machines for stub output; not interface contracts. */
  machines?: ContractMachine[];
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
    machines: ContractMachine[] = [],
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
        return { kind: "primitive", name: t.name };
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
      case "map":
        return { kind: "map", key: type(t.key), value: type(t.value) };
      case "set":
        return { kind: "set", element: type(t.element) };
      case "channel":
        // The checker keeps channels inside flow bodies, never in a contract.
        throw Error("A channel type is local to a flow body");
      case "result":
        return { kind: "result", ok: type(t.ok), error: type(t.error) };
    }
  };
  const lowered = (
    d: Callable,
  ): { body?: ContractBody; bodyUnsupported?: string } => {
    try {
      const body = lowerBody(ir, d, type);
      return body ? { body } : {};
    } catch (error) {
      if (error instanceof BodyUnsupported)
        return { bodyUnsupported: error.message };
      if (String(error).includes("Unresolved"))
        return { bodyUnsupported: String(error) };
      throw error;
    }
  };
  const ref = (t: TypeRef) => {
    const resolved = ir.types.get(nodeKey(t.span));
    if (!resolved) throw Error("Unresolved type");
    return type(resolved);
  };
  // A callable suspends when it reaches remote or io, waits in a retry's
  // backoff, or calls (at any depth) a callable that does. Computed once over
  // the whole call graph, from the callables that suspend themselves back
  // along call edges to every caller: in a recursive cycle every member then
  // has the same answer, never one cached while the cycle was half walked.
  const waits = (body: Stmt[]): boolean =>
    body.some(
      (s) =>
        (s.kind === "retry" && !!s.backoff) ||
        // Branch blocks wait on each other's channels.
        (s.kind === "parallel" && s.body.some((b) => b.kind === "branch")) ||
        blocks(s).some(waits),
    );
  const suspendsItself = (d: Callable): boolean =>
    [...(ir.effects.get(d.id) ?? [])].some((effect) =>
      /^(remote|io)\./.test(effect),
    ) || waits(d.body ?? []);
  // The recursive call cycles: strongly connected components of the call
  // graph between callables, with more than one member or a call to itself.
  // Walked with an explicit stack (Tarjan's algorithm), so depth is no limit.
  let cycles: Map<string, string> | undefined;
  const cycleOf = (id: string): string | undefined => {
    if (!cycles) {
      cycles = new Map();
      const calls = new Map<string, string[]>();
      for (const e of ir.edges) {
        const to = ir.symbols.get(e.to);
        if (e.kind !== "call" || !to || !callable(to)) continue;
        calls.set(e.from, [...(calls.get(e.from) ?? []), e.to]);
      }
      const index = new Map<string, number>(),
        low = new Map<string, number>(),
        stack: string[] = [],
        onStack = new Set<string>();
      for (const start of calls.keys()) {
        if (index.has(start)) continue;
        const work: { id: string; next: number }[] = [{ id: start, next: 0 }];
        index.set(start, index.size);
        low.set(start, index.get(start)!);
        stack.push(start);
        onStack.add(start);
        while (work.length) {
          const top = work.at(-1)!;
          const out = calls.get(top.id) ?? [];
          if (top.next < out.length) {
            const to = out[top.next++]!;
            if (!index.has(to)) {
              index.set(to, index.size);
              low.set(to, index.get(to)!);
              stack.push(to);
              onStack.add(to);
              work.push({ id: to, next: 0 });
            } else if (onStack.has(to))
              low.set(top.id, Math.min(low.get(top.id)!, index.get(to)!));
            continue;
          }
          work.pop();
          const parent = work.at(-1);
          if (parent)
            low.set(parent.id, Math.min(low.get(parent.id)!, low.get(top.id)!));
          if (low.get(top.id) !== index.get(top.id)) continue;
          const members: string[] = [];
          for (let id = stack.pop()!; ; id = stack.pop()!) {
            onStack.delete(id);
            members.push(id);
            if (id === top.id) break;
          }
          if (members.length > 1 || out.includes(top.id))
            for (const id of members) cycles.set(id, top.id);
        }
      }
    }
    return cycles.get(id);
  };
  let suspending: Set<string> | undefined;
  const suspends = (d: Callable): boolean => {
    if (!suspending) {
      const callers = new Map<string, string[]>();
      for (const e of ir.edges)
        if (e.kind === "call")
          callers.set(e.to, [...(callers.get(e.to) ?? []), e.from]);
      const found = new Set<string>();
      const reached: string[] = [];
      for (const [id, symbol] of ir.symbols)
        if (callable(symbol) && suspendsItself(symbol)) {
          found.add(id);
          reached.push(id);
        }
      // A caller suspends; only a callable declaration passes it on.
      while (reached.length)
        for (const caller of callers.get(reached.pop()!) ?? []) {
          if (found.has(caller)) continue;
          found.add(caller);
          const symbol = ir.symbols.get(caller);
          if (symbol && callable(symbol)) reached.push(caller);
        }
      suspending = found;
    }
    return suspending.has(d.id) || suspendsItself(d);
  };
  const origin = (d: Decl) => ({
    symbolId: d.id,
    name: d.name,
    span: d.span,
    notes: [] as string[],
  });
  const callableContract = (d: Callable): ContractCallable & Origin => {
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
      ...(d.typeParams ? { typeParameters: d.typeParams } : {}),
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
      ...(suspends(d) ? { maySuspend: true } : {}),
      ...(cycleOf(d.id) ? { cycle: cycleOf(d.id)! } : {}),
      ...(blocked.has(d.id) ? {} : lowered(d)),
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
        ...(d.meta.creates
          ? [
              resourceResult(ir, ir.types.get(nodeKey(d.result.span)))
                ?.collection
                ? "Creates: a list of fresh owned resources; the caller settles each element"
                : "Creates: fresh owned resource",
            ]
          : []),
        ...Object.entries(d.meta.bounds).map(
          ([name, bound]) => `Bound: ${name} <= ${bound}`,
        ),
        ...d.meta.costs.map(
          (c) =>
            `${c.kind} ${c.metric} ${c.quality}: ${contractExpression(c.expr)}`,
        ),
        ...(d.meta.timeout
          ? [
              `Timeout: ${contractExpression(d.meta.timeout.expr)}, then the Timeout outcome`,
            ]
          : []),
        ...(d.meta.deadline
          ? [`Deadline: ${contractExpression(d.meta.deadline.expr)}`]
          : []),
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
      if (!recoveredFiles.has(d.span.file) && !blocked.has(d.id))
        try {
          // The machine as checking sees it: composed with the machines it
          // reaches, enum and record state lowered to scalars.
          machines.push(
            lowerMachine({
              ...lowerMachineData(ir, composeMachine(ir, d)),
              id: d.id,
            }),
          );
        } catch (error) {
          if (
            !(error instanceof BodyUnsupported) &&
            !(error instanceof ExpansionError)
          )
            throw error;
          machines.push({
            symbolId: d.id,
            name: d.name,
            unsupported: error.message,
            states: [],
            events: [],
            invariants: [],
          });
        }
      continue;
    }
    // Members are emitted inside their interface or implementation.
    if (callable(d) && d.member) continue;
    if (d.kind === "type" && d.alias) {
      omitted.push({
        name: d.name,
        reason:
          "Type alias; every use is expanded to its target type in the contracts.",
        applicability: "not-contract-material",
      });
      continue;
    }
    const headerEnd = callable(d)
      ? (d.body?.[0]?.span.start ?? d.expr?.span.start ?? d.span.end)
      : d.span.end;
    const invalidHeader = diagnostics
      .get(d.id)
      ?.some((f) => f.severity === "error" && f.span.start < headerEnd);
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
        d.kind === "type" && d.typeParams
          ? { typeParameters: d.typeParams }
          : {};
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
      else if (callable(d)) declarations.push(callableContract(d));
      else if (d.kind === "interface" || d.kind === "impl") {
        // The receiver is implicit in the design: a shared borrow of the
        // implementing value (`&self`, a pointer receiver).
        const methods = d.members.map((m): ContractMethod => {
          if (
            diagnostics
              .get(m.id)
              ?.some((f) => f.severity === "error" && f.span.start < m.span.end)
          )
            throw Error(
              `Member ${m.name} has an unresolved signature; no contract was invented.`,
            );
          if (m.typeParams?.length)
            throw Error(
              `Generic member ${m.name} is not emitted yet (Go interface methods cannot take type parameters).`,
            );
          // An implementation keeps its interface's signature, so whether
          // the method may suspend is the interface member's.
          const { maySuspend, ...own } = callableContract(m);
          const required =
            d.kind === "impl"
              ? interfaceMember(
                  ir.symbols.get(
                    (ir.types.get(nodeKey(d.interfaceSpan)) as { id?: string })
                      ?.id ?? "",
                  ),
                  m.member!.name,
                )
              : m;
          return {
            ...own,
            ...((required ? suspends(required) : maySuspend)
              ? { maySuspend: true }
              : {}),
            name: m.member!.name,
            receiver: "borrow",
            ...(m.kind === "flow" ? { provided: true as const } : {}),
          };
        });
        if (d.kind === "interface")
          declarations.push({ ...base, kind: "interface", methods });
        else {
          const iface = ir.types.get(nodeKey(d.interfaceSpan)),
            target = ir.types.get(nodeKey(d.targetSpan));
          if (iface?.kind !== "nominal" || target?.kind !== "nominal")
            throw Error("Unresolved implementation");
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
      ...(machines.length ? { machines } : {}),
      omitted,
    },
    ir.snapshot.sources.map((source) => source.file),
  );
}
