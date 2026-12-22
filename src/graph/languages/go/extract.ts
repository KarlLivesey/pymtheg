// SPDX-License-Identifier: MIT
// The Go extractor's walk: function bodies and initializers for references,
// calls and local scopes. The extractor's state (`GoExtractor`) and
// primitives are in extract-base.ts, type declarations in
// extract-type-declarations.ts, and the file's top level (`extractGoFile`)
// in extract-declarations.ts. Extraction is a pure function of one file's
// syntax tree and source text: no project, disk or toolchain access.
import { field, type SyntaxNode as Node } from "../../syntax-tree.js";
import type { Json } from "../../types.js";
import {
  BUILTIN_FUNCTIONS,
  type Desc,
  PREDECLARED_TYPES,
  PREDECLARED_VALUES,
} from "./model.js";
import { position } from "./failure.js";
import {
  type Binding,
  type ReturnedValue,
  rootKind,
} from "./extract-bindings.js";
import {
  addLink,
  declare,
  declareParameters,
  type GoExtractor,
  scoped,
  walkChildren,
  write,
} from "./extract-base.js";
import { specDescs, valueSpecs } from "./extract-declarations.js";
import {
  localIdentity,
  localStruct,
  typeSpec,
} from "./extract-type-declarations.js";
import {
  callInitializers,
  conversionCallee,
  describe,
  indexedCallee,
  undescribed,
} from "./extract-describe.js";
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
import { lookupLocal, typedValue } from "./extract-types.js";

export {
  createGoExtractor,
  fileFacts,
  type GoExtractor,
} from "./extract-base.js";
export { extractGoFile } from "./extract-declarations.js";

function walkBinary(ex: GoExtractor, node: Node): void {
  // A flat `base + "a" + "b" + ...` is a left spine in tree-sitter.
  // Walk its operands at one level, in the same order as walkChildren.
  // Read raw fields so parentheses and other operators keep their depth.
  const appendsString = (expression: Node): boolean => {
    if (field(expression, "operator")?.type !== "+") return false;
    const left = field(expression, "left");
    if (
      left?.type !== "binary_expression" ||
      field(left, "operator")?.type !== "+"
    )
      return false;
    const right = field(expression, "right")?.type;
    return (
      right === "interpreted_string_literal" || right === "raw_string_literal"
    );
  };
  if (!appendsString(node)) return walkChildren(ex, node);

  // The left operand is the first child of a binary expression. Stop at the
  // final uncollapsed node, then visit the remaining siblings on the way
  // back up: a loop, so a long spine takes no recursion.
  let spine = node;
  for (
    let left = spine.children[0];
    appendsString(spine) && left?.field === "left";
    left = left.children[0]
  )
    spine = left;
  walkChildren(ex, spine);
  while (spine !== node) {
    const parent = spine.parent!;
    for (const child of parent.children.slice(spine.index + 1))
      if (child.isNamed) walk(ex, child);
    spine = parent;
  }
}

/** Walks a node for links and local scopes. */
export function walk(ex: GoExtractor, node: Node): void {
  if (ex.walkDepth >= MAX_WALK_DEPTH) {
    ex.truncated ??= {
      message: `${position(ex.text, node.startIndex)}: nesting deeper than ${MAX_WALK_DEPTH} levels`,
      range: range(node),
    };
    return;
  }
  ex.walkDepth++;
  try {
    walkNode(ex, node);
  } finally {
    ex.walkDepth--;
  }
}

function walkNode(ex: GoExtractor, node: Node): void {
  if (SCOPES.has(node.type)) {
    scoped(ex, () => walkChildren(ex, node));
    return;
  }
  switch (node.type) {
    case "comment":
      return;
    case "binary_expression":
      return walkBinary(ex, node);
    case "short_var_declaration": {
      const left = named(fieldOf(node, "left"));
      const right = named(fieldOf(node, "right"));
      for (const value of right) walk(ex, value);
      const descs = specDescs(ex, left, null, right);
      const initializers = callInitializers(ex.scopes, right, descs, null);
      left.forEach((name, index) => {
        if (!isName(name)) return;
        // `a, err := …` redeclares nothing already in this scope: it writes it.
        const literal = isFuncLiteral(right, left.length, index);
        if (ex.scopes.at(-1)?.get(name.text)?.k === "ref")
          write(ex, name.text, descs[index]!, literal);
        else
          declare(ex, name.text, descs[index]!, {
            at: name,
            initializer: initializers?.[index],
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
      for (const value of right) walk(ex, value);
      const descs =
        operator === "=" ? specDescs(ex, left, null, right) : undefined;
      left.forEach((target, index) => {
        const name = unparen(target);
        if (isName(name) && lookupLocal(ex.scopes, name.text)?.k === "ref")
          write(
            ex,
            name.text,
            descs ? descs[index]! : null,
            !!descs && isFuncLiteral(right, left.length, index),
          );
        else walk(ex, target);
      });
      return;
    }
    case "inc_statement":
    case "dec_statement": {
      const operand = named(node)[0];
      if (!operand) return;
      const name = unparen(operand);
      if (isName(name) && lookupLocal(ex.scopes, name.text)?.k === "ref")
        write(ex, name.text, null);
      else walk(ex, operand);
      return;
    }
    case "unary_expression": {
      const operand = fieldOf(node, "operand");
      const name = operand ? unparen(operand) : undefined;
      if (node.children[0]?.text === "&" && name && isName(name))
        write(ex, name.text, null);
      walkChildren(ex, node);
      return;
    }
    case "range_clause":
    case "receive_statement": {
      const left = fieldOf(node, "left");
      const right = fieldOf(node, "right");
      if (right) walk(ex, right);
      const defines = node.children.some((child) => child?.text === ":=");
      const source: Desc = right
        ? describe(ex.scopes, right)
        : { k: "unknown" };
      const items = named(left);
      items.forEach((name, index) => {
        if (!isName(name)) return walk(ex, name);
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
          declare(ex, name.text, value, { at: name, initialized: true });
        else if (lookupLocal(ex.scopes, name.text)?.k === "ref")
          write(ex, name.text, null);
        else walk(ex, name);
      });
      return;
    }
    case "type_switch_statement":
      scoped(ex, () => {
        const value = fieldOf(node, "value");
        const initializer = fieldOf(node, "initializer");
        if (initializer) walk(ex, initializer);
        if (value) walk(ex, value);
        // The switch variable has its case's type: one type → that type;
        // several types or default → the switched operand's own description.
        const alias = named(fieldOf(node, "alias")).filter((name) =>
          isName(name),
        );
        const operand: Desc = value
          ? describe(
              ex.scopes,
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
          scoped(ex, () => {
            for (const type of types) walk(ex, type);
            const single =
              types.length === 1 && types[0]!.text !== "nil"
                ? typedValue(ex.scopes, types[0]!)
                : operand;
            for (const name of alias)
              declare(ex, name.text, single, {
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
                walk(ex, item);
          });
        }
      });
      return;
    case "var_declaration":
    case "const_declaration":
      for (const spec of valueSpecs(ex, node)) {
        const names = fieldsOf(spec, "name").filter(
          (item): item is Node => !!item,
        );
        const type = fieldOf(spec, "type");
        const values = named(fieldOf(spec, "value"));
        if (type) walk(ex, type);
        for (const value of values) walk(ex, value);
        const descs = specDescs(ex, names, type, values);
        const initializers = callInitializers(ex.scopes, values, descs, type);
        names.forEach((name, index) =>
          declare(ex, name.text, descs[index]!, {
            at: name,
            initializer: initializers?.[index],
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
          walk(ex, spec);
          continue;
        }
        // A local type is in scope from its declaration to the end of its block,
        // shadows outer names, and is a distinct type per declaration.
        const enclosing = ex.byKey.get(ex.owner)?.identity ?? "file";
        const identity = localIdentity(ex, `${enclosing}.${name.text}`);
        declare(ex, name.text, { k: "localtype", sym: identity });
        typeSpec(ex, spec, identity);
      }
      return;
    case "struct_type":
      // An anonymous struct type (literal, field or variable type).
      return localStruct(ex, node);
    case "func_literal": {
      // Its `return` statements are not the enclosing function's.
      const returns = ex.returns;
      ex.returns = undefined;
      scoped(ex, () => {
        declareParameters(ex, fieldOf(node, "parameters"));
        declareParameters(ex, fieldOf(node, "result"));
        const body = fieldOf(node, "body");
        if (body) walkChildren(ex, body);
      });
      ex.returns = returns;
      return;
    }
    case "return_statement":
      ex.returns?.push(returnedValues(ex, node));
      return walkChildren(ex, node);
    case "parameter_declaration":
    case "variadic_parameter_declaration": {
      const type = fieldOf(node, "type");
      if (type) walk(ex, type);
      return;
    }
    case "field_declaration": {
      const type = fieldOf(node, "type");
      if (type) walk(ex, type);
      return;
    }
    case "keyed_element": {
      const key = fieldOf(node, "key");
      const value = fieldOf(node, "value");
      const keyParts = named(key);
      // `Field: value` keys name struct fields of a type not known here; not linked.
      if (key && !(keyParts.length === 1 && keyParts[0]!.type === "identifier"))
        walk(ex, key);
      if (value) walk(ex, value);
      return;
    }
    case "call_expression":
      return walkCall(ex, node);
    case "type_conversion_expression":
      return walkConversion(ex, node);
    case "selector_expression":
      return walkSelector(ex, node);
    case "identifier":
      return walkIdentifier(ex, node);
    case "nil":
    case "true":
    case "false":
    case "iota":
      // Separate node kinds in the grammar; still shadowable names.
      return walkPredeclared(ex, node, "value");
    case "type_identifier":
      return walkTypeIdentifier(ex, node);
    case "qualified_type": {
      const pkg = fieldOf(node, "package");
      const name = fieldOf(node, "name");
      if (pkg && name)
        addLink(ex, "references", `${pkg.text}.${name.text}`, range(node), {
          t: { q: pkg.text, n: name.text },
        });
      return;
    }
    default:
      walkChildren(ex, node);
  }
}

function walkCall(ex: GoExtractor, node: Node): void {
  const fn = fieldOf(node, "function");
  const typeArguments = fieldOf(node, "type_arguments");
  const args = fieldOf(node, "arguments");
  if (fn) {
    const callee = unparen(fn);
    if (callee.type === "index_expression") {
      // F[int](x) instantiates a generic function; handlers["a"]() calls an element.
      // The grammar cannot tell; resolution can: only function operands are called.
      const operand = fieldOf(callee, "operand");
      addLink(ex, "calls", compact(callee), range(callee), {
        expr: (operand
          ? indexedCallee(
              ex.scopes,
              describe(ex.scopes, operand),
              fieldOf(callee, "index"),
            )
          : { k: "unknown" }) as unknown as Json,
      });
      // The container (or generic function) itself is referenced.
      walk(ex, callee);
    } else if (
      typeArguments &&
      (isName(callee) || callee.type === "selector_expression")
    ) {
      const f = indexedCallee(
        ex.scopes,
        describe(ex.scopes, callee),
        typeArguments,
      );
      addLink(ex, "calls", compact(callee), range(callee), {
        expr: f as unknown as Json,
      });
      // As for an index expression above, the base is also read.
      if (f.k === "inst") walk(ex, callee);
      else {
        const operand = fieldOf(callee, "operand");
        if (operand && operand.type !== "identifier") walk(ex, operand);
      }
    } else if (callee.type === "func_literal") walk(ex, callee);
    else if (isName(callee)) {
      const bound = lookupLocal(ex.scopes, callee.text);
      if (
        !bound &&
        (PREDECLARED_TYPES.has(callee.text) ||
          PREDECLARED_VALUES.has(callee.text))
      ) {
        // Conversion to a predeclared type such as string(b): not a call, unless
        // a package declaration named `string` shadows it.
        walkPredeclared(ex, callee, "call");
      } else {
        addLink(ex, "calls", callee.text, range(callee), {
          expr: (bound ?? { k: "name", n: callee.text }) as unknown as Json,
          // Stable parse fact; `analyze` sets `builtin` only when no package
          // declaration of this name shadows the builtin.
          ...(!bound && BUILTIN_FUNCTIONS.has(callee.text)
            ? { builtinName: true }
            : {}),
        });
        if (bound?.k === "ref")
          ex.localCalls.push({
            link: ex.links.at(-1)!,
            binding: bound.b as Binding,
          });
      }
    } else if (callee.type === "selector_expression") {
      const operand = fieldOf(callee, "operand");
      addLink(ex, "calls", compact(callee), range(callee), {
        expr: describe(ex.scopes, callee) as unknown as Json,
      });
      if (operand && unparen(operand).type !== "identifier") walk(ex, operand);
    } else if (predeclaredPointer(ex, callee)) {
      // `(*byte)(p)`: a conversion to a pointer to a predeclared type, as
      // `byte(p)` is to the type (linked only where a package declares it).
      walkPredeclared(ex, predeclaredPointer(ex, callee)!, "call");
    } else {
      // Not described (`(*p.T)(x)`, `f()()`): keeps what is written in it.
      addLink(ex, "calls", compact(callee), range(callee), {
        expr: undescribed(ex.scopes, callee) as unknown as Json,
      });
      walk(ex, callee);
    }
  }
  if (typeArguments) walk(ex, typeArguments);
  if (args) walk(ex, args);
}

function returnedValues(ex: GoExtractor, node: Node): ReturnedValue[] {
  return named(named(node)[0]).map((item): ReturnedValue => {
    const value = unparen(item);
    if (value.type === "func_literal") return "literal";
    const bound = lookupLocal(ex.scopes, value.text);
    if (value.type === "nil") return bound ? "other" : "nil";
    return value.type === "identifier" && bound?.k === "ref"
      ? (bound.b as Binding)
      : "other";
  });
}

/** The unbound predeclared type name under one or more `*` of a callee, `(*byte)`. */
function predeclaredPointer(ex: GoExtractor, callee: Node): Node | undefined {
  let current = callee;
  let stars = 0;
  for (;;) {
    const operand =
      current.type === "unary_expression" && current.children[0]?.text === "*"
        ? fieldOf(current, "operand")
        : undefined;
    if (!operand) break;
    current = unparen(operand);
    stars++;
  }
  return stars &&
    current.type === "identifier" &&
    PREDECLARED_TYPES.has(current.text) &&
    !lookupLocal(ex.scopes, current.text)
    ? current
    : undefined;
}

function walkConversion(ex: GoExtractor, node: Node): void {
  const type = fieldOf(node, "type");
  const operand = fieldOf(node, "operand");
  const args =
    type?.type === "generic_type" ? fieldOf(type, "type_arguments") : null;
  const base = args ? fieldOf(type, "type") : type;
  const f = base ? conversionCallee(ex.scopes, base, args) : null;
  if (base && f) {
    addLink(ex, "calls", compact(base), range(base), {
      expr: f as unknown as Json,
    });
    // The grammar gives the base a type node even for table[key](v).
    // Use its expression so a variable can resolve. Locals have no symbol.
    if (f.k === "inst" && f.x.k !== "ref")
      addLink(ex, "references", compact(base), range(base), {
        expr: f.x as unknown as Json,
      });
    if (args) walk(ex, args);
  } else if (type) walk(ex, type);
  if (operand) walk(ex, operand);
}

function walkSelector(ex: GoExtractor, node: Node): void {
  const operand = fieldOf(node, "operand");
  if (!operand) return walkChildren(ex, node);
  const desc = describe(ex.scopes, node);
  const root = rootKind(desc);
  // Field/method values on values of unknown type are not linked.
  if (!["local", "unknown", "localtype", "opaque"].includes(root))
    addLink(ex, "references", compact(node), range(node), {
      expr: desc as unknown as Json,
    });
  if (unparen(operand).type !== "identifier") walk(ex, operand);
}

/** A use of a predeclared name: a link only if a package declaration shadows it. */
function walkPredeclared(
  ex: GoExtractor,
  node: Node,
  kind: "value" | "type" | "call",
): void {
  // A local of that name is in scope: not the predeclared identifier, not linked.
  if (lookupLocal(ex.scopes, node.text)) return;
  (ex.fact.predeclared ??= []).push({
    n: node.text,
    k: kind,
    s: node.startIndex,
    e: node.endIndex,
    src: ex.owner,
  });
}

function walkIdentifier(ex: GoExtractor, node: Node): void {
  const name = node.text;
  if (name === "_" || lookupLocal(ex.scopes, name)) return;
  if (
    PREDECLARED_VALUES.has(name) ||
    PREDECLARED_TYPES.has(name) ||
    BUILTIN_FUNCTIONS.has(name)
  )
    return walkPredeclared(ex, node, "value");
  addLink(ex, "references", name, range(node), {
    expr: { k: "name", n: name },
  });
}

function walkTypeIdentifier(ex: GoExtractor, node: Node): void {
  const name = node.text;
  if (lookupLocal(ex.scopes, name)) return;
  if (PREDECLARED_TYPES.has(name) || PREDECLARED_VALUES.has(name))
    return walkPredeclared(ex, node, "type");
  addLink(ex, "references", name, range(node), { t: { n: name } });
}
