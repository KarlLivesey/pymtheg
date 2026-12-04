// SPDX-License-Identifier: MIT
// The Go extractor (`GoExtractor`): walks function bodies and initializers
// for references, calls and local scopes. Its state and primitives are in
// extract-base.ts, type declarations in extract-type-declarations.ts, and the
// file's top level (`run`) in extract-declarations.ts.
import type { Node } from "web-tree-sitter";
import type { Diagnostic, Json } from "../../types.js";
import {
  BUILTIN_FUNCTIONS,
  type Desc,
  PREDECLARED_TYPES,
  PREDECLARED_VALUES,
} from "./model.js";
import { position } from "./failure.js";
import { type Binding, rootKind } from "./extract-bindings.js";
import { GoDeclarations } from "./extract-declarations.js";
import { describe, typeNameDesc, undescribed } from "./extract-describe.js";
import {
  compact,
  fieldOf,
  fieldsOf,
  isFuncLiteral,
  isName,
  MAX_WALK_DEPTH,
  named,
  range,
  SCOPES,
  unparen,
} from "./extract-syntax.js";
import { typedValue } from "./extract-types.js";

export { fileFacts } from "./extract-base.js";

/**
 * Extracts Go declarations and references from one file's syntax tree.
 * Pure function of the source text: no project, disk or toolchain access.
 */
export class GoExtractor extends GoDeclarations {
  private walkBinary(node: Node): void {
    // A flat `base + "a" + "b" + ...` is a left spine in tree-sitter.
    // Walk its operands at one level, in the same order as walkChildren.
    // Read raw fields so parentheses and other operators keep their depth.
    const appendsString = (expression: Node): boolean => {
      if (expression.childForFieldName("operator")?.type !== "+") return false;
      const left = expression.childForFieldName("left");
      if (
        left?.type !== "binary_expression" ||
        left.childForFieldName("operator")?.type !== "+"
      )
        return false;
      const right = expression.childForFieldName("right")?.type;
      return (
        right === "interpreted_string_literal" || right === "raw_string_literal"
      );
    };
    if (!appendsString(node)) return this.walkChildren(node);

    const cursor = node.walk();
    try {
      // The left operand is the first child of a binary expression. Stop at
      // the final uncollapsed node, then visit the remaining siblings as we
      // ascend. The cursor avoids recursion along the spine.
      let levels = 0;
      while (appendsString(cursor.currentNode) && cursor.gotoFirstChild()) {
        if (cursor.currentFieldName !== "left") {
          cursor.gotoParent();
          break;
        }
        levels++;
      }
      this.walkChildren(cursor.currentNode);
      for (; levels > 0; levels--) {
        while (cursor.gotoNextSibling()) {
          const child = cursor.currentNode;
          if (child.isNamed) this.walk(child);
        }
        cursor.gotoParent();
      }
    } finally {
      cursor.delete();
    }
  }

  private walkDepth = 0;
  /**
   * Set when nesting is deeper than `MAX_WALK_DEPTH`: the file cannot be read in
   * full, so it fails like a file with a syntax error (index.ts).
   */
  truncated: Diagnostic | undefined;

  protected walk(node: Node): void {
    if (this.walkDepth >= MAX_WALK_DEPTH) {
      this.truncated ??= {
        message: `${position(this.text, node.startIndex)}: nesting deeper than ${MAX_WALK_DEPTH} levels`,
        range: range(node),
      };
      return;
    }
    this.walkDepth++;
    try {
      this.walkNode(node);
    } finally {
      this.walkDepth--;
    }
  }

  private walkNode(node: Node): void {
    if (SCOPES.has(node.type)) {
      this.scoped(() => this.walkChildren(node));
      return;
    }
    switch (node.type) {
      case "comment":
        return;
      case "binary_expression":
        return this.walkBinary(node);
      case "short_var_declaration": {
        const left = named(fieldOf(node, "left"));
        const right = named(fieldOf(node, "right"));
        for (const value of right) this.walk(value);
        const descs = this.specDescs(left, null, right);
        left.forEach((name, index) => {
          if (!isName(name)) return;
          // `a, err := …` redeclares nothing already in this scope: it writes it.
          const literal = isFuncLiteral(right, left.length, index);
          if (this.scopes.at(-1)?.get(name.text)?.k === "ref")
            this.write(name.text, descs[index]!, literal);
          else
            this.declare(name.text, descs[index]!, {
              at: name,
              initialized: true,
              literal,
            });
        });
        return;
      }
      case "assignment_statement": {
        const left = named(fieldOf(node, "left"));
        const right = named(fieldOf(node, "right"));
        const operator = fieldOf(node, "operator")?.text ?? "=";
        for (const value of right) this.walk(value);
        const descs =
          operator === "=" ? this.specDescs(left, null, right) : undefined;
        left.forEach((target, index) => {
          const name = unparen(target);
          if (isName(name) && this.local(name.text)?.k === "ref")
            this.write(
              name.text,
              descs ? descs[index]! : null,
              !!descs && isFuncLiteral(right, left.length, index),
            );
          else this.walk(target);
        });
        return;
      }
      case "inc_statement":
      case "dec_statement": {
        const operand = named(node)[0];
        if (!operand) return;
        const name = unparen(operand);
        if (isName(name) && this.local(name.text)?.k === "ref")
          this.write(name.text, null);
        else this.walk(operand);
        return;
      }
      case "unary_expression": {
        const operand = fieldOf(node, "operand");
        const name = operand ? unparen(operand) : undefined;
        if (node.child(0)?.text === "&" && name?.type === "identifier")
          this.write(name.text, null);
        this.walkChildren(node);
        return;
      }
      case "range_clause":
      case "receive_statement": {
        const left = fieldOf(node, "left");
        const right = fieldOf(node, "right");
        if (right) this.walk(right);
        const defines = node.children.some((child) => child?.text === ":=");
        const source: Desc = right
          ? describe(this.local, right)
          : { k: "unknown" };
        const items = named(left);
        items.forEach((name, index) => {
          if (!isName(name)) return this.walk(name);
          // range: key then element; receive: the element.
          const value: Desc =
            node.type === "range_clause" && index === 0 && items.length > 1
              ? { k: "key", x: source }
              : node.type === "range_clause"
                ? items.length > 1
                  ? { k: "elem", x: source }
                  : { k: "key", x: source }
                : source;
          if (defines)
            this.declare(name.text, value, { at: name, initialized: true });
          else if (this.local(name.text)?.k === "ref")
            this.write(name.text, null);
          else this.walk(name);
        });
        return;
      }
      case "type_switch_statement":
        this.scoped(() => {
          const value = fieldOf(node, "value");
          const initializer = fieldOf(node, "initializer");
          if (initializer) this.walk(initializer);
          if (value) this.walk(value);
          // The switch variable has its case's type: one type → that type;
          // several types or default → the switched operand's own description.
          const alias = named(fieldOf(node, "alias")).filter((name) =>
            isName(name),
          );
          const operand: Desc = value
            ? describe(
                this.local,
                value.type === "type_assertion_expression"
                  ? (fieldOf(value, "operand") ?? value)
                  : value,
              )
            : { k: "unknown" };
          for (const child of named(node)) {
            if (child.type !== "type_case" && child.type !== "default_case")
              continue;
            const types = fieldsOf(child, "type").filter(
              (item): item is Node => !!item && item.isNamed,
            );
            this.scoped(() => {
              for (const type of types) this.walk(type);
              const single =
                types.length === 1 && types[0]!.text !== "nil"
                  ? typedValue(this.local, types[0]!)
                  : operand;
              for (const name of alias)
                this.declare(name.text, single, {
                  at: name,
                  initialized: true,
                });
              // Tree-sitter returns a new wrapper per access: compare positions.
              for (const item of named(child))
                if (
                  !types.some(
                    (type) =>
                      type.startIndex === item.startIndex &&
                      type.endIndex === item.endIndex,
                  )
                )
                  this.walk(item);
            });
          }
        });
        return;
      case "var_declaration":
      case "const_declaration":
        for (const spec of this.valueSpecs(node)) {
          const names = fieldsOf(spec, "name").filter(
            (item): item is Node => !!item,
          );
          const type = fieldOf(spec, "type");
          const values = named(fieldOf(spec, "value"));
          if (type) this.walk(type);
          for (const value of values) this.walk(value);
          const descs = this.specDescs(names, type, values);
          names.forEach((name, index) =>
            this.declare(name.text, descs[index]!, {
              at: name,
              initialized: values.length > 0,
              literal: isFuncLiteral(values, names.length, index),
              namedType: !!type && unparen(type).type !== "function_type",
            }),
          );
        }
        return;
      case "type_declaration":
        for (const spec of named(node)) {
          if (spec.type !== "type_spec" && spec.type !== "type_alias") continue;
          const name = fieldOf(spec, "name");
          if (!name) {
            this.walk(spec);
            continue;
          }
          // A local type is in scope from its declaration to the end of its block,
          // shadows outer names, and is a distinct type per declaration.
          const enclosing = this.byKey.get(this.owner)?.identity ?? "file";
          const identity = this.localIdentity(`${enclosing}.${name.text}`);
          this.declare(name.text, { k: "localtype", sym: identity });
          this.typeSpec(spec, identity);
        }
        return;
      case "struct_type":
        // An anonymous struct type (literal, field or variable type).
        return this.localStruct(node);
      case "func_literal":
        this.scoped(() => {
          this.parameters(fieldOf(node, "parameters"));
          this.parameters(fieldOf(node, "result"));
          const body = fieldOf(node, "body");
          if (body) this.walk(body);
        });
        return;
      case "parameter_declaration":
      case "variadic_parameter_declaration": {
        const type = fieldOf(node, "type");
        if (type) this.walk(type);
        return;
      }
      case "field_declaration": {
        const type = fieldOf(node, "type");
        if (type) this.walk(type);
        return;
      }
      case "keyed_element": {
        const key = fieldOf(node, "key");
        const value = fieldOf(node, "value");
        const keyParts = named(key);
        // `Field: value` keys name struct fields of a type not known here; not linked.
        if (
          key &&
          !(keyParts.length === 1 && keyParts[0]!.type === "identifier")
        )
          this.walk(key);
        if (value) this.walk(value);
        return;
      }
      case "call_expression":
        return this.call(node);
      case "type_conversion_expression":
        return this.conversion(node);
      case "selector_expression":
        return this.selector(node);
      case "identifier":
        return this.identifier(node);
      case "nil":
      case "true":
      case "false":
      case "iota":
        // Separate node kinds in the grammar; still shadowable names.
        return this.predeclared(node, "value");
      case "type_identifier":
        return this.typeIdentifier(node);
      case "qualified_type": {
        const pkg = fieldOf(node, "package");
        const name = fieldOf(node, "name");
        if (pkg && name)
          this.link("references", `${pkg.text}.${name.text}`, range(node), {
            t: { q: pkg.text, n: name.text },
          });
        return;
      }
      default:
        this.walkChildren(node);
    }
  }

  private call(node: Node): void {
    const fn = fieldOf(node, "function");
    const typeArguments = fieldOf(node, "type_arguments");
    const args = fieldOf(node, "arguments");
    if (fn) {
      const callee = unparen(fn);
      if (callee.type === "index_expression") {
        // F[int](x) instantiates a generic function; handlers["a"]() calls an element.
        // The grammar cannot tell; resolution can: only function operands are called.
        const operand = fieldOf(callee, "operand");
        this.link("calls", compact(callee), range(callee), {
          expr: (operand
            ? { k: "inst", x: describe(this.local, operand) }
            : { k: "unknown" }) as unknown as Json,
        });
        // The container (or generic function) itself is referenced.
        this.walk(callee);
      } else if (callee.type === "func_literal") this.walk(callee);
      else if (isName(callee)) {
        const bound = this.local(callee.text);
        if (
          !bound &&
          (PREDECLARED_TYPES.has(callee.text) ||
            PREDECLARED_VALUES.has(callee.text))
        ) {
          // Conversion to a predeclared type such as string(b): not a call, unless
          // a package declaration named `string` shadows it.
          this.predeclared(callee, "call");
        } else {
          this.link("calls", callee.text, range(callee), {
            expr: (bound ?? { k: "name", n: callee.text }) as unknown as Json,
            // Stable parse fact; `analyze` sets `builtin` only when no package
            // declaration of this name shadows the builtin.
            ...(!bound && BUILTIN_FUNCTIONS.has(callee.text)
              ? { builtinName: true }
              : {}),
          });
          if (bound?.k === "ref")
            this.localCalls.push({
              link: this.links.at(-1)!,
              binding: bound.b as Binding,
            });
        }
      } else if (callee.type === "selector_expression") {
        const operand = fieldOf(callee, "operand");
        this.link("calls", compact(callee), range(callee), {
          expr: describe(this.local, callee) as unknown as Json,
        });
        if (operand && unparen(operand).type !== "identifier")
          this.walk(operand);
      } else {
        // Not described (`(*p.T)(x)`, `f()()`): keeps what is written in it.
        this.link("calls", compact(callee), range(callee), {
          expr: undescribed(this.local, callee) as unknown as Json,
        });
        this.walk(callee);
      }
    }
    if (typeArguments) this.walk(typeArguments);
    if (args) this.walk(args);
  }

  private conversion(node: Node): void {
    const type = fieldOf(node, "type");
    const operand = fieldOf(node, "operand");
    const f = type ? typeNameDesc(this.local, type) : null;
    if (type && f) {
      // T(x) is a conversion, F[int](x) a generic call: the grammar cannot tell; resolution can.
      const base =
        type.type === "generic_type" ? (fieldOf(type, "type") ?? type) : type;
      this.link("calls", compact(base), range(base), {
        expr: f as unknown as Json,
      });
      if (type.type === "generic_type") {
        const args = fieldOf(type, "type_arguments");
        if (args) this.walk(args);
      }
    } else if (type) this.walk(type);
    if (operand) this.walk(operand);
  }

  private selector(node: Node): void {
    const operand = fieldOf(node, "operand");
    if (!operand) return this.walkChildren(node);
    const desc = describe(this.local, node);
    const root = rootKind(desc);
    // Field/method values on values of unknown type are not linked (see docs/changes/W2-B.md).
    if (!["local", "unknown", "localtype", "opaque"].includes(root))
      this.link("references", compact(node), range(node), {
        expr: desc as unknown as Json,
      });
    if (unparen(operand).type !== "identifier") this.walk(operand);
  }

  /** A use of a predeclared name: a link only if a package declaration shadows it. */
  private predeclared(node: Node, kind: "value" | "type" | "call"): void {
    // A local of that name is in scope: not the predeclared identifier, not linked.
    if (this.local(node.text)) return;
    (this.fact.predeclared ??= []).push({
      n: node.text,
      k: kind,
      s: node.startIndex,
      e: node.endIndex,
      src: this.owner,
    });
  }

  private identifier(node: Node): void {
    const name = node.text;
    if (name === "_" || this.local(name)) return;
    if (
      PREDECLARED_VALUES.has(name) ||
      PREDECLARED_TYPES.has(name) ||
      BUILTIN_FUNCTIONS.has(name)
    )
      return this.predeclared(node, "value");
    this.link("references", name, range(node), {
      expr: { k: "name", n: name },
    });
  }

  private typeIdentifier(node: Node): void {
    const name = node.text;
    if (this.local(name)) return;
    if (PREDECLARED_TYPES.has(name) || PREDECLARED_VALUES.has(name))
      return this.predeclared(node, "type");
    this.link("references", name, range(node), { t: { n: name } });
  }
}
