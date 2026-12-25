// SPDX-License-Identifier: MIT
// The data a declared Rust item's symbol carries: cfg gates, attribute
// context, proc-macro roles and the written signature, field, module-path,
// alias and impl facts the resolver reads.
import {
  descendantsOfType,
  type SyntaxNode as Node,
} from "../../syntax-tree.js";
import { parentOf } from "./parse-parents.js";
import type { Json } from "../../types.js";
import { implies, possible, writtenConditions } from "./cfg.js";
import { macroProfile } from "./macro-rules.js";
import { macroInput } from "./macro-rules-scope.js";
import { boundPaths, implPredicates } from "./parse-bounds.js";
import type { ParseContext } from "./parse-context.js";
import { arity, compact, field, receiverInfo } from "./parse-syntax.js";

// Rust's directory ownership changes across block-local modules.
// Record the class only for file declarations; inline text stays written
// in the same file, while descendants in other files inherit uncertainty.
function blockModuleLocation(
  n: Node,
  explicitConditionsOn: (n: Node) => string[],
): "inline" | "direct" | undefined {
  if (
    n.type !== "mod_item" ||
    field(n, "body") ||
    !possible(explicitConditionsOn(n))
  )
    return;
  let inlineAncestor = false,
    blockAncestor = false;
  for (let a = parentOf(n); a && a.type !== "source_file"; a = parentOf(a)) {
    // Inline module bodies are declaration_list nodes, not blocks.
    // A real block between an inline module and its module scope makes
    // it block-local, regardless of the expression/item owning the block.
    if (a.type === "mod_item") inlineAncestor = true;
    if (a.type === "block") {
      blockAncestor = true;
      if (inlineAncestor) return "inline";
    }
  }
  return blockAncestor ? "direct" : undefined;
}

export type ProcMacroRole = {
  kind: string;
  name?: string | undefined;
  conditional: boolean;
};

/**
 * The types of a tuple's fields from the first under a cfg on. Where one is
 * absent the later ones move up, so with each condition on or off any of
 * these types can be at the place of another.
 */
function tupleVersions(list: Node, conditionsOn: (n: Node) => string[]) {
  const outer = conditionsOn(list);
  const gates = new Map<string, string[]>();
  const types: string[] = [];
  // Attributes stand before the field's visibility, where it has one.
  let first: Node | undefined;
  for (const c of list.namedChildren) {
    if (c.type === "attribute_item" || c.type.endsWith("comment")) continue;
    first ??= c;
    if (c.type === "visibility_modifier") continue;
    const own = conditionsOn(first).filter((each) => !outer.includes(each));
    first = undefined;
    if (own.length) gates.set(own.join(), own);
    if (gates.size) types.push(c.text);
  }
  return [...gates].flatMap(([name, own]) =>
    [own, [`not(all(${own.join(",")}))`]].flatMap((conditions) =>
      types.map((text) => ({
        name,
        text,
        conditions: [...outer, ...conditions],
      })),
    ),
  );
}

/** What the code of an item asks of its build. */
function bodyConditions(n: Node, kind: string) {
  const body =
    kind === "macro" ? n : (field(n, "body") ?? field(n, "value") ?? undefined);
  const asked = body?.text.includes("cfg") ? writtenConditions(body.text) : [];
  return asked.length ? { bodyConditions: asked } : {};
}

/** What the functions and closures a function takes are given. */
function takes(n: Node) {
  const given = n.children
    .filter((c) => /parameters|where_clause/.test(c.type))
    .flatMap((c) => descendantsOfType(c, "function_type"))
    .map((c) => field(c, "parameters")?.text ?? "()");
  return given.length ? { takes: given.join() } : {};
}

/** A type's parameters, lifetimes aside, each with what it is where it is
 * left out: empty for one that has to be written. */
function typeDefaults(n: Node) {
  const defaults = field(n, "type_parameters")!
    .namedChildren.filter((p) => p.type !== "lifetime_parameter")
    .map((p) => [
      compact((field(p, "name") ?? p).text),
      field(p, "default_type")?.text ?? "",
    ]);
  return defaults.some(([, text]) => text) ? { typeDefaults: defaults } : {};
}

export function itemData(
  cx: ParseContext,
  n: Node,
  item: {
    actualKind: string;
    scope: string;
    moduleScope: string;
    conditions: string[];
    nameNode: Node | null;
    type: Node | null;
    trait: Node | null;
    transformations: ProcMacroRole[];
    transformed: ProcMacroRole | undefined;
    attrs: string[];
  },
): Json {
  const {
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
  } = item;
  const {
    attributesOn,
    conditionsOn,
    effectiveAttributes,
    explicitConditionsOn,
    macroUseConditions,
    modulePath,
    noImplicitPrelude,
  } = cx.attributes;
  const { attributeContext, presenceAttributes } = cx.contexts;
  const { argumentSyntax, genericBindings } = cx.memo;
  return {
    scope,
    moduleScope,
    conditions,
    ...attributeContext(n),
    ...(transformations.length
      ? {
          procMacroKinds: transformations.map((p) => p.kind),
          ...(transformed
            ? {
                sourceFunctionName: nameNode?.text ?? "",
                semanticKind: "macro",
                exportedMacroName: transformed.name ?? nameNode?.text ?? "",
              }
            : {
                namespaceUnverified: true,
                exportedMacroNames: transformations.flatMap((p) =>
                  p.name ? [p.name] : [],
                ),
              }),
        }
      : {}),
    ...(presenceAttributes(n).length
      ? { opaqueItemAttributes: presenceAttributes(n) }
      : {}),
    // A type with type or const parameters names several types.
    ...(["struct_item", "enum_item", "union_item"].includes(n.type) &&
    field(n, "type_parameters")?.namedChildren.some(
      (p) => p.type !== "lifetime_parameter",
    )
      ? { typeGeneric: true, ...typeDefaults(n) }
      : {}),
    ...(["struct", "variant"].includes(actualKind)
      ? {
          constructorForm: n.namedChildren.some(
            (c) => c.type === "field_declaration_list",
          )
            ? "named"
            : n.namedChildren.some(
                  (c) => c.type === "ordered_field_declaration_list",
                )
              ? "tuple"
              : "unit",
        }
      : {}),
    // Written supertraits, whose methods a bound on this trait also brings.
    ...(n.type === "trait_item"
      ? {
          // A trait with type or const parameters can have several impls
          // for one type (`From<u8>`, `From<u16>`).
          ...(field(n, "type_parameters")?.namedChildren.some(
            (p) => p.type !== "lifetime_parameter",
          )
            ? { traitGeneric: true }
            : {}),
          supertraits: [
            ...boundPaths(field(n, "bounds")),
            ...n.namedChildren
              .filter((c) => c.type === "where_clause")
              .flatMap((w) => w.namedChildren)
              .filter((p) => compact(field(p, "left")?.text ?? "") === "Self")
              .flatMap((p) => boundPaths(field(p, "bounds"))),
          ],
        }
      : {}),
    ...(/^(?:function|method|const|static|macro)$/.test(actualKind)
      ? bodyConditions(n, actualKind)
      : {}),
    // C-10: written signature and field types for receiver typing.
    ...(actualKind === "function" || actualKind === "method"
      ? {
          returnType: field(n, "return_type")?.text ?? "",
          ...takes(n),
          signatureGenerics: genericBindings(n),
          ...(n.namedChildren.some(
            (c) =>
              c.type === "function_modifiers" &&
              c.children.some((x) => x.type === "async"),
          )
            ? { async: true }
            : {}),
        }
      : {}),
    // Field types of a struct, and of an enum variant (for patterns).
    ...(n.type === "struct_item" || n.type === "enum_variant"
      ? (() => {
          const named = n.namedChildren.find(
              (c) => c.type === "field_declaration_list",
            ),
            ordered = n.namedChildren.find(
              (c) => c.type === "ordered_field_declaration_list",
            );
          const gated = (c: Node) =>
            attributesOn(c).some((a) => /\bcfg/.test(a.text));
          const visibility = (c: Node) =>
            c.namedChildren.find((x) => x.type === "visibility_modifier")
              ?.text ?? "private";
          const fields: Json[] = named
            ? named.namedChildren
                .filter(
                  (c) =>
                    c.type === "field_declaration" &&
                    !gated(c) &&
                    field(c, "name") &&
                    field(c, "type"),
                )
                .map((c) => [
                  compact(field(c, "name")!.text),
                  field(c, "type")!.text,
                  visibility(c),
                ])
            : [];
          if (ordered) {
            let index = 0,
              blocked = false;
            let pending: Node[] = [];
            for (const c of ordered.namedChildren) {
              if (c.type === "attribute_item") {
                blocked ||= /\bcfg/.test(c.text);
                continue;
              }
              if (c.type === "visibility_modifier") {
                pending.push(c);
                continue;
              }
              if (c.type.endsWith("comment")) continue;
              // A cfg-gated tuple field shifts later indices.
              if (blocked) break;
              fields.push([
                String(index++),
                c.text,
                pending[0]?.text ?? "private",
              ]);
              pending = [];
            }
          }
          // C-43 design B: named fields under a cfg, which a
          // method or field through this type may meet in
          // another configuration.
          const gatedFields = named
            ? named.namedChildren
                .filter(
                  (c) =>
                    c.type === "field_declaration" &&
                    gated(c) &&
                    field(c, "name"),
                )
                .map((c) => compact(field(c, "name")!.text))
            : [];
          // One written once per build has a type for each.
          const fieldVersions = (named?.namedChildren ?? []).flatMap((c) => {
            const name = compact(field(c, "name")?.text ?? "");
            return gatedFields.indexOf(name) !== gatedFields.lastIndexOf(name)
              ? [
                  {
                    name,
                    text: field(c, "type")?.text ?? "",
                    conditions: conditionsOn(c),
                  },
                ]
              : [];
          });
          if (ordered)
            fieldVersions.push(...tupleVersions(ordered, conditionsOn));
          return {
            fields,
            ...(gatedFields.length ? { gatedFields } : {}),
            ...(fieldVersions.length ? { fieldVersions } : {}),
            typeGenerics:
              field(
                n.type === "enum_variant" ? (parentOf(parentOf(n)) ?? n) : n,
                "type_parameters",
              )?.namedChildren.map((p) =>
                compact((field(p, "name") ?? field(p, "left") ?? p).text),
              ) ?? [],
          };
        })()
      : {}),
    ...(actualKind === "method"
      ? {
          arity: arity(field(n, "parameters")).maximum,
          arityMinimum: arity(field(n, "parameters")).minimum,
          receiverKind: receiverInfo(n).kind,
          receiverConditions: (() => {
            const p = field(n, "parameters")?.namedChildren.find(
              (p) =>
                p.type === "self_parameter" ||
                field(p, "pattern")?.type === "self",
            );
            return p ? conditionsOn(p) : [];
          })(),
          receiverSyntax: receiverInfo(n).syntax,
          receiverType: receiverInfo(n).type,
          receiverMutable: receiverInfo(n).mutable,
          defaultBody: !!field(n, "body"),
        }
      : {}),
    ...(actualKind === "macro"
      ? {
          macroRules: true,
          macroProfile: macroProfile(n) as unknown as Json,
          // What its arms write: another version of it may write other items.
          macroNames: macroInput(
            n.namedChildren.flatMap((rule) => field(rule, "right") ?? []),
          ).names,
          macroExportConditions: effectiveAttributes(n)
            .filter((a) => a.meta.name === "macro_export")
            .map((a) => a.guards),
          // `#[macro_export(local_inner_macros)]`: every bare
          // macro name in the transcriber means `$crate::name`.
          ...(effectiveAttributes(n).some(
            (a) =>
              a.meta.name === "macro_export" &&
              /\blocal_inner_macros\b/.test(a.meta.args?.text ?? ""),
          )
            ? { localInnerMacros: true }
            : {}),
        }
      : {}),
    visibility:
      actualKind === "macro" &&
      effectiveAttributes(n).some(
        (a) =>
          a.meta.name === "macro_export" &&
          a.guards.every((c) => implies(explicitConditionsOn(n), c)),
      )
        ? "pub"
        : (n.namedChildren.find((c) => c.type === "visibility_modifier")
            ?.text ??
          (n.type === "enum_variant" ||
          parentOf(parentOf(n))?.type === "trait_item"
            ? "inherited"
            : "private")),
    attributes: attrs,
    ...(actualKind === "method"
      ? {
          receiver:
            field(n, "parameters")?.namedChildren.some(
              (p) =>
                p.type === "self_parameter" ||
                field(p, "pattern")?.type === "self",
            ) ?? false,
        }
      : {}),
    ...(n.type === "mod_item"
      ? {
          inline: !!field(n, "body"),
          ...(() => {
            const location = blockModuleLocation(n, explicitConditionsOn);
            return location ? { blockModuleLocation: location } : {};
          })(),
          macroUseConditions: macroUseConditions(n),
          ...(noImplicitPrelude(n) ? { noImplicitPrelude: true } : {}),
          ...modulePath(n),
        }
      : {}),
    // A const or static's written type, which types the value at its uses.
    ...(n.type === "const_item" || n.type === "static_item"
      ? {
          valueType: field(n, "type")?.text ?? "",
          ...(n.namedChildren.some((c) => c.type === "mutable_specifier")
            ? { staticMutable: true }
            : {}),
        }
      : {}),
    ...(n.type === "type_item"
      ? {
          aliasType:
            type?.type === "tuple_type" &&
            type.namedChildren.length === 1 &&
            !type.children.some((c) => c.type === ",")
              ? type.namedChildren[0]!.text
              : (type?.text ?? ""),
          aliasShape:
            type?.type === "tuple_type" &&
            type.namedChildren.length === 1 &&
            !type.children.some((c) => c.type === ",")
              ? "parenthesized_type"
              : (type?.type ?? ""),
          generics:
            field(n, "type_parameters")?.namedChildren.map((p) =>
              compact(field(p, "name")?.text ?? p.text),
            ) ?? [],
          // C-10: written defaults (`type Result<T = ()>`).
          genericDefaults:
            field(n, "type_parameters")?.namedChildren.map(
              (p) =>
                (field(p, "default_type") ?? field(p, "value"))?.text ?? null,
            ) ?? [],
        }
      : {}),
    ...(n.type === "impl_item"
      ? {
          implType: type?.text ?? "",
          universal:
            !!type &&
            type.type === "generic_type" &&
            (() => {
              const parameters =
                field(n, "type_parameters")
                  ?.namedChildren.filter((p) => p.type !== "lifetime_parameter")
                  .map((p) => compact(field(p, "name")?.text ?? p.text)) ?? [];
              const args =
                field(type, "type_arguments")
                  ?.namedChildren.filter((c) => c.type !== "lifetime")
                  .map((c) => compact(c.text)) ?? [];
              return (
                parameters.length > 0 &&
                new Set(args).size === args.length &&
                parameters.length === args.length &&
                parameters.every((p, i) => p === args[i])
              );
            })(),
          bounded:
            !!n.namedChildren.find((c) => c.type === "where_clause") ||
            !!(
              field(n, "type_parameters") &&
              descendantsOfType(field(n, "type_parameters")!, "trait_bounds")
                .length
            ),
          ...(() => {
            const predicates = implPredicates(n);
            return predicates
              ? {
                  implBounds: predicates.bounds,
                  implUnsized: predicates.unsized,
                }
              : {};
          })(),
          argumentSyntax: argumentSyntax(type),
          trait: trait?.text ?? "",
          generics:
            field(n, "type_parameters")?.namedChildren.map((p) =>
              compact(field(p, "name")?.text ?? p.text),
            ) ?? [],
        }
      : {}),
  };
}
