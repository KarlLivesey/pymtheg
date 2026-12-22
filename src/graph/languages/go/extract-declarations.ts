// SPDX-License-Identifier: MIT
// A Go file's top level: build constraints, the package clause, imports,
// functions, methods and package values, and the file's final facts once
// every declaration has been walked (`extractGoFile`).
import { basename } from "node:path";
import {
  descendantsOfType,
  field,
  type SyntaxNode as Node,
} from "../../syntax-tree.js";
import type { Json } from "../../types.js";
import type { Desc, ImportFact } from "./model.js";
import {
  type Binding,
  finalize,
  localCallee,
  returnedClosures,
} from "./extract-bindings.js";
import { describe } from "./extract-describe.js";
import {
  fieldOf,
  fieldsOf,
  named,
  parameterGroups,
  range,
  unparen,
} from "./extract-syntax.js";
import { lookupLocal, typedValue } from "./extract-types.js";
import {
  addLink,
  addSymbol,
  contains,
  declare,
  declareParameters,
  type GoExtractor,
  signatureData,
  scoped,
  typeParams,
  walkChildren,
  walkTypeParams,
  within,
} from "./extract-base.js";
import { walk } from "./extract.js";
import { settleAnonymous, typeSpec } from "./extract-type-declarations.js";

export function extractGoFile(ex: GoExtractor, root: Node): void {
  const fileData: { [key: string]: Json } = {};
  ex.symbols.push({
    key: "file",
    name: basename(ex.path),
    kind: "file",
    identity: basename(ex.path),
    range: { start: 0, end: ex.text.length },
    data: fileData,
  });
  // Only valid files reach extraction (see `syntaxFailure`): one package
  // clause, no syntax error anywhere.
  let beforePackage = true;
  for (const child of root.namedChildren) {
    if (child.type === "comment") {
      if (beforePackage) buildLine(ex, child);
    } else if (child.type === "package_clause") {
      beforePackage = false;
      legacyBuild(ex, child);
      const name = named(child).find(
        (item) => item.type === "package_identifier",
      );
      if (name) {
        ex.fact.package = name.text;
        ex.fact.packageRange = range(name);
      }
    } else {
      beforePackage = false;
      topLevelDeclaration(ex, child);
    }
  }
  // A call through a local binding, now that every write has been seen: a
  // binding provably holding exactly one func literal is the enclosing
  // function's own (`localBinding`, as Rust and TypeScript record it); a
  // call through a parameter, result or receiver (`localParameter`) is
  // left unresolved with the reason `local`: its value comes from the
  // caller.
  for (const { link, binding } of ex.localCalls) {
    const data = link.data as { [key: string]: Json };
    if (binding.parameter && binding.name) {
      data.localParameter = binding.name;
      continue;
    }
    const callee = localCallee(binding);
    if (!callee) continue;
    if (callee !== "literal") data.expr = callee as unknown as Json;
    else if (
      binding.name &&
      // Inside a function or method: a literal in a package-level
      // initializer has no enclosing function to target.
      ["function", "method"].includes(
        ex.byKey.get(link.sourceKey ?? "")?.kind ?? "",
      )
    )
      data.localBinding = binding.name;
  }
  // Live local bindings become plain JSON only now that every write has been seen.
  for (const link of ex.links) {
    const expr = (link.data as { expr?: Desc } | undefined)?.expr;
    if (expr && link.data && typeof link.data === "object")
      (link.data as { [key: string]: Json }).expr = finalize(
        expr,
      ) as unknown as Json;
  }
  fileData.test = ex.fact.test;
  if (ex.fact.package !== undefined) fileData.package = ex.fact.package;
  if (ex.fact.build !== undefined) fileData.build = ex.fact.build;
  if (ex.fact.goos !== undefined) fileData.goos = ex.fact.goos;
  if (ex.fact.goarch !== undefined) fileData.goarch = ex.fact.goarch;
  // Only now is every anonymous struct's identity known.
  for (const item of [...ex.symbols, ...ex.links])
    if (item.data) item.data = settleAnonymous(ex, item.data);
}

/** The 0-based line `node` starts on. */
const rowOf = (ex: GoExtractor, node: Node): number =>
  ex.text.slice(0, node.startIndex).split("\n").length - 1;

function buildLine(ex: GoExtractor, node: Node): void {
  const comment = node.text.trim();
  const modern = /^\/\/go:build\s+(.+)$/.exec(comment);
  if (modern) {
    ex.fact.build = modern[1]!.trim();
    ex.modernBuild = true;
  }
  const legacy = /^\/\/\s*\+build\s+(.+)$/.exec(comment);
  if (legacy)
    ex.legacyLines.push({ text: legacy[1]!.trim(), row: rowOf(ex, node) });
}

/**
 * Without a `//go:build` line, every legacy `+build` line followed by a
 * blank line before the package clause applies (Go ANDs them; one directly
 * above `package`, with no blank line, is not a constraint): kept one per
 * line, each starting `+build `.
 */
function legacyBuild(ex: GoExtractor, clause: Node): void {
  if (ex.modernBuild || !ex.legacyLines.length) return;
  const packageRow = rowOf(ex, clause);
  const rows = ex.text.split("\n");
  let blank = -1;
  for (let row = 0; row < packageRow; row++)
    if (!rows[row]!.trim()) blank = row;
  const lines = ex.legacyLines
    .filter((line) => line.row < blank)
    .map((line) => `+build ${line.text}`);
  if (lines.length) ex.fact.build = lines.join("\n");
}

// ---- declarations ------------------------------------------------------
function topLevelDeclaration(ex: GoExtractor, node: Node): void {
  switch (node.type) {
    case "import_declaration":
      for (const spec of descendantsOfType(node, "import_spec"))
        importSpec(ex, spec);
      return;
    case "function_declaration":
      return functionDeclaration(ex, node);
    case "method_declaration":
      return methodDeclaration(ex, node);
    case "type_declaration":
      for (const spec of named(node))
        if (spec.type === "type_spec" || spec.type === "type_alias")
          typeSpec(ex, spec);
      return;
    case "var_declaration":
    case "const_declaration":
      for (const spec of valueSpecs(ex, node))
        packageValue(ex, spec, node.type === "var_declaration");
      return;
    default:
      // Valid files only reach here (see `syntaxFailure`): every top-level
      // node is a package clause, a comment or a declaration above.
      return;
  }
}

function importSpec(ex: GoExtractor, spec: Node): void {
  const pathNode = fieldOf(spec, "path");
  if (!pathNode) return;
  const content = named(pathNode)[0];
  const path = content ? content.text : pathNode.text.slice(1, -1);
  if (!path) return;
  const nameNode = fieldOf(spec, "name");
  const fact: ImportFact = { path };
  if (nameNode) fact.alias = nameNode.text;
  ex.fact.imports.push(fact);
  addLink(
    ex,
    "imports",
    path,
    range(spec),
    fact.alias === undefined ? { path } : { path, alias: fact.alias },
    "file",
  );
}

/**
 * A declaration's body facts. `body.start` is the offset of the body's `{`,
 * or the declaration's end when it has no body (an assembly-backed
 * declaration). `failFastAt` is the range of the body's only statement when
 * that is a call `panic("…not implemented…")` with a string literal
 * argument; whether `panic` is the builtin is decided from the stored
 * `calls` link starting at the same offset, never here.
 */
function recordBody(ex: GoExtractor, key: string, node: Node): void {
  ex.bodies[key] = bodyFacts(node);
}

/** Walks a body; the declaration's data says which results are its closures. */
function functionBody(
  ex: GoExtractor,
  key: string,
  result: Node | null,
  body: Node,
): void {
  ex.returns = [];
  walkChildren(ex, body);
  // A named result can be assigned after `return` gave it a value (`defer`).
  const names =
    result?.type === "parameter_list"
      ? parameterGroups(result).flatMap((group) => group.names)
      : [];
  const closures = returnedClosures(ex.returns).filter((index) => {
    const bound = names[index] && lookupLocal(ex.scopes, names[index].text);
    const binding = bound?.k === "ref" ? (bound.b as Binding) : undefined;
    return !binding?.writes.length && !binding?.opaque;
  });
  ex.returns = undefined;
  const symbol = ex.byKey.get(key)!;
  if (closures.length)
    symbol.data = { ...(symbol.data as { [key: string]: Json }), closures };
}

function functionDeclaration(ex: GoExtractor, node: Node): void {
  const name = fieldOf(node, "name");
  if (!name) return within(ex, "file", () => walk(ex, node));
  const parameters = fieldOf(node, "parameters");
  const result = fieldOf(node, "result");
  const typeParameters = fieldOf(node, "type_parameters");
  const scope = typeParams(ex, typeParameters);
  const key = addSymbol(ex, "function", name.text, name.text, range(node), {
    ...signatureData(ex, parameters, result, scope),
    ...(scope.size ? { generic: true } : {}),
  });
  recordBody(ex, key, node);
  contains(ex, "file", key, range(node));
  within(ex, key, () =>
    scoped(
      ex,
      () => {
        walkTypeParams(ex, typeParameters);
        declareParameters(ex, parameters);
        declareParameters(ex, result);
        const body = fieldOf(node, "body");
        // A body-level := can write a parameter or named result.
        if (body && !ex.declarationsOnly) functionBody(ex, key, result, body);
      },
      scope,
    ),
  );
}

function methodDeclaration(ex: GoExtractor, node: Node): void {
  const name = fieldOf(node, "name");
  const receiver = fieldOf(node, "receiver");
  if (!name || !receiver) return within(ex, "file", () => walk(ex, node));
  const declaration = named(receiver)[0];
  let typeNode = fieldOf(declaration, "type") ?? null;
  let pointer = false;
  const scope = new Map<string, Desc>();
  if (typeNode && unparen(typeNode).type === "pointer_type") {
    pointer = true;
    typeNode = named(unparen(typeNode))[0] ?? null;
  }
  if (typeNode && typeNode.type === "generic_type") {
    for (const argument of descendantsOfType(typeNode, "type_identifier"))
      if (argument.parent?.type !== "generic_type")
        scope.set(argument.text, { k: "localtype", tp: true });
    typeNode = fieldOf(typeNode, "type");
  }
  // Go 1.27 generic methods: the method's own type parameters
  // (`func (T) M[U any]()`) scope like a generic function's, after the
  // receiver's, so `U` never reads as a package-level type of that name.
  const typeParameters = fieldOf(node, "type_parameters");
  for (const [paramName, desc] of typeParams(ex, typeParameters))
    scope.set(paramName, desc);
  const receiverType =
    typeNode?.type === "type_identifier" ? typeNode.text : "?";
  const identity = `(${pointer ? "*" : ""}${receiverType}).${name.text}`;
  const parameters = fieldOf(node, "parameters");
  const result = fieldOf(node, "result");
  const key = addSymbol(ex, "method", name.text, identity, range(node), {
    receiver: receiverType,
    pointer,
    ...signatureData(ex, parameters, result, scope),
    ...(typeParameters ? { generic: true } : {}),
  });
  recordBody(ex, key, node);
  contains(ex, "file", key, range(node));
  within(ex, key, () =>
    scoped(
      ex,
      () => {
        if (typeNode?.type === "type_identifier")
          addLink(ex, "receiver", receiverType, range(typeNode), {
            t: { n: receiverType },
          });
        const receiverName = fieldOf(declaration, "name");
        if (receiverName && receiverType !== "?")
          declare(
            ex,
            receiverName.text,
            { k: "val", t: { n: receiverType } },
            { at: receiverName, parameter: true },
          );
        walkTypeParams(ex, typeParameters);
        declareParameters(ex, parameters);
        declareParameters(ex, result);
        const body = fieldOf(node, "body");
        if (body && !ex.declarationsOnly) functionBody(ex, key, result, body);
      },
      scope,
    ),
  );
}

export function valueSpecs(ex: GoExtractor, declaration: Node): Node[] {
  const specs: Node[] = [];
  for (const child of named(declaration))
    if (child.type === "var_spec" || child.type === "const_spec")
      specs.push(child);
    else if (child.type === "var_spec_list" || child.type === "const_spec_list")
      specs.push(
        ...named(child).filter(
          (item) => item.type === "var_spec" || item.type === "const_spec",
        ),
      );
  return specs;
}

/** Descriptions of each name's value: declared type, matching initializer or multi-value call. */
export function specDescs(
  ex: GoExtractor,
  names: Node[],
  type: Node | null,
  values: Node[],
): Desc[] {
  const declared = type ? typedValue(ex.scopes, type) : null;
  return names.map((_, index): Desc => {
    if (declared) return declared;
    if (values.length === names.length)
      return describe(ex.scopes, values[index]!);
    if (values.length === 1) {
      const value = values[0]!;
      const whole = describe(ex.scopes, value);
      if (whole.k === "call") return { ...whole, i: index };
      if (index === 0) return whole;
    }
    return { k: "local" };
  });
}

function packageValue(ex: GoExtractor, spec: Node, variable: boolean): void {
  const names = fieldsOf(spec, "name").filter((item): item is Node => !!item);
  const type = fieldOf(spec, "type");
  const values = named(fieldOf(spec, "value"));
  const descs = specDescs(ex, names, type, values);
  const keys = names.map((name, index) =>
    name.text === "_"
      ? "file"
      : addSymbol(
          ex,
          variable ? "var" : "const",
          name.text,
          name.text,
          { start: name.startIndex, end: spec.endIndex },
          { d: descs[index]! as unknown as Json },
        ),
  );
  for (const key of keys)
    if (key !== "file")
      contains(ex, "file", key, {
        start: ex.byKey.get(key)!.range.start,
        end: spec.endIndex,
      });
  const first = keys.find((key) => key !== "file") ?? "file";
  if (ex.declarationsOnly) return;
  if (type) within(ex, first, () => walk(ex, type));
  values.forEach((value, index) =>
    within(ex, values.length === names.length ? keys[index]! : first, () =>
      walk(ex, value),
    ),
  );
}

function bodyFacts(node: Node): { [key: string]: Json } {
  const body = field(node, "body");
  if (!body)
    return { body: { kind: "declaration-only", start: node.endIndex } };
  const statements = named(body)
    .flatMap((child) =>
      child.type === "statement_list" ? named(child) : [child],
    )
    .filter((child) => child.type !== "empty_statement");
  const start = body.startIndex;
  if (!statements.length) return { body: { kind: "empty", start } };
  const only = statements.length === 1 ? statements[0]! : null;
  const call =
    only?.type === "expression_statement" ? only.namedChildren[0] : null;
  const callee =
    call?.type === "call_expression" ? field(call, "function") : null;
  const args = named(call && field(call, "arguments"));
  const stub =
    call &&
    callee?.type === "identifier" &&
    callee.text === "panic" &&
    args.length === 1 &&
    (args[0]!.type === "interpreted_string_literal" ||
      args[0]!.type === "raw_string_literal") &&
    args[0]!.text.toLowerCase().includes("not implemented");
  return {
    body: { kind: "present", start },
    ...(stub
      ? { failFastAt: { start: call.startIndex, end: call.endIndex } }
      : {}),
  };
}
