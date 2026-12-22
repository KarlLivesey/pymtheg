// SPDX-License-Identifier: MIT
// Lexical binding evidence inside one function: which local, parameter or
// block item a name means at a node, and what written type it has.
import {
  descendantsOfType,
  type SyntaxNode as Node,
} from "../../syntax-tree.js";
import { parentOf } from "./parse-parents.js";
import { implies } from "./cfg.js";
import { knownAttributeName } from "./parse-attribute-rules.js";
import type { AttributeAnalysis } from "./parse-attributes.js";
import { meta, type Meta } from "./parse-meta.js";
import {
  compact,
  field,
  neutralMacro,
  patternNames,
  tailMacro,
  useNames,
} from "./parse-syntax.js";

export type ReceiverType = {
  name: string;
  scope: string;
  borrow: string;
  mutable: boolean;
  argumentSyntax: string;
};
// Build lexical binding evidence once per function. Each query visits only
// its ancestor scopes and binary-searches the requested name's activations.
export type Binding = {
  pattern: Node;
  type: Node | null;
  start: number;
  order: number;
  macro?: boolean;
  item?: boolean;
  /** Written by a block `use`. */
  imported?: true;
  conditions?: string[];
  /** The binding's own identifier in its pattern. */
  node?: Node;
};
type BindingScopes = Map<number, Map<string, Binding[]>>;
export type BindingFacts = {
  blocked: Set<string>;
  types: Map<string, ReceiverType>;
  invalidated: boolean;
  /** Invalidated only by generation in blocks inside the binding's region. */
  invalidatedInside?: boolean;
  conditional: Set<string>;
  binding?: Binding | undefined;
};
export type Bindings = (
  root: Node,
  at: Node,
  name: string,
  conservative?: boolean,
  /** Leave a block import in the binding's own block or outside it to the
   * resolver, which looks the name up where it is used. */
  importsChecked?: boolean,
) => BindingFacts;

export function createBindings(
  attributes: AttributeAnalysis,
  argumentSyntax: (type: Node | null) => string,
  lexicalScopes: Map<number, string>,
): Bindings {
  const { applications, attributesOn, conditionsOn, shadowed, viable } =
    attributes;
  const bindingAttributeOpaque = (m: Meta, n: Node): boolean =>
    applications(m, n).some(
      (a) =>
        a.meta.name === "derive" ||
        !knownAttributeName(a.meta.name, shadowed(a.meta.name, n)),
    );
  function bindingType(n: Node): Node | null {
    return attributesOn(n).some((a) => bindingAttributeOpaque(meta(a), n))
      ? null
      : field(n, "type");
  }
  const bindingCache = new Map<string, BindingScopes>();
  // C-10: references at one node ask the same question more than once.
  const bindingAnswers = new Map<string, BindingFacts>();
  function bindings(
    root: Node,
    at: Node,
    name: string,
    conservative = false,
    importsChecked = false,
  ): BindingFacts {
    const key = `${root.id}|${at.id}|${compact(name)}|${conservative}|${importsChecked}`;
    let answer = bindingAnswers.get(key);
    if (!answer) {
      answer = bindingsUncached(root, at, name, conservative, importsChecked);
      bindingAnswers.set(key, answer);
    }
    return answer;
  }
  function bindingsUncached(
    root: Node,
    at: Node,
    name: string,
    conservative = false,
    importsChecked = false,
  ): BindingFacts {
    name = compact(name);
    let scopes = bindingCache.get(`${root.id}|${conservative}`);
    if (!scopes) {
      scopes = new Map();
      let order = 0;
      const add = (
        pattern: Node | null,
        type: Node | null,
        region: Node,
        start: number,
        macro = false,
      ) => {
        if (!pattern) return;
        const names = scopes!.get(region.id) ?? new Map<string, Binding[]>();
        // C-10: a macro in a pattern can bind any name (or none): its
        // whole region is unproved, as after an unknown statement macro.
        if (descendantsOfType(pattern, "macro_invocation").length) {
          const list = names.get("*") ?? [];
          list.push({
            pattern,
            type: null,
            start: 0,
            order: order++,
            item: true,
          });
          names.set("*", list);
          scopes!.set(region.id, names);
          return;
        }
        const ids = patternNames(pattern);
        for (const id of ids) {
          if (
            id.text === "_" ||
            parentOf(id)?.type === "scoped_identifier" ||
            field(parentOf(id) ?? id, "type")?.id === id.id
          )
            continue;
          const list = names.get(compact(id.text)) ?? [];
          list.push({
            pattern,
            type: pattern.type === "identifier" ? type : null,
            start,
            order: order++,
            macro,
            conditions: conditionsOn(pattern),
            node: id,
          });
          names.set(compact(id.text), list);
        }
        scopes!.set(region.id, names);
      };
      function scan(n: Node, parameterRegion: Node) {
        if (parentOf(n)?.type === "block") {
          const valueItem =
            ["function_item", "const_item", "static_item"].includes(n.type) ||
            (n.type === "struct_item" &&
              !n.namedChildren.some(
                (c) => c.type === "field_declaration_list",
              ));
          const imported: string[] = [];
          if (n.type === "use_declaration")
            useNames(field(n, "argument")!, imported);
          const wildcard =
            imported.includes("*") ||
            (n.type === "macro_invocation" &&
              !tailMacro(n) &&
              (conservative || !neutralMacro(n))) ||
            (n.type === "expression_statement" &&
              n.namedChildren.some(
                (c) =>
                  c.type === "macro_invocation" &&
                  (conservative || !neutralMacro(c)),
              )) ||
            (n.type === "attribute_item" && bindingAttributeOpaque(meta(n), n));
          for (const alias of imported.filter((x) => x !== "*" && x !== "_")) {
            const names =
              scopes!.get(parentOf(n)!.id) ?? new Map<string, Binding[]>();
            names.set("?" + alias, [
              {
                pattern: n,
                type: null,
                start: 0,
                order: order++,
                imported: true,
              },
            ]);
            scopes!.set(parentOf(n)!.id, names);
          }
          const id = field(n, "name");
          if (valueItem && id) {
            const names =
              scopes!.get(parentOf(n)!.id) ?? new Map<string, Binding[]>();
            const list = names.get(compact(id.text)) ?? [];
            list.push({
              pattern: id,
              type: null,
              start: 0,
              order: order++,
              item: true,
            });
            names.set(compact(id.text), list);
            scopes!.set(parentOf(n)!.id, names);
          }
          if (wildcard) {
            const names =
              scopes!.get(parentOf(n)!.id) ?? new Map<string, Binding[]>();
            const list = names.get("*") ?? [];
            list.push({
              pattern: n,
              type: null,
              start: 0,
              order: order++,
              item: true,
              ...(n.type === "use_declaration" ? { imported: true } : {}),
            });
            names.set("*", list);
            scopes!.set(parentOf(n)!.id, names);
          }
        }
        if (
          n.id !== root.id &&
          ["function_item", "impl_item", "mod_item"].includes(n.type)
        )
          return;
        if (
          n.type === "macro_invocation" &&
          parentOf(n)?.type === "expression_statement" &&
          parentOf(parentOf(n))?.type === "block"
        ) {
          for (const token of (conservative || !neutralMacro(n)
            ? n.namedChildren
            : []
          )
            .filter((c) => c.type === "token_tree")
            .flatMap((c) => descendantsOfType(c, ["identifier", "self"])))
            if (!["self", "Self"].includes(compact(token.text)))
              add(token, null, parentOf(parentOf(n))!, n.endIndex, true);
          return;
        }
        if (n.type === "closure_expression") parameterRegion = n;
        if (
          n.type === "parameter" &&
          parentOf(parentOf(n))?.id === parameterRegion.id
        )
          add(field(n, "pattern"), bindingType(n), parameterRegion, 0);
        if (n.type === "let_declaration" && parentOf(n))
          add(field(n, "pattern"), bindingType(n), parentOf(n)!, n.endIndex);
        if (n.type === "let_condition") {
          let control = parentOf(n);
          while (
            control &&
            !["if_expression", "while_expression", "match_arm"].includes(
              control.type,
            )
          )
            control = parentOf(control);
          const region =
            control &&
            (field(control, "consequence") ??
              field(control, "body") ??
              field(control, "value"));
          if (control) {
            const chain =
              field(control, "condition") ??
              (field(control, "pattern") &&
                field(field(control, "pattern")!, "condition"));
            if (chain) add(field(n, "pattern"), null, chain, n.endIndex);
          }
          if (region) add(field(n, "pattern"), null, region, 0);
        }
        if (
          [
            "closure_expression",
            "for_expression",
            "match_arm",
            "if_expression",
            "while_expression",
          ].includes(n.type)
        ) {
          add(
            field(n, "pattern"),
            null,
            n.type === "for_expression" ? (field(n, "body") ?? n) : n,
            0,
          );
          const ps = field(n, "parameters");
          if (ps)
            for (const p of ps.namedChildren)
              add(p.type === "parameter" ? field(p, "pattern") : p, null, n, 0);
        }
        for (const c of n.namedChildren) scan(c, parameterRegion);
      }
      scan(root, root);
      for (const names of scopes.values())
        for (const list of names.values())
          list.sort((a, b) => a.start - b.start || a.order - b.order);
      bindingCache.set(`${root.id}|${conservative}`, scopes);
    }
    let invalidated = false;
    // Unknown generation strictly inside the binding's own region: only
    // there can an item come before the binding in the reference's lookup.
    let invalidatedInside = false;
    let binding: Binding | undefined;
    const blocked = new Set<string>();
    const conditional = new Set<string>();
    const callerConditions = conditionsOn(at);
    const types = new Map<string, ReceiverType>();
    let ancestor: Node | null = at;
    while (ancestor) {
      const names = scopes.get(ancestor.id);
      const list = names?.get(name);
      let item: Binding | undefined;
      if (list) {
        let lo = 0,
          hi = list.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (list[mid]!.start <= at.startIndex) lo = mid + 1;
          else hi = mid;
        }
        item = list[lo - 1];
        while (
          item &&
          !viable([...callerConditions, ...(item.conditions ?? [])])
        )
          item = list[--lo - 1];
      }
      // Unknown block generation can shadow a receiver, but cannot erase
      // an enclosing runtime binding and expose an outer function value. A
      // block import in the binding's own block can only make its pattern
      // a path, which `importsChecked` leaves to the resolver.
      const own = importsChecked && !!item && !item.item;
      const generated =
        name !== "self" &&
        [...(names?.get("*") ?? []), ...(names?.get("?" + name) ?? [])].some(
          (entry) => !(own && entry.imported),
        );
      if (generated) invalidated = true;
      const insideBefore = invalidatedInside;
      invalidatedInside ||= generated;
      if (list) {
        if (item) {
          const uncertain = (item.conditions ?? []).some(
            (c) => !implies(callerConditions, c),
          );
          if (uncertain) {
            conditional.add(name);
            invalidated = true;
          }
          if (!item.item) blocked.add(name);
          if (!item.item) {
            binding = item;
            // In the binding's own block an item comes after the binding
            // in lookup, but a statement macro between the binding and the
            // reference could still write a binding of the name.
            const after = item.start;
            invalidatedInside =
              insideBefore ||
              (name !== "self" &&
                (names?.get("*") ?? []).some(
                  (w) =>
                    !(importsChecked && w.imported) &&
                    w.pattern.startIndex >= after &&
                    w.pattern.startIndex < at.startIndex,
                ));
          }
          invalidated ||= item.macro === true;
          const { pattern, type } = item;
          const nominal =
            type?.type === "reference_type" ? field(type, "type") : type;
          if (
            !invalidated &&
            type &&
            nominal &&
            [
              "type_identifier",
              "scoped_type_identifier",
              "generic_type",
              "primitive_type",
              // A trait object or `impl Trait` (resolve-trait-objects.ts).
              "dynamic_type",
              "abstract_type",
            ].includes(nominal.type)
          )
            types.set(name, {
              name: nominal.text.replace(/\br#/g, "").trim(),
              argumentSyntax: argumentSyntax(nominal),
              scope: lexicalScopes.get(type.id) ?? "",
              borrow:
                type.type === "reference_type"
                  ? type.namedChildren.some(
                      (c) => c.type === "mutable_specifier",
                    )
                    ? "mutable"
                    : "shared"
                  : "owned",
              mutable:
                parentOf(pattern)?.namedChildren.some(
                  (c) => c.type === "mutable_specifier",
                ) ?? false,
            });
          break;
        }
      }
      if (ancestor.id === root.id) break;
      ancestor = parentOf(ancestor);
    }
    return {
      blocked,
      types,
      invalidated,
      invalidatedInside,
      conditional,
      binding,
    };
  }
  return bindings;
}
