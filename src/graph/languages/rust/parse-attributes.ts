// SPDX-License-Identifier: MIT
// Per-parse attribute analysis: which attributes apply to a node, the cfg
// gates they and their ancestors impose, and the attribute names that local
// items or macro imports may shadow. Every query is memoised by node id.
import {
  previousNamedSibling,
  type SyntaxNode as Node,
} from "../../syntax-tree.js";
import { parentOf } from "./parse-parents.js";
import { implies, possible } from "./cfg.js";
import {
  attributeBindingShadows,
  attributeEffect,
  attributeRules,
  conditionalAttributes,
  knownAttributeName,
  macroDefinitionAttributes,
  type MacroUseImport,
} from "./parse-attribute-rules.js";
import { meta, payloads, predicate, type Meta } from "./parse-meta.js";
import {
  compact,
  field,
  lexicalItemContainer,
  tailMacro,
  useNames,
} from "./parse-syntax.js";

export type AttributeAnalysis = ReturnType<typeof createAttributeAnalysis>;

export function createAttributeAnalysis(root: Node) {
  function cfg(meta: Meta, at?: Node, includeImplicit = true): string[] {
    const implicit = conditionalAttributes.get(meta.name);
    if (
      implicit &&
      includeImplicit &&
      at &&
      attributeEffect(meta.name, shadowed(meta.name, at)) === "conditional"
    )
      return [
        at.type === "function_item"
          ? implicit
          : "?conditional-attribute-target",
      ];
    if (meta.name === "cfg") {
      const args = meta.args ? payloads(meta.args) : [];
      return [args.length === 1 ? (predicate(args[0]!) ?? "?") : "?"];
    }
    if (meta.name === "cfg_attr") {
      if (!meta.args) return ["?"];
      const ps = payloads(meta.args);
      if (ps.length < 2) return ["?"];
      const condition = predicate(ps[0]!) ?? "?";
      return ps
        .slice(1)
        .flatMap((m) =>
          cfg(m, at, includeImplicit).map((c) => `any(not(${condition}),${c})`),
        );
    }
    return [];
  }
  // Most of a file sits under the same few lists of gates, and answering
  // for one expands its predicates.
  const viableGates = new Map<string, boolean>();
  function viable(gates: readonly string[]): boolean {
    if (!gates.length) return true;
    const key = gates.join("\n");
    let answer = viableGates.get(key);
    if (answer === undefined) {
      answer = possible(gates);
      viableGates.set(key, answer);
    }
    return answer;
  }
  function applications(
    m: Meta,
    n: Node,
    guards = explicitConditionsOn(n),
  ): { meta: Meta; guards: string[] }[] {
    if (!viable(guards)) return [];
    if (m.name === "cfg_attr") {
      if (!m.args) return [{ meta: m, guards }];
      const ps = payloads(m.args);
      if (!ps[0]) return [{ meta: m, guards }];
      return ps
        .slice(1)
        .flatMap((p) =>
          applications(p, n, [...guards, predicate(ps[0]!) ?? "?"]),
        );
    }
    if (m.name === "unsafe" && m.args)
      return payloads(m.args).flatMap((p) => applications(p, n, guards));
    return [{ meta: m, guards }];
  }
  function procMacro(
    meta: Meta,
    n: Node,
  ): { kind: string; name?: string | undefined; conditional: boolean }[] {
    return applications(meta, n)
      .filter((a) => macroDefinitionAttributes.has(a.meta.name))
      .map((a) => ({
        kind: a.meta.name,
        conditional: a.guards.some((c) => !implies(explicitConditionsOn(n), c)),
        ...(a.meta.name === "proc_macro_derive" && a.meta.args
          ? { name: payloads(a.meta.args)[0]?.name }
          : {}),
      }));
  }
  const attributeCache = new Map<number, Node[]>();
  const conditionCache = new Map<number, string[]>();
  const attributeContainers = new Set([
    "source_file",
    "block",
    "declaration_list",
    "parameters",
    "closure_parameters",
    "field_declaration_list",
    "ordered_field_declaration_list",
    "enum_variant_list",
    "match_block",
    "field_initializer_list",
    "arguments",
    "type_arguments",
    "type_parameters",
    "tuple_expression",
    "array_expression",
  ]);
  function attributesOn(n: Node): Node[] {
    const cached = attributeCache.get(n.id);
    if (cached) return cached;
    const attrs: Node[] = [];
    let previous = previousNamedSibling(n);
    while (
      previous &&
      ["attribute_item", "line_comment", "block_comment"].includes(
        previous.type,
      )
    ) {
      if (previous.type === "attribute_item") attrs.unshift(previous);
      previous = previousNamedSibling(previous);
    }
    // Embedded outer attributes belong to their parameter/arm/expression,
    // not to a container's first child (fields, parameters, statements).
    if (!attributeContainers.has(n.type))
      attrs.push(...n.namedChildren.filter((c) => c.type === "attribute_item"));
    const body =
      field(n, "body") ?? (attributeContainers.has(n.type) ? n : null);
    for (const c of body?.namedChildren ?? []) {
      if (c.type.endsWith("comment")) continue;
      if (c.type !== "inner_attribute_item") break;
      attrs.push(c);
    }
    const result =
      attrs.length < 2
        ? attrs
        : [...new Map(attrs.map((a) => [a.id, a])).values()];
    attributeCache.set(n.id, result);
    return result;
  }
  /** All attribute consumers share cfg_attr/unsafe expansion and viability. */
  function effectiveAttributes(n: Node) {
    return attributesOn(n).flatMap((a) => applications(meta(a), n));
  }
  function deriveHelper(
    m: Meta,
    n: Node,
    guards: string[],
  ): { helper: true; nested: boolean } | null {
    if (
      !/^[_\p{ID_Start}][_\p{ID_Continue}]*$/u.test(m.name) ||
      attributeRules.has(m.name)
    )
      return null;
    const adts = ["struct_item", "enum_item", "union_item"];
    if (
      !adts.includes(n.type) &&
      !["field_declaration", "enum_variant"].includes(n.type) &&
      parentOf(n)?.type !== "ordered_field_declaration_list"
    )
      return null;
    let owner: Node | null = n;
    while (owner && !adts.includes(owner.type)) {
      if (
        ["block", "function_item", "impl_item", "mod_item"].includes(owner.type)
      )
        return null;
      owner = parentOf(owner);
    }
    if (!owner) return null;
    const derived = effectiveAttributes(owner).some(
      (a) =>
        a.meta.name === "derive" &&
        a.meta.start < m.start &&
        !!a.meta.args &&
        payloads(a.meta.args).length > 0 &&
        a.guards.every((c) => implies(guards, c)),
    );
    return derived ? { helper: true, nested: owner.id !== n.id } : null;
  }
  function macroUseConditions(n: Node): string[][] {
    return effectiveAttributes(n)
      .filter((a) => a.meta.name === "macro_use")
      .map((a) => a.guards);
  }
  function noImplicitPrelude(n: Node): boolean {
    return effectiveAttributes(n).some(
      (a) => a.meta.name === "no_implicit_prelude",
    );
  }
  /** The one cfg collector for every item/site, including inherited gates. */
  function conditionsOn(n: Node): string[] {
    const cached = conditionCache.get(n.id);
    if (cached) return cached;
    const inherited = parentOf(n) ? conditionsOn(parentOf(n)!) : [];
    const own = attributesOn(n).flatMap((a) => cfg(meta(a), n));
    if (
      attributesOn(n)
        .flatMap((a) => procMacro(meta(a), n))
        .some((p) => p.conditional)
    )
      own.push("?proc-macro-kind");
    const result = own.length
      ? [...new Set([...inherited, ...own])]
      : inherited;
    conditionCache.set(n.id, result);
    return result;
  }
  const attributeBindings = new Map<
    number,
    {
      node: Node;
      names: Set<string>;
      unknown: boolean;
      macroUse: boolean;
      helperUnknown: boolean;
      macroUseImports: MacroUseImport[];
    }
  >();
  const explicitCache = new Map<number, string[]>();
  function explicitConditionsOn(n: Node): string[] {
    const cached = explicitCache.get(n.id);
    if (cached) return cached;
    const inherited = parentOf(n) ? explicitConditionsOn(parentOf(n)!) : [];
    const own = attributesOn(n).flatMap((a) => cfg(meta(a), n, false));
    const result = own.length
      ? [...new Set([...inherited, ...own])]
      : inherited;
    explicitCache.set(n.id, result);
    return result;
  }
  function bindingContainer(n: Node): Node {
    let p = parentOf(n);
    while (p && !lexicalItemContainer(p)) p = parentOf(p);
    return p ?? root;
  }
  function collectAttributeBindings(n: Node): void {
    if (!viable(explicitConditionsOn(n))) return;
    const names: string[] = [];
    if (n.type === "use_declaration") {
      const argument = field(n, "argument");
      if (argument) useNames(argument, names);
    } else if (
      [
        "mod_item",
        "struct_item",
        "enum_item",
        "trait_item",
        "type_item",
        "macro_definition",
      ].includes(n.type)
    ) {
      const name = field(n, "name");
      if (name) names.push(compact(name.text));
    } else if (n.type === "extern_crate_declaration") {
      const name = field(n, "alias") ?? field(n, "name");
      if (name) names.push(compact(name.text));
    }
    let macroUse = false;
    const macroNames = new Set<string>();
    const macroUseImports: MacroUseImport[] = [];
    if (n.type === "extern_crate_declaration")
      for (const app of effectiveAttributes(n))
        if (app.meta.name === "macro_use") {
          macroUseImports.push({
            crate: compact(field(n, "name")?.text ?? ""),
            names: app.meta.args
              ? payloads(app.meta.args).map((x) => x.name)
              : null,
          });
          if (!app.meta.args) macroUse = true;
          else
            for (const entry of payloads(app.meta.args)) {
              names.push(entry.name);
              macroNames.add(entry.name);
            }
        }
    const scope = bindingContainer(n),
      unknown =
        n.type === "macro_invocation" &&
        !tailMacro(n) &&
        [
          "source_file",
          "declaration_list",
          "block",
          "expression_statement",
        ].includes(parentOf(n)?.type ?? "");
    const helperUnknown =
      lexicalItemContainer(parentOf(n)) &&
      effectiveAttributes(n).some(
        (a) =>
          a.meta.name === "derive" || !knownAttributeName(a.meta.name, false),
      );
    if (
      names.some((n) => n !== "*" && n !== "_") ||
      unknown ||
      macroUse ||
      helperUnknown
    ) {
      const v = attributeBindings.get(scope.id) ?? {
        node: scope,
        names: new Set<string>(),
        unknown: false,
        macroUse: false,
        helperUnknown: false,
        macroUseImports: [],
      };
      for (const name of names)
        if (
          attributeRules.get(name)?.category === "tool" ||
          (attributeRules.get(name)?.category === "prelude" &&
            (["use_declaration", "macro_definition"].includes(n.type) ||
              (n.type === "extern_crate_declaration" && macroNames.has(name))))
        )
          v.names.add(name);
      v.helperUnknown ||= helperUnknown;
      v.unknown ||= unknown;
      v.macroUse ||= macroUse;
      v.macroUseImports.push(...macroUseImports);
      attributeBindings.set(scope.id, v);
    }
    for (const c of n.namedChildren) collectAttributeBindings(c);
  }
  function shadowed(name: string, n: Node): boolean {
    const rule = attributeRules.get(name.split("::")[0]!);
    if (!rule || rule.category === "builtin") return false;
    const head = name.split("::")[0]!;
    let node: Node | null = n.type === "source_file" ? n : parentOf(n);
    while (node) {
      const b = attributeBindings.get(node.id);
      if (b && attributeBindingShadows(head, b.names.has(head), b.macroUse))
        return true;
      node = parentOf(node);
    }
    return false;
  }
  collectAttributeBindings(root);
  function modulePath(n: Node): {
    path: string;
    paths: string[];
    pathExplicit: boolean;
    pathOpaque: boolean;
    pathAlternatives?: { path: string; conditions: string[] }[];
  } {
    const paths: string[] = [];
    // C-57: each `cfg_attr(…, path = …)` alternative keeps the predicate
    // that selects it; the resolver makes the file conditional on it.
    const alternatives: { path: string; conditions: string[] }[] = [];
    let path = "",
      pathExplicit = false,
      pathOpaque = false,
      firstCertainPath = false;
    const read = (
      m: Meta,
      conditional: boolean,
      guards: readonly string[],
    ): void => {
      if (m.name !== "path" || firstCertainPath) return;
      if (!conditional) firstCertainPath = true;
      let value: string | undefined;
      if (m.value?.type === "raw_string_literal")
        value =
          /^r(#[#]*)?"([\s\S]*)"\1$/.exec(m.value.text)?.[2] ??
          /^r"([\s\S]*)"$/.exec(m.value.text)?.[1];
      else if (m.value?.type === "string_literal") {
        try {
          value = JSON.parse(m.value.text) as string;
        } catch {
          // An invalid literal leaves `value` unset: the path is opaque.
        }
      }
      if (value === undefined) {
        pathOpaque = true;
        return;
      }
      paths.push(value);
      if (conditional)
        alternatives.push({ path: value, conditions: [...guards] });
      if (!conditional) {
        if (paths.length === 1 && !pathOpaque) {
          path = value;
          pathExplicit = true;
        } else if (alternatives.length && !pathOpaque)
          // C-57 (Sol review of eb77db7b, item 2): an unconditional
          // `#[path]` after conditional ones is the fallback: the module
          // where no earlier one applies (the first active one wins).
          alternatives.push({ path: value, conditions: [] });
        else pathOpaque = true;
      }
    };
    for (const app of effectiveAttributes(n))
      read(
        app.meta,
        app.guards.some((c) => !implies(explicitConditionsOn(n), c)),
        app.guards,
      );
    return {
      path,
      paths: [...new Set(paths)],
      pathExplicit,
      pathOpaque,
      ...(alternatives.length ? { pathAlternatives: alternatives } : {}),
    };
  }
  return {
    attributeBindings,
    attributesOn,
    applications,
    bindingContainer,
    conditionsOn,
    deriveHelper,
    effectiveAttributes,
    explicitConditionsOn,
    macroUseConditions,
    modulePath,
    noImplicitPrelude,
    procMacro,
    shadowed,
    viable,
  };
}
