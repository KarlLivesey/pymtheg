// SPDX-License-Identifier: MIT
/** A checkable model of one imported catalogue function and the functions it
 * calls: the record's structured facts as design-language source, for the
 * normal checker.
 *
 * Each callee is an abstract `op` with the catalogue's argument and result
 * types; the chosen record is a `flow` that calls them in edge order. Only
 * structure is read, never prose:
 *  - a type named by the catalogue is declared as a record whose fields the
 *    catalogue does not give; a built-in type name is used as it is;
 *  - an argument is bound when the edge's `bindings` names, for it, one of
 *    the flow's parameters or an earlier callee (whose result it then is);
 *  - anything else (free text, a field path, a missing binding, a callee
 *    with no definition in the revision, an edge field the model does not
 *    express) is written as `unknown "…"`, which the checker reports as an
 *    unknown decision, and is listed in `unresolved`. Nothing is guessed.
 * The source names the record it came from; it is returned, never saved. */
import { architectureDetail } from "../architecture/model.js";
import type {
  ArchitectureDocument,
  ArchitectureEntity,
} from "../architecture/schema.js";
import {
  readStoreDocument,
  readStoreIndexAsync,
} from "../architecture/store.js";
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

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const identifier = (text: string) => {
  const name = text.replace(/[^A-Za-z0-9_]/g, "_").replace(/^(?=\d)/, "_");
  return reserved.has(name) ? name + "_" : name;
};
const quoted = (text: string) => JSON.stringify(text);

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
}

export async function recordModel(
  architecture: ArchitectureAccess,
  revision: string,
  id: string,
): Promise<RecordModel> {
  const store = await architectureAccess.open(architecture),
    index = store ? await readStoreIndexAsync(store, revision) : undefined;
  if (!store || !index)
    throw new StudioError(404, "Architecture revision not found");
  const entity = index.entities.find((e) => e.id === id);
  if (!entity) throw new StudioError(404, "Architecture record not found");
  if (entity.kind !== "function")
    throw new StudioError(
      400,
      `${id} is a ${entity.kind}; a model is made from a catalogue function record.`,
    );
  const documents = new Map<string, ArchitectureDocument>();
  const data = (e: ArchitectureEntity): Record<string, unknown> => {
    let document = documents.get(e.document);
    if (!document) {
      document = readStoreDocument(store, revision, e.document);
      documents.set(e.document, document);
    }
    const value = architectureDetail(document, e.pointer);
    return object(value) ? value : {};
  };
  const catalogueTypes = (() => {
    const document = readStoreDocument(store, revision, entity.document);
    try {
      const parsed = JSON.parse(document.text) as unknown;
      return object(parsed) && object(parsed.types)
        ? new Set(Object.keys(parsed.types))
        : new Set<string>();
    } catch {
      return new Set<string>();
    }
  })();
  const unresolved: RecordModel["unresolved"] = [];
  const declared = new Map<string, string>();
  /** A type as the design language names it, declared once when needed. */
  const typeOf = (raw: unknown, where: string): string => {
    const named =
      typeof raw === "string"
        ? raw
        : object(raw) && typeof raw.type === "string"
          ? raw.type
          : undefined;
    if (raw === undefined) return "Unit";
    if (named !== undefined && primitive.has(named)) return named;
    if (
      named !== undefined &&
      !builtin.has(named) &&
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(named)
    ) {
      const name = identifier(named);
      if (!declared.has(name)) {
        declared.set(
          name,
          catalogueTypes.has(named)
            ? `// ${named}: a catalogue type; its fields are not in the catalogue.\ntype ${name} = {};`
            : `// ${named}: not defined in the catalogue.\ntype ${name} = {};`,
        );
        if (!catalogueTypes.has(named))
          unresolved.push({
            where,
            what: `type ${named} is not defined in the catalogue`,
          });
      }
      return name;
    }
    const name = identifier(`Unresolved_${where}`);
    declared.set(
      name,
      `// The catalogue's type for ${where} is not a type name.\ntype ${name} = {};`,
    );
    unresolved.push({
      where,
      what: `type is not a type name: ${JSON.stringify(raw)}`,
    });
    return name;
  };
  const params = (fn: Record<string, unknown>, where: string) =>
    object(fn.args)
      ? Object.entries(fn.args).map(([name, type]) => ({
          name,
          as: identifier(name),
          type: typeOf(type, `${where}.${name}`),
        }))
      : [];

  const records: RecordModel["records"] = [];
  const named = new Map<string, string>();
  const nameFor = (e: ArchitectureEntity) => {
    let name = named.get(e.id);
    if (!name) {
      const base = identifier(e.key);
      name = [...named.values()].includes(base) ? identifier(e.id) : base;
      named.set(e.id, name);
      records.push({ id: e.id, name: e.key, as: name });
    }
    return name;
  };
  const self = data(entity);
  const flowName = nameFor(entity);
  const flowParams = params(self, flowName);
  const flowResult = typeOf(self.returns, `${flowName}.returns`);
  const entities = new Map(index.entities.map((e) => [e.id, e]));
  // The steps: the record's own call list (`edges` or `calls`), not the
  // type references its arguments and result make.
  const edges = index.edges
    .filter(
      (e) =>
        e.from === entity.id &&
        (e.pointer[2] === "edges" || e.pointer[2] === "calls"),
    )
    .sort((a, b) => a.order - b.order);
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
  const body: string[] = [];
  /** Earlier callees by catalogue id and name: their result variables, or
   * null when the record calls that callee more than once (ambiguous). */
  const results = new Map<string, string | null>();
  const remember = (name: string, variable: string) =>
    results.set(name, results.has(name) ? null : variable);
  edges.forEach((edge, n) => {
    const target = edge.unresolved ? undefined : entities.get(edge.to);
    const { found, raw } = rawEdgeOf(edge);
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
      return;
    }
    if (edge.kind !== "call") {
      const text = `${edge.kind} ${edge.targetName}: not a call; not modelled`;
      unresolved.push({ where: `${flowName} step ${n + 1}`, what: text });
      body.push(`  unknown ${quoted(text)};`);
      return;
    }
    const callee = nameFor(target);
    const calleeData = data(target);
    const calleeParams = params(calleeData, callee);
    if (!ops.some((o) => o.startsWith(`op ${callee}(`)))
      ops.push(
        `// ${target.id} (${target.key}) in ${target.document}\nop ${callee}(${calleeParams.map((p) => `${p.as}: ${p.type}`).join(", ")}) -> ${typeOf(calleeData.returns, `${callee}.returns`)};`,
      );
    const bindings = object(raw?.bindings) ? raw.bindings : {};
    const args = calleeParams.map((p) => {
      const bound = bindings[p.name];
      if (found && typeof bound === "string") {
        const param = flowParams.find((f) => f.name === bound);
        if (param) return param.as;
        const result = results.get(bound);
        if (result) return result;
      }
      const text = !found
        ? `${p.name}: this step's edge in the record cannot be read; its bindings are withheld`
        : bound === undefined
          ? `${p.name}: no binding`
          : typeof bound === "string" && results.get(bound) === null
            ? `${p.name}: ${bound} is called more than once before this step`
            : `${p.name}: ${typeof bound === "string" ? bound : JSON.stringify(bound)}`;
      unresolved.push({ where: `${flowName} → ${callee}`, what: text });
      return `unknown ${quoted(text)}`;
    });
    const variable = `step${n + 1}`;
    body.push(`  call ${callee}(${args.join(", ")}) as ${variable};`);
    remember(edge.targetName, variable);
    if (target.key !== edge.targetName) remember(target.key, variable);
  });
  if (flowResult === "Unit") body.push("  return unit;");
  else {
    const text = `${flowName} returns ${String(self.returns)}: the catalogue does not say which step produces it`;
    unresolved.push({ where: `${flowName}.returns`, what: text });
    body.push(`  return unknown ${quoted(text)};`);
  }
  const source = [
    `// A model of architecture record ${entity.id} (${entity.key}) in ${entity.document}, revision ${index.id}.`,
    "// Generated from the catalogue's structure; every unknown is a fact the catalogue does not give.",
    "",
    ...declared.values(),
    "",
    ...ops,
    "",
    `// ${entity.id} (${entity.key})`,
    `flow ${flowName}(${flowParams.map((p) => `${p.as}: ${p.type}`).join(", ")}) -> ${flowResult} {`,
    ...body,
    "}",
    "",
  ].join("\n");
  return {
    revision: index.id,
    record: entity.id,
    document: entity.document,
    source,
    records,
    unresolved,
  };
}
