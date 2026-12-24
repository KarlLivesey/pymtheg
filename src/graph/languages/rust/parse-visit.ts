// SPDX-License-Identifier: MIT
// The scoped AST pass: one walk that records every declared item as a symbol
// and every import, macro, call, value and type reference as a link, with the
// lexical scope, owner, enclosing function and impl it is written in.
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import { parentOf } from "./parse-parents.js";
import {
  argumentCalls,
  isMacroItemKeyword,
  macroInput,
} from "./macro-rules.js";
import { isScopeNeutralMacro } from "./macro-rules-tokens.js";
import { createCallLinks } from "./parse-calls.js";
import type { ParseContext } from "./parse-context.js";
import { itemData } from "./parse-item-data.js";
import { meta, payloads } from "./parse-meta.js";
import {
  compact,
  field,
  kinds,
  lexicalItemContainer,
  neutralMacro,
  span,
  tailMacro,
} from "./parse-syntax.js";

export function createVisitor(cx: ParseContext) {
  const {
    result,
    bindings,
    lexicalScopes,
    blockNumbers,
    opaqueCrateAliases,
    opaqueItemScopes,
    standardMacroScopes,
  } = cx;
  const { attributesOn, conditionsOn, effectiveAttributes, procMacro } =
    cx.attributes;
  const { link, imports, setActiveConditions } = cx.linker;
  const { genericBindings, genericShadow } = cx.memo;
  const { localData, typeParameterData } = cx.locals;
  const { tokenCall, callLinks } = createCallLinks(cx);
  function visit(
    n: Node,
    owner: string,
    scope: string,
    fn: Node | null,
    implType: string,
    moduleScope = "",
    conditions: string[] = [],
  ) {
    conditions = conditionsOn(n);
    setActiveConditions(conditions);
    // Signature types are outside the function body item's scope. Preserve
    // the annotation's namespace so a later local type cannot retarget it.
    const body = fn && field(fn, "body");
    if (fn && body && n.startIndex < body.startIndex)
      scope = lexicalScopes.get(fn.id) ?? scope;
    lexicalScopes.set(n.id, scope);
    let implNode: Node | null = n;
    while (implNode && implNode.type !== "impl_item")
      implNode = parentOf(implNode);
    const implScope = implNode ? (lexicalScopes.get(implNode.id) ?? "") : "";
    let nextOwner = owner,
      nextScope = scope,
      nextFn = fn,
      nextImpl = implType;
    if (n.type === "block" && parentOf(n)?.type !== "function_item") {
      const index = blockNumbers.get(scope) ?? 0;
      blockNumbers.set(scope, index + 1);
      scope = `${scope}::$block${index}`;
      nextScope = scope;
    }
    const kind = kinds[n.type];
    if (kind) {
      const nameNode = field(n, "name");
      const type = field(n, "type");
      const trait = field(n, "trait");
      const transformations =
        n.type === "function_item"
          ? attributesOn(n).flatMap((a) => procMacro(meta(a), n))
          : [];
      const transformed =
        transformations.length === 1 && !transformations[0]!.conditional
          ? transformations[0]
          : undefined;
      const name =
        n.type === "impl_item"
          ? `impl${field(n, "type_parameters") ? compact(field(n, "type_parameters")!.text) : ""} ${trait ? compact(trait.text) + " for " : ""}${type ? compact(type.text) : "?"}`
          : nameNode
            ? compact(nameNode.text)
            : undefined;
      if (name) {
        const key = `item:${n.startIndex}`;
        const identity = scope ? `${scope}::${name}` : name;
        const actualKind =
          kind === "function" &&
          (parentOf(parentOf(n))?.type === "impl_item" ||
            parentOf(parentOf(n))?.type === "trait_item")
            ? "method"
            : kind;
        const attributeNodes = attributesOn(n);
        const attrs = attributeNodes.map((a) => a.text);
        setActiveConditions(conditions);
        result.symbols.push({
          key,
          name,
          kind: actualKind,
          identity,
          range: span(n),
          data: itemData(cx, n, {
            actualKind,
            scope,
            moduleScope,
            conditions,
            nameNode,
            type,
            trait,
            transformations,
            transformed,
            attrs,
          }),
        });
        link(n, owner, scope, "contains", name, { key });
        nextOwner = key;
        nextScope = identity;
        if (n.type === "impl_item") {
          nextImpl = type?.text ?? "";
          if (trait) link(trait, key, scope, "implements", compact(trait.text));
        }
        if (n.type === "function_item" || n.type === "function_signature_item")
          nextFn = n;
        if (n.type === "mod_item" && !field(n, "body"))
          link(n, key, scope, "modules", name, { key });
      }
    }
    if (n.type === "extern_crate_declaration") {
      const name = field(n, "name");
      if (name)
        link(name, owner, scope, "imports", compact(name.text), {
          alias: field(n, "alias")?.text ?? name.text,
          externCrate: true,
          macroUseRequests: effectiveAttributes(n)
            .filter((a) => a.meta.name === "macro_use")
            .map((a) => ({
              conditions: a.guards,
              names: a.meta.args
                ? payloads(a.meta.args).map((x) => x.name)
                : null,
            })),
          visibility:
            n.namedChildren.find((c) => c.type === "visibility_modifier")
              ?.text ?? "private",
        });
      const alias = field(n, "alias")?.text;
      if (
        alias &&
        ["std", "core"].includes(alias) &&
        field(n, "name")?.text !== alias
      )
        opaqueCrateAliases.push(alias);
    }
    if (n.type === "use_declaration") {
      imports(
        field(n, "argument")!,
        owner,
        scope,
        n.namedChildren.find((c) => c.type === "visibility_modifier")?.text ??
          "private",
        conditions,
      );
      return;
    }
    if (n.type === "macro_definition") return;
    if (n.type === "macro_invocation") {
      const m = field(n, "macro");
      const group = n.namedChildren.find((c) => c.type === "token_tree");
      const container =
        parentOf(n)?.type === "expression_statement"
          ? parentOf(parentOf(n)!)
          : parentOf(n);
      const itemPosition = !tailMacro(n) && lexicalItemContainer(container);
      const input = itemPosition && group ? macroInput([group]) : { names: [] };
      if (m)
        link(m, owner, scope, "macros", compact(m.text), {
          genericBindings: genericBindings(fn ?? n),
          // Its value is dropped (not a standard macro's: that has one text).
          ...(!isScopeNeutralMacro(compact(m.text)) &&
          parentOf(n)?.type === "expression_statement" &&
          parentOf(n)!.children.at(-1)?.type === ";"
            ? { statement: true }
            : {}),
          ...(input.names.some(isMacroItemKeyword)
            ? { macroInputCanSupplyItemKeyword: true }
            : {}),
        });
      if (m && group)
        for (const call of argumentCalls({
          name: compact(m.text),
          nameNode: m,
          group,
        }))
          tokenCall(call, owner, scope, fn, implType, implNode, implScope);
      if (itemPosition)
        if (neutralMacro(n))
          standardMacroScopes.push({
            name: compact(m!.text),
            scope,
            start: m!.startIndex,
            ...(input.names.length || "mayIntroduceUnknownNames" in input
              ? { input }
              : {}),
            // Only a block statement can bind locals that the
            // conservative binding facts (stdFallback*) describe.
            ...(container?.type === "block" ? { block: true } : {}),
          });
        else opaqueItemScopes.add(scope);
      return;
    }
    if (n.type === "call_expression")
      callLinks(n, owner, scope, fn, implType, implNode, implScope);
    if (
      ["identifier", "scoped_identifier", "self"].includes(n.type) &&
      n.text !== "_" &&
      parentOf(n) &&
      [
        "arguments",
        "block",
        "expression_statement",
        "return_expression",
        "array_expression",
        "tuple_expression",
        "binary_expression",
        "reference_expression",
        "assignment_expression",
        "match_arm",
        "field_initializer",
        "struct_expression",
        "let_declaration",
        "if_expression",
        "match_expression",
      ].includes(parentOf(n)!.type) &&
      field(parentOf(n)!, "pattern")?.id !== n.id &&
      field(parentOf(n)!, "name")?.id !== n.id &&
      !(
        parentOf(n)!.type === "match_arm" &&
        field(parentOf(n)!, "value")?.id !== n.id
      )
    ) {
      const b = fn ? bindings(fn, n, n.text.split("::")[0]!) : null;
      const old = fn ? bindings(fn, n, n.text.split("::")[0]!, true) : null;
      link(n, owner, scope, "values", compact(n.text), {
        ...(old?.blocked.has(compact(n.text.split("::")[0]!)) &&
        !b?.blocked.has(compact(n.text.split("::")[0]!))
          ? { stdFallbackBlocked: true }
          : {}),
        implType,
        implScope,
        blocked:
          n.type === "self" ||
          !!b?.blocked.has(compact(n.text.split("::")[0]!)) ||
          genericShadow(n, n.text.split("::")[0]!),
        ...(n.type === "scoped_identifier"
          ? {}
          : (() => {
              const local = localData(fn, owner, n, n.text);
              return local.localBinding ||
                b?.blocked.has(compact(n.text)) ||
                !genericShadow(n, n.text)
                ? local
                : typeParameterData(n, n.text, "value");
            })()),
      });
    }
    // Outermost type paths only; don't treat declaration names as references.
    if (
      [
        "type_identifier",
        "scoped_type_identifier",
        ...(n.type === "identifier" &&
        parentOf(n)?.type === "tuple_struct_pattern" &&
        field(parentOf(n)!, "type")?.id === n.id
          ? ["identifier"]
          : []),
        ...(n.type === "scoped_identifier" &&
        (/pattern/.test(parentOf(n)?.type ?? "") ||
          // C-21: a qualified turbofish pattern head (`a::S::<T> { .. }`,
          // `a::S::<T>(..)`) sits under the pattern's generic_type.
          (parentOf(n)?.type === "generic_type" &&
            field(parentOf(n)!, "type")?.id === n.id &&
            /pattern/.test(parentOf(parentOf(n))?.type ?? "") &&
            field(parentOf(parentOf(n))!, "type")?.id === parentOf(n)!.id))
          ? ["scoped_identifier"]
          : []),
      ].includes(n.type) &&
      parentOf(n)?.type !== "scoped_type_identifier" &&
      (field(parentOf(n) ?? n, "name")?.id !== n.id ||
        parentOf(n)?.type === "struct_expression") &&
      parentOf(n)?.type !== "type_parameter"
    ) {
      link(n, nextOwner, scope, "types", compact(n.text), {
        implType: nextImpl,
        implScope,
        blocked: genericShadow(n, n.text.split("::")[0]!),
        ...(n.type === "type_identifier" && genericShadow(n, n.text)
          ? typeParameterData(n, n.text, "type")
          : {}),
      });
    }
    for (const c of n.namedChildren)
      visit(
        c,
        nextOwner,
        nextScope,
        n.type === "mod_item" ? null : nextFn,
        n.type === "mod_item" ? "" : nextImpl,
        n.type === "mod_item" ? nextScope : moduleScope,
        conditions,
      );
  }
  return visit;
}
