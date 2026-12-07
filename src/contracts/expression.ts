// SPDX-License-Identifier: MIT
import { formatDuration } from "../language/lexer.js";
import type { Expr } from "../language/ast.js";
import { assertNever } from "../shared/identity.js";

/** Display the parsed expression deterministically; do not reparse or evaluate it. */
export function contractExpression(expr: Expr): string {
  switch (expr.kind) {
    case "literal":
      if (expr.duration && typeof expr.value === "bigint")
        return formatDuration(expr.value);
      return expr.value === null
        ? "unit"
        : typeof expr.value === "string"
          ? JSON.stringify(expr.value)
          : String(expr.value);
    case "name":
      return expr.name;
    case "field":
      return `${contractExpression(expr.base)}.${expr.name}`;
    case "call":
      return `${
        expr.receiver
          ? `${contractExpression(expr.receiver)}.${expr.name.slice(expr.name.lastIndexOf(".") + 1)}`
          : expr.name
      }(${expr.args
        .map(
          (arg) =>
            `${arg.mode === "value" ? "" : arg.mode + " "}${contractExpression(arg.expr)}`,
        )
        .join(", ")})`;
    case "record":
      return `${expr.name} { ${[
        ...expr.fields.map(
          (field) => `${field.name}: ${contractExpression(field.value)}`,
        ),
        ...(expr.base ? [".." + contractExpression(expr.base)] : []),
      ].join(", ")} }`;
    case "list":
      return `[${expr.items.map(contractExpression).join(", ")}]`;
    case "quantifier":
      return `${expr.op}(${expr.binder.name} in ${contractExpression(expr.binder.size)}, ${contractExpression(expr.body)})`;
    case "index":
      return `${contractExpression(expr.base)}[${contractExpression(expr.index)}]`;
    case "slice":
      return `${contractExpression(expr.base)}[${expr.from ? contractExpression(expr.from) : ""}..${expr.to ? contractExpression(expr.to) : ""}]`;
    case "unary":
      return `(${expr.op}${contractExpression(expr.expr)})`;
    case "binary":
      return `(${contractExpression(expr.left)} ${expr.op} ${contractExpression(expr.right)})`;
    case "unknown":
      return `unknown ${JSON.stringify(expr.reason)}`;
    case "if":
      return `(if ${contractExpression(expr.test)} { ${contractExpression(expr.yes)} } else { ${contractExpression(expr.no)} })`;
    case "match":
      return `(match ${contractExpression(expr.expr)} { ${expr.arms
        .map(
          (arm) =>
            `${arm.tag}${arm.binding ? `(${arm.binding})` : ""} => ${contractExpression(arm.value)}`,
        )
        .join(", ")} })`;
    default:
      return assertNever(expr);
  }
}
