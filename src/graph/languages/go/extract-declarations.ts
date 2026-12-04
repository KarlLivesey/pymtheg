// SPDX-License-Identifier: MIT
// A Go file's top level: build constraints, the package clause, imports,
// functions, methods and package values, and the file's final facts once
// every declaration has been walked (`run`).
import { basename } from "node:path";
import type { Node } from "web-tree-sitter";
import type { Json } from "../../types.js";
import type { Desc, ImportFact } from "./model.js";
import { finalize, singleLiteral } from "./extract-bindings.js";
import { describe } from "./extract-describe.js";
import { fieldOf, fieldsOf, named, range, unparen } from "./extract-syntax.js";
import { typedValue } from "./extract-types.js";
import { GoTypeDeclarations } from "./extract-type-declarations.js";

export abstract class GoDeclarations extends GoTypeDeclarations {
  run(root: Node): void {
    const fileData: { [key: string]: Json } = {};
    this.symbols.push({
      key: "file",
      name: basename(this.path),
      kind: "file",
      identity: basename(this.path),
      range: { start: 0, end: this.text.length },
      data: fileData,
    });
    // Only valid files reach extraction (see `syntaxFailure`): one package
    // clause, no syntax error anywhere.
    let beforePackage = true;
    for (const child of root.namedChildren) {
      if (child.type === "comment") {
        if (beforePackage) this.buildLine(child.text, child.startPosition.row);
      } else if (child.type === "package_clause") {
        beforePackage = false;
        this.legacyBuild(child.startPosition.row);
        const name = named(child).find(
          (item) => item.type === "package_identifier",
        );
        if (name) {
          this.fact.package = name.text;
          this.fact.packageRange = range(name);
        }
      } else {
        beforePackage = false;
        this.declaration(child);
      }
    }
    // A call through a local binding, now that every write has been seen: a
    // binding provably holding exactly one func literal is the enclosing
    // function's own (`localBinding`, as Rust and TypeScript record it); a
    // call through a parameter, result or receiver (`localParameter`) is
    // left unresolved with the reason `local`: its value comes from the
    // caller.
    for (const { link, binding } of this.localCalls) {
      const data = link.data as { [key: string]: Json };
      if (binding.parameter && binding.name) data.localParameter = binding.name;
      else if (
        binding.name &&
        singleLiteral(binding) &&
        // Inside a function or method: a literal in a package-level
        // initializer has no enclosing function to target.
        ["function", "method"].includes(
          this.byKey.get(link.sourceKey ?? "")?.kind ?? "",
        )
      )
        data.localBinding = binding.name;
    }
    // Live local bindings become plain JSON only now that every write has been seen.
    for (const link of this.links) {
      const expr = (link.data as { expr?: Desc } | undefined)?.expr;
      if (expr && link.data && typeof link.data === "object")
        (link.data as { [key: string]: Json }).expr = finalize(
          expr,
        ) as unknown as Json;
    }
    fileData.test = this.fact.test;
    if (this.fact.package !== undefined) fileData.package = this.fact.package;
    if (this.fact.build !== undefined) fileData.build = this.fact.build;
    if (this.fact.goos !== undefined) fileData.goos = this.fact.goos;
    if (this.fact.goarch !== undefined) fileData.goarch = this.fact.goarch;
    // Only now is every anonymous struct's identity known.
    for (const item of [...this.symbols, ...this.links])
      if (item.data) item.data = this.anonymous(item.data);
  }

  /** A `//go:build` line was seen: it alone is the constraint, as in Go. */
  private modernBuild = false;
  /** Legacy `+build` lines before the package clause, with their rows. */
  private legacyLines: { text: string; row: number }[] = [];
  private buildLine(comment: string, row: number): void {
    const modern = /^\/\/go:build\s+(.+)$/.exec(comment.trim());
    if (modern) {
      this.fact.build = modern[1]!.trim();
      this.modernBuild = true;
    }
    const legacy = /^\/\/\s*\+build\s+(.+)$/.exec(comment.trim());
    if (legacy) this.legacyLines.push({ text: legacy[1]!.trim(), row });
  }
  /**
   * Without a `//go:build` line, every legacy `+build` line followed by a
   * blank line before the package clause applies (Go ANDs them; one directly
   * above `package`, with no blank line, is not a constraint): kept one per
   * line, each starting `+build `.
   */
  private legacyBuild(packageRow: number): void {
    if (this.modernBuild || !this.legacyLines.length) return;
    const rows = this.text.split("\n");
    let blank = -1;
    for (let row = 0; row < packageRow; row++)
      if (!rows[row]!.trim()) blank = row;
    const lines = this.legacyLines
      .filter((line) => line.row < blank)
      .map((line) => `+build ${line.text}`);
    if (lines.length) this.fact.build = lines.join("\n");
  }

  // ---- declarations ------------------------------------------------------

  private declaration(node: Node): void {
    switch (node.type) {
      case "import_declaration":
        for (const spec of node.descendantsOfType("import_spec"))
          if (spec) this.importSpec(spec);
        return;
      case "function_declaration":
        return this.functionDeclaration(node);
      case "method_declaration":
        return this.methodDeclaration(node);
      case "type_declaration":
        for (const spec of named(node))
          if (spec.type === "type_spec" || spec.type === "type_alias")
            this.typeSpec(spec);
        return;
      case "var_declaration":
      case "const_declaration":
        for (const spec of this.valueSpecs(node))
          this.packageValue(spec, node.type === "var_declaration");
        return;
      default:
        // Valid files only reach here (see `syntaxFailure`): every top-level
        // node is a package clause, a comment or a declaration above.
        return;
    }
  }

  private importSpec(spec: Node): void {
    const pathNode = fieldOf(spec, "path");
    if (!pathNode) return;
    const content = named(pathNode)[0];
    const path = content ? content.text : pathNode.text.slice(1, -1);
    if (!path) return;
    const nameNode = fieldOf(spec, "name");
    const fact: ImportFact = { path };
    if (nameNode) fact.alias = nameNode.text;
    this.fact.imports.push(fact);
    this.link(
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
  private recordBody(key: string, node: Node): void {
    this.bodies[key] = bodyFacts(node);
  }

  private functionDeclaration(node: Node): void {
    const name = fieldOf(node, "name");
    if (!name) return this.within("file", () => this.walk(node));
    const parameters = fieldOf(node, "parameters");
    const result = fieldOf(node, "result");
    const typeParameters = fieldOf(node, "type_parameters");
    const scope = this.typeParams(typeParameters);
    const key = this.symbol("function", name.text, name.text, range(node), {
      ...this.signatureData(parameters, result, scope),
      ...(scope.size ? { generic: true } : {}),
    });
    this.recordBody(key, node);
    this.contains("file", key, range(node));
    this.within(key, () =>
      this.scoped(() => {
        this.walkTypeParams(typeParameters);
        this.parameters(parameters);
        this.parameters(result);
        const body = fieldOf(node, "body");
        if (body) this.walk(body);
      }, scope),
    );
  }

  private methodDeclaration(node: Node): void {
    const name = fieldOf(node, "name");
    const receiver = fieldOf(node, "receiver");
    if (!name || !receiver) return this.within("file", () => this.walk(node));
    const declaration = named(receiver)[0];
    let typeNode = fieldOf(declaration, "type") ?? null;
    let pointer = false;
    const scope = new Map<string, Desc>();
    if (typeNode && unparen(typeNode).type === "pointer_type") {
      pointer = true;
      typeNode = named(unparen(typeNode))[0] ?? null;
    }
    if (typeNode && typeNode.type === "generic_type") {
      for (const argument of typeNode.descendantsOfType("type_identifier"))
        if (argument && argument.parent?.type !== "generic_type")
          scope.set(argument.text, { k: "localtype", tp: true });
      typeNode = fieldOf(typeNode, "type");
    }
    // Go 1.27 generic methods: the method's own type parameters
    // (`func (T) M[U any]()`) scope like a generic function's, after the
    // receiver's, so `U` never reads as a package-level type of that name.
    const typeParameters = fieldOf(node, "type_parameters");
    for (const [paramName, desc] of this.typeParams(typeParameters))
      scope.set(paramName, desc);
    const receiverType =
      typeNode?.type === "type_identifier" ? typeNode.text : "?";
    const identity = `(${pointer ? "*" : ""}${receiverType}).${name.text}`;
    const parameters = fieldOf(node, "parameters");
    const result = fieldOf(node, "result");
    const key = this.symbol("method", name.text, identity, range(node), {
      receiver: receiverType,
      pointer,
      ...this.signatureData(parameters, result, scope),
      ...(typeParameters ? { generic: true } : {}),
    });
    this.recordBody(key, node);
    this.contains("file", key, range(node));
    this.within(key, () =>
      this.scoped(() => {
        if (typeNode?.type === "type_identifier")
          this.link("receiver", receiverType, range(typeNode), {
            t: { n: receiverType },
          });
        const receiverName = fieldOf(declaration, "name");
        if (receiverName && receiverType !== "?")
          this.declare(
            receiverName.text,
            { k: "val", t: { n: receiverType } },
            { at: receiverName, parameter: true },
          );
        this.walkTypeParams(typeParameters);
        this.parameters(parameters);
        this.parameters(result);
        const body = fieldOf(node, "body");
        if (body) this.walk(body);
      }, scope),
    );
  }

  protected valueSpecs(declaration: Node): Node[] {
    const specs: Node[] = [];
    for (const child of named(declaration))
      if (child.type === "var_spec" || child.type === "const_spec")
        specs.push(child);
      else if (
        child.type === "var_spec_list" ||
        child.type === "const_spec_list"
      )
        specs.push(
          ...named(child).filter(
            (item) => item.type === "var_spec" || item.type === "const_spec",
          ),
        );
    return specs;
  }

  /** Descriptions of each name's value: declared type, matching initializer or multi-value call. */
  protected specDescs(
    names: Node[],
    type: Node | null,
    values: Node[],
  ): Desc[] {
    const declared = type ? typedValue(this.local, type) : null;
    return names.map((_, index): Desc => {
      if (declared) return declared;
      if (values.length === names.length)
        return describe(this.local, values[index]!);
      if (values.length === 1) {
        const value = values[0]!;
        const whole = describe(this.local, value);
        if (whole.k === "call") return { ...whole, i: index };
        if (index === 0) return whole;
      }
      return { k: "local" };
    });
  }

  private packageValue(spec: Node, variable: boolean): void {
    const names = fieldsOf(spec, "name").filter((item): item is Node => !!item);
    const type = fieldOf(spec, "type");
    const values = named(fieldOf(spec, "value"));
    const descs = this.specDescs(names, type, values);
    const keys = names.map((name, index) =>
      name.text === "_"
        ? "file"
        : this.symbol(
            variable ? "var" : "const",
            name.text,
            name.text,
            { start: name.startIndex, end: spec.endIndex },
            { d: descs[index]! as unknown as Json },
          ),
    );
    for (const key of keys)
      if (key !== "file")
        this.contains("file", key, {
          start: this.byKey.get(key)!.range.start,
          end: spec.endIndex,
        });
    const first = keys.find((key) => key !== "file") ?? "file";
    if (type) this.within(first, () => this.walk(type));
    values.forEach((value, index) =>
      this.within(values.length === names.length ? keys[index]! : first, () =>
        this.walk(value),
      ),
    );
  }
}

function bodyFacts(node: Node): { [key: string]: Json } {
  const body = node.childForFieldName("body");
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
    call?.type === "call_expression"
      ? call.childForFieldName("function")
      : null;
  const args = named(call?.childForFieldName("arguments"));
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
