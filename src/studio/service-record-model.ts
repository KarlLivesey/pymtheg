// SPDX-License-Identifier: MIT
/** A checkable model of one imported catalogue function and the functions it
 * calls: the record's structured facts as design-language source, for the
 * normal checker.
 *
 * Each callee is an abstract `op` with the catalogue's argument and result
 * types; the chosen record is a `flow` that calls them in edge order. Only
 * structure is read, never prose:
 *  - a type a signature names is the one the index resolved for it in that
 *    record's own catalogue, declared as a record whose fields are not
 *    modelled (one declaration per type; two types of one name are declared
 *    apart), even when it has a built-in's name; a built-in type name
 *    is used as it is only when no catalogue defines a type of that name;
 *  - an argument is bound when the edge's `bindings` names, for it, one of
 *    the flow's parameters or an earlier callee (whose result it then is);
 *  - anything else (free text, a field path, a missing binding, a callee
 *    with no definition in the revision, an edge or function field the
 *    model does not express, a type modifier such as `optional`) is written
 *    as `unknown "…"` (a type as a placeholder), which the checker reports as an
 *    unknown decision, and is listed in `unresolved`. Nothing is guessed.
 * The source names the record it came from; it is returned, never saved. */
import { parseArchitectureJson } from "../architecture/json.js";
import type {
  ArchitectureEntity,
  ArchitectureIndex,
} from "../architecture/schema.js";
import {
  readStoreDocument,
  readStoreViewAsync,
  type ArchitectureStore,
} from "../architecture/store.js";
import type { ArchitectureView } from "../architecture/view.js";
import { StudioError } from "./errors.js";
import { builtinTypeNames, primitiveTypeNames } from "../semantic/core.js";
import * as architectureAccess from "./service-architecture-access.js";
import type { ArchitectureAccess } from "./service-architecture-access.js";

/** The language's own type names (`semantic/core.ts`): scalars are used as
 * they are; no other built-in name is ever declared. */
const primitive = new Set<string>(primitiveTypeNames);
const builtin = new Set(builtinTypeNames);
/** Words the design language reserves; a name that is one gets a `_`. */
const reserved = new Set([
  "import",
  "type",
  "resource",
  "op",
  "rule",
  "flow",
  "machine",
  "interface",
  "impl",
  "let",
  "mut",
  "call",
  "as",
  "if",
  "else",
  "match",
  "for",
  "in",
  "retry",
  "on",
  "parallel",
  "while",
  "bound",
  "return",
  "propagate",
  "assert",
  "own",
  "move",
  "transition",
  "unknown",
  "true",
  "false",
  "unit",
  "take",
  "borrow",
  "effects",
  "cost",
  "requires",
  "ensures",
  "state",
  "event",
  "invariant",
]);
/** Edge fields the model expresses; any other is listed as not modelled. */
const modelledEdgeFields = new Set(["callee", "kind", "order", "bindings"]);
/** Function fields the model expresses, or that carry no semantics: its
 * identity, a status claim and prose. Any other retained field (declared
 * errors, idempotency, …) is listed as not modelled. */
const modelledFunctionFields = new Set([
  "id",
  "name",
  "owner",
  "symbol",
  "status",
  "description",
  "args",
  "returns",
  "edges",
  "calls",
]);
/** Fields of a type object (`{ "type": "Request" }`) the model expresses:
 * the type and prose. Another (`optional`, `nullable`, …) changes the
 * values, so the type is withheld. */
const modelledTypeFields = new Set(["type", "description"]);

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const identifier = (text: string) => {
  const name = text.replace(/[^A-Za-z0-9_]/g, "_").replace(/^(?=\d)/, "_");
  return reserved.has(name) ? name + "_" : name;
};
const quoted = (text: string) => JSON.stringify(text);
/** A one-line comment holding catalogue text (IDs, names, paths). A `//`
 * comment ends at a line break (language/lexer.ts), so every control
 * character, line or paragraph separator and backslash is escaped: no
 * catalogue text can end the comment and become source. */
const comment = (text: string) =>
  "// " +
  Array.from(text, (c) => {
    const code = c.charCodeAt(0);
    return c === "\\" ||
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029
      ? "\\u" + code.toString(16).padStart(4, "0")
      : c;
  }).join("");
/** A name not yet taken in `scope`, taken now: the first of `bases` (as an
 * identifier) that is free, else the last with `_2`, `_3`, … Allocation
 * follows the catalogue's order, so the names are deterministic. */
const allocate = (scope: Set<string>, ...bases: string[]) => {
  const names = bases.map(identifier);
  let name = names.find((n) => !scope.has(n));
  for (let n = 2; name === undefined; n++)
    if (!scope.has(`${names.at(-1)}_${n}`)) name = `${names.at(-1)}_${n}`;
  scope.add(name);
  return name;
};

export interface RecordModel {
  revision: string;
  record: string;
  document: string;
  /** Design-language source, not saved: check it with check_design buffers. */
  source: string;
  /** Records the model includes: the chosen one and the ones it calls. */
  records: { id: string; name: string; as: string }[];
  /** What the model withholds, each as an `unknown` in the source. */
  unresolved: { where: string; what: string }[];
  /** Each call edge of the record, in step order, as the model expresses it. */
  steps: ModelStep[];
  /** The record's result type, and why no step is known to produce it
   * (absent for Unit). */
  returns: { type: string; unresolved?: string };
}
/** One call edge of the modelled record. */
export interface ModelStep {
  step: number;
  /** The callee's record ID, or `unresolved:<name>`. */
  to: string;
  callee: string;
  kind: string;
  /** Why no call was modelled for this edge (no definition, not a call). */
  unresolved?: string;
  /** The callee's parameters, then any binding for no parameter. A bound
   * argument has its offsets in `source`; an unbound one its reason. */
  arguments: {
    parameter: string;
    bound: string | null;
    /** The parameter's type and the bound value's, as the model names
     * them, and where the value comes from: a parameter of the record or
     * an earlier step's result. */
    type?: string;
    value?: {
      type: string;
      from: { parameter: string } | { step: number };
    };
    span?: { start: number; end: number };
    reason?: string;
  }[];
}

/** What every model of one revision reads, read once: the index, its
 * records by ID, call edges by caller, types by name, the `uses-type`
 * resolutions and each catalogue document parsed once. Models of many
 * records (the contracts section's page) share one. */
export interface ModelContext {
  store: ArchitectureStore;
  index: ArchitectureView;
  /** A record by ID (the last of an ID listed more than once, as a map of
   * the index keeps). */
  entities: { get(id: string): ArchitectureEntity | undefined };
  /** Each record's own call list (`edges` or `calls`), in step order. */
  calls: Map<string, ArchitectureIndex["edges"]>;
  typesByKey: Map<string, ArchitectureEntity[]>;
  /** The type each signature names, as the index resolved it in the
   * document of the record that owns the signature: its `uses-type` edges,
   * by owner, field (`args` or `returns`) and name. */
  typeUses: Map<string, string>;
  /** Each document's parsed JSON (null when it is not JSON). */
  parsed: Map<string, unknown>;
  /** The catalogue functions with call edges, once the contracts section
   * has listed them. */
  callers?: ArchitectureEntity[];
}

/** The last context read from each store: a revision's content never
 * changes, so the next page of the same revision reads none of it again. */
const lastContext = new WeakMap<ArchitectureStore, ModelContext>();

export async function modelContext(
  architecture: ArchitectureAccess,
  revision: string,
): Promise<ModelContext> {
  const store = await architectureAccess.open(architecture);
  const last = store && lastContext.get(store);
  if (last && last.index.id === revision) return last;
  const index = store ? await readStoreViewAsync(store, revision) : undefined;
  if (!store || !index)
    throw new StudioError(404, "Architecture revision not found");
  const calls = new Map<string, ArchitectureIndex["edges"]>(),
    typesByKey = new Map<string, ArchitectureEntity[]>(),
    typeUses = new Map<string, string>();
  const add = <T>(map: Map<string, T[]>, key: string, item: T) => {
    const list = map.get(key);
    if (list) list.push(item);
    else map.set(key, [item]);
  };
  for (const e of index.edges())
    if (e.pointer[2] === "edges" || e.pointer[2] === "calls")
      add(calls, e.from, e);
    else if (e.kind === "uses-type")
      typeUses.set(JSON.stringify([e.from, e.pointer[2], e.targetName]), e.to);
  for (const edges of calls.values()) edges.sort((a, b) => a.order - b.order);
  for (const e of index.entities())
    if (e.kind === "type") add(typesByKey, e.key, e);
  const context: ModelContext = {
    store,
    index,
    entities: { get: (id) => index.withId(id).at(-1) },
    calls,
    typesByKey,
    typeUses,
    parsed: new Map(),
  };
  lastContext.set(store, context);
  return context;
}

export async function recordModel(
  architecture: ArchitectureAccess,
  revision: string,
  id: string,
): Promise<RecordModel> {
  return recordModelIn(await modelContext(architecture, revision), id);
}

/** One record's model, from a revision's context. */
export function recordModelIn(context: ModelContext, id: string): RecordModel {
  const { store, index, entities, typeUses } = context,
    revision = index.id;
  const entity = entities.get(id);
  if (!entity) throw new StudioError(404, "Architecture record not found");
  // Only an imported catalogue's function: the index records one at
  // `["functions", i]` of its document (model-catalogue.ts). Source contracts
  // and planning records are indexed elsewhere and are not modelled here.
  const [field, at] = entity.pointer;
  if (
    entity.kind !== "function" ||
    entity.pointer.length !== 2 ||
    field !== "functions" ||
    typeof at !== "number"
  ) {
    let schema: unknown;
    try {
      const parsed = JSON.parse(
        readStoreDocument(store, revision, entity.document).text,
      ) as unknown;
      schema = object(parsed) ? parsed.schema : undefined;
    } catch {
      schema = undefined;
    }
    throw new StudioError(
      400,
      `${id} is not a function record of an imported catalogue; the model section makes a model from one of those (an entry of a catalogue document's functions).` +
        (schema === "pymtheg.source-contracts/v1"
          ? ` It is a source contract from ${entity.document}: its design source is already a model; check it with check_design.`
          : ` It is a ${entity.kind} record in ${entity.document}.`),
    );
  }
  const data = (e: ArchitectureEntity): Record<string, unknown> => {
    let value = context.parsed.get(e.document);
    if (value === undefined) {
      const document = readStoreDocument(store, revision, e.document);
      value = document.path.toLowerCase().endsWith(".json")
        ? parseArchitectureJson(document.text).value
        : null;
      context.parsed.set(e.document, value);
    }
    for (const part of e.pointer)
      value =
        Array.isArray(value) && typeof part === "number"
          ? value[part]
          : object(value) && Object.hasOwn(value, part)
            ? value[part]
            : undefined;
    return object(value) ? value : {};
  };
  const unresolved: RecordModel["unresolved"] = [];
  /** Each placeholder type's name, with why its type is withheld: a value
   * of one is never compared, even with the same placeholder. */
  const withheld = new Map<string, string>();
  /** Declarations by name, and the name each type (by entity ID, or a
   * placeholder's key) is declared under: two catalogues' types that share a
   * name are declared apart. */
  const declared = new Map<string, string>();
  const declaredAs = new Map<string, string>();
  /** One scope for every top-level name: types, ops and the flow (and the
   * built-in type names, which none may take). */
  const topLevel = new Set<string>(builtinTypeNames);
  const declare = (
    key: string,
    base: string,
    text: (name: string) => string,
  ) => {
    let name = declaredAs.get(key);
    if (name) return name;
    name = allocate(topLevel, base, `${base}_${key}`);
    declaredAs.set(key, name);
    declared.set(name, text(name));
    return name;
  };
  const withhold = (what: string, name: string) => {
    if (!withheld.has(name)) withheld.set(name, what);
    return name;
  };
  /** A type as the design language names it, declared once when needed. */
  const typeOf = (
    raw: unknown,
    where: string,
    owner: ArchitectureEntity,
    field: "args" | "returns",
  ): string => {
    const named =
      typeof raw === "string"
        ? raw
        : object(raw) && typeof raw.type === "string"
          ? raw.type
          : undefined;
    if (raw === undefined) return "Unit";
    const shape = object(raw)
      ? Object.keys(raw).filter((key) => !modelledTypeFields.has(key))
      : [];
    if (shape.length) {
      const what = `type ${JSON.stringify(raw)}: ${shape.join(", ")} not modelled`;
      unresolved.push({ where, what });
      return withhold(
        what,
        declare(
          `not-modelled:${where}`,
          `Unresolved_${where}`,
          (name) => `${comment(`${what}.`)}\ntype ${name} = {};`,
        ),
      );
    }
    const name =
      named !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(named)
        ? named
        : undefined;
    // A catalogue's own type comes first, even under a built-in's name (a
    // nominal `Duration`) or as written in the catalogue's language (a Rust
    // path `crate::Receipt`): the type the index resolved that spelling to
    // is declared, under its own name, never read as a built-in.
    const to =
      named === undefined
        ? undefined
        : typeUses.get(JSON.stringify([owner.id, field, named]));
    const type = to === undefined ? undefined : entities.get(to);
    if (named !== undefined && type)
      return declare(
        type.id,
        type.key,
        (as) =>
          `${comment(`${named}: ${type.id} in ${type.document}; its fields are not modelled.`)}\ntype ${as} = {};`,
      );
    const definedIn =
      name === undefined
        ? []
        : (context.typesByKey.get(name) ?? [])
            .filter(
              (e) =>
                // A built-in's name is a catalogue type only in its own
                // document (model-type-references.ts).
                !builtin.has(name) || e.document === owner.document,
            )
            .map((e) => e.document)
            .sort();
    // The built-in, when no catalogue defines a type of that name.
    if (name !== undefined && primitive.has(name) && !definedIn.length)
      return name;
    if (name !== undefined && (!builtin.has(name) || definedIn.length)) {
      const what = definedIn.length
        ? `type ${name} does not resolve to one definition from ${owner.document}: defined in ${definedIn.join(", ")}`
        : `type ${name} is not defined in any catalogue in this revision`;
      unresolved.push({ where, what });
      return withhold(
        what,
        declare(
          `unresolved:${name}`,
          name,
          (as) => `${comment(`${what}.`)}\ntype ${as} = {};`,
        ),
      );
    }
    const what = `type is not a type name: ${JSON.stringify(raw)}`;
    unresolved.push({ where, what });
    return withhold(
      what,
      declare(
        `not-a-name:${where}`,
        `Unresolved_${where}`,
        (name) =>
          `${comment(`The catalogue's type for ${where} is not a type name.`)}\ntype ${name} = {};`,
      ),
    );
  };
  /** A signature's parameters, named in `scope` in argument order (two
   * argument names may make one identifier); `name` is the catalogue's. */
  const params = (
    fn: Record<string, unknown>,
    where: string,
    owner: ArchitectureEntity,
    scope = new Set<string>(),
  ) =>
    object(fn.args)
      ? Object.entries(fn.args).map(([name, type]) => ({
          name,
          as: allocate(scope, name),
          type: typeOf(type, `${where}.${name}`, owner, "args"),
        }))
      : [];

  const records: RecordModel["records"] = [];
  const named = new Map<string, string>();
  const nameFor = (e: ArchitectureEntity) => {
    let name = named.get(e.id);
    if (!name) {
      name = allocate(topLevel, e.key, e.id);
      named.set(e.id, name);
      records.push({ id: e.id, name: e.key, as: name });
    }
    return name;
  };
  const self = data(entity);
  const flowName = nameFor(entity);
  /** The flow's values: its parameters, then its step results. */
  const values = new Set<string>();
  const flowParams = params(self, flowName, entity, values);
  const flowResult = typeOf(
    self.returns,
    `${flowName}.returns`,
    entity,
    "returns",
  );
  // The steps: the record's own call list (`edges` or `calls`), not the
  // type references its arguments and result make.
  const edges = context.calls.get(entity.id) ?? [];
  const rawEdges: unknown[] = Array.isArray(self.edges)
    ? (self.edges as unknown[])
    : [];
  /** A step's own raw edge, by the index its pointer names (never by its
   * callee: a record may call one operation twice). A `calls` entry is a
   * bare name and has no bindings. */
  const rawEdgeOf = (edge: (typeof edges)[number]) => {
    if (edge.pointer[2] === "calls") return { found: true, raw: undefined };
    const at = edge.pointer[3];
    const raw = typeof at === "number" ? rawEdges[at] : undefined;
    return object(raw) && raw.callee === edge.targetName
      ? { found: true, raw }
      : { found: false, raw: undefined };
  };
  const ops: string[] = [];
  /** The op a record calling itself calls. */
  let selfOp: string | undefined;
  /** Each callee's parameters by entity ID: its op is declared once, however
   * often the record calls it. */
  const opParams = new Map<string, ReturnType<typeof params>>();
  const body: string[] = [];
  /** Earlier callees by catalogue id and name: their result variables, or
   * null when the record calls that callee more than once (ambiguous). */
  type Value = { as: string; type: string; step: number };
  const results = new Map<string, Value | null>();
  const remember = (name: string, value: Value) =>
    results.set(name, results.has(name) ? null : value);
  /** Each op's result type, by callee entity ID. */
  const opResults = new Map<string, string>();
  // The index reads a record's `edges`, or its `calls` when it has none.
  if (Array.isArray(self.edges) && Array.isArray(self.calls)) {
    const text = `calls ${JSON.stringify(self.calls)}: listed alongside edges; only edges are read`;
    unresolved.push({ where: flowName, what: text });
    body.push(`  unknown ${quoted(text)};`);
  }
  /** A function's retained fields the model does not express, each an
   * unknown in the flow. */
  const unmodelledFields = (
    fn: Record<string, unknown>,
    who: string,
    where: string,
  ) => {
    for (const field of Object.keys(fn))
      if (!modelledFunctionFields.has(field)) {
        const text = `${who} ${field}: ${JSON.stringify(fn[field])} is not modelled`;
        unresolved.push({ where, what: text });
        body.push(`  unknown ${quoted(text)};`);
      }
  };
  unmodelledFields(self, entity.key, flowName);
  // An edge the index cannot read (not an object naming its callee) makes
  // no step: it is named where the record lists it, never dropped.
  rawEdges.forEach((raw, at) => {
    if (!object(raw) || typeof raw.callee !== "string") {
      const text = `edges[${at}] ${JSON.stringify(raw)}: not an edge naming its callee; not modelled`;
      unresolved.push({ where: flowName, what: text });
      body.push(`  unknown ${quoted(text)};`);
    }
  });
  const steps: ModelStep[] = [];
  /** Each modelled call's source line (unique: its result variable is),
   * and its arguments' texts. */
  const callLines = new Map<ModelStep, { line: string; args: string[] }>();
  edges.forEach((edge, n) => {
    const target = edge.unresolved ? undefined : entities.get(edge.to);
    const { found, raw } = rawEdgeOf(edge);
    const step: ModelStep = {
      step: n + 1,
      to: edge.to,
      callee: edge.targetName,
      kind: edge.kind,
      arguments: [],
    };
    steps.push(step);
    for (const field of Object.keys(raw ?? {}))
      if (!modelledEdgeFields.has(field)) {
        const text = `${edge.targetName} ${field}: ${JSON.stringify(raw![field])} is not modelled`;
        unresolved.push({ where: `${flowName} step ${n + 1}`, what: text });
        body.push(`  unknown ${quoted(text)};`);
      }
    if (!target) {
      const text = `${edge.targetName}: no definition in this revision (removed or skipped)`;
      unresolved.push({ where: `${flowName} step ${n + 1}`, what: text });
      body.push(`  unknown ${quoted(text)};`);
      step.unresolved = text;
      return;
    }
    if (edge.kind !== "call") {
      const text = `${edge.kind} ${edge.targetName}: not a call; not modelled`;
      unresolved.push({ where: `${flowName} step ${n + 1}`, what: text });
      body.push(`  unknown ${quoted(text)};`);
      step.unresolved = text;
      return;
    }
    // A record that calls itself calls an op of its own name: the flow's
    // name is the flow's.
    const callee =
      target.id === entity.id
        ? (selfOp ??= allocate(topLevel, `${flowName}_op`))
        : nameFor(target);
    const calleeData = data(target);
    unmodelledFields(calleeData, target.key, `${flowName} step ${n + 1}`);
    let calleeParams = opParams.get(target.id);
    if (!calleeParams) {
      calleeParams = params(calleeData, callee, target);
      opParams.set(target.id, calleeParams);
      const returns = typeOf(
        calleeData.returns,
        `${callee}.returns`,
        target,
        "returns",
      );
      opResults.set(target.id, returns);
      ops.push(
        `${comment(`${target.id} (${target.key}) in ${target.document}`)}\nop ${callee}(${calleeParams.map((p) => `${p.as}: ${p.type}`).join(", ")}) -> ${returns};`,
      );
    }
    const bindings = object(raw?.bindings) ? raw.bindings : {};
    /** A binding names one flow parameter or one earlier call's result
     * (both looked up together); anything else is withheld. */
    const bind = (p: { name: string; type: string }, bound: unknown) => {
      if (!found)
        return `${p.name}: this step's edge in the record cannot be read; its bindings are withheld`;
      if (bound === undefined) return `${p.name}: no binding`;
      if (typeof bound !== "string")
        return `${p.name}: ${JSON.stringify(bound)}`;
      const param = flowParams.find((f) => f.name === bound);
      const result = results.get(bound);
      if (param && result !== undefined)
        return `${p.name}: ${bound} is ambiguous: both a parameter and an earlier call's result`;
      if (result === null)
        return `${p.name}: ${bound} is called more than once before this step`;
      const value = param
        ? { as: param.as, type: param.type, from: { parameter: param.name } }
        : result
          ? { as: result.as, type: result.type, from: { step: result.step } }
          : undefined;
      if (!value) return `${p.name}: ${bound}`;
      // A withheld type on either side is never compared.
      const why = withheld.get(p.type) ?? withheld.get(value.type);
      return why ? `${p.name}: its type is withheld: ${why}` : value;
    };
    const args = calleeParams.map((p) => {
      const bound = bind(p, bindings[p.name]);
      if (typeof bound !== "string") {
        step.arguments.push({
          parameter: p.name,
          bound: bindings[p.name] as string,
          type: p.type,
          value: { type: bound.type, from: bound.from },
        });
        return bound.as;
      }
      unresolved.push({ where: `${flowName} → ${callee}`, what: bound });
      step.arguments.push({
        parameter: p.name,
        bound: null,
        type: p.type,
        reason: bound,
      });
      return `unknown ${quoted(bound)}`;
    });
    // A binding for no parameter of the callee is a fact the model drops.
    for (const key of Object.keys(bindings))
      if (!calleeParams.some((p) => p.name === key)) {
        const text = `${key}: bound, but ${target.key} has no parameter of that name`;
        unresolved.push({ where: `${flowName} step ${n + 1}`, what: text });
        body.push(`  unknown ${quoted(text)};`);
        step.arguments.push({ parameter: key, bound: null, reason: text });
      }
    const variable = allocate(values, `step${n + 1}`);
    const line = `  call ${callee}(${args.join(", ")}) as ${variable};`;
    callLines.set(step, { line, args });
    body.push(line);
    const value = {
      as: variable,
      type: opResults.get(target.id)!,
      step: n + 1,
    };
    remember(edge.targetName, value);
    if (target.key !== edge.targetName) remember(target.key, value);
  });
  const returns: RecordModel["returns"] = { type: flowResult };
  if (flowResult === "Unit") body.push("  return unit;");
  else {
    const text = `${flowName} returns ${String(self.returns)}: the catalogue does not say which step produces it`;
    returns.unresolved = text;
    unresolved.push({ where: `${flowName}.returns`, what: text });
    body.push(`  return unknown ${quoted(text)};`);
  }
  const source = [
    comment(
      `A model of architecture record ${entity.id} (${entity.key}) in ${entity.document}, revision ${index.id}.`,
    ),
    "// Generated from the catalogue's structure; every unknown is a fact the catalogue does not give.",
    "",
    ...declared.values(),
    "",
    ...ops,
    "",
    comment(`${entity.id} (${entity.key})`),
    `flow ${flowName}(${flowParams.map((p) => `${p.as}: ${p.type}`).join(", ")}) -> ${flowResult} {`,
    ...body,
    "}",
    "",
  ].join("\n");
  // A bound argument's offsets in the source, for findings to name it.
  // The callee's parameters come first in a step's arguments, in order.
  for (const [step, { line, args }] of callLines) {
    let from = source.indexOf(`\n${line}\n`) + 1 + line.indexOf("(") + 1;
    args.forEach((text, i) => {
      if (step.arguments[i]?.bound !== null)
        step.arguments[i]!.span = { start: from, end: from + text.length };
      from += text.length + 2;
    });
  }
  return {
    revision: index.id,
    record: entity.id,
    document: entity.document,
    source,
    records,
    unresolved,
    steps,
    returns,
  };
}
