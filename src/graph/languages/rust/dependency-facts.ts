// SPDX-License-Identifier: MIT
// What one file of a dependency crate's source declares, read from its syntax
// alone: each module's bindings by name, its globs, and whether something in
// it (an item macro, an attribute macro, a non-standard derive) can add names
// that were not read. Every cfg alternative is kept; nothing is evaluated.
import type { Node as TreeNode } from "web-tree-sitter";
import {
  descendantsOfType,
  previousNamedSibling,
  syntaxTree,
  type SyntaxNode as Node,
} from "./syntax-tree.js";
import { fileURLToPath } from "node:url";
import { createTagsParser } from "../../tree-sitter.js";
import { preludeDerives } from "./library-std.js";
import { attributeRules } from "./parse-attribute-rules.js";
import { meta, payloads, type Meta } from "./parse-meta.js";
import { compact, field, receiverInfo, useTree } from "./parse-syntax.js";
import {
  flat,
  inner,
  isScopeNeutralMacro,
  word,
} from "./macro-rules-tokens.js";
import { macroProfile } from "./macro-rules.js";
import { macroInput } from "./macro-rules-scope.js";
import {
  genericCount,
  inherentImpl,
  type InherentImpl,
} from "./dependency-inherent.js";
import type { MacroScopeProfile } from "./macro-rules-scope.js";

/** What an exported `macro_rules!` emits into the scope it is invoked in. */
export type DependencyMacro = {
  scope: MacroScopeProfile;
  /** Macros invoked at the top level of some arm, as written. */
  nested: string[];
};

/** The namespaces one binding occupies; `use` is resolved at query time. */
export type BindingKind =
  | "module"
  | "type"
  | "value"
  | "type-value"
  | "bang"
  | "derive"
  | "attribute"
  | "use";
export type Binding = {
  kind: BindingKind;
  /** Plain `pub`: visible from other crates when its module is. */
  public: boolean;
  /**
   * For `use`: the written path's segments (`crate`, `self`, `super`, `::`;
   * `$extern` for an `extern crate`).
   */
  path?: string[];
  /** For a derive: its helper attributes, inert in the item it derives. */
  helpers?: string[];
  /**
   * For a trait: the associated functions its body declares (null when a
   * macro there may declare more) and its supertraits' written paths.
   */
  trait?: {
    methods: string[] | null;
    supers: string[][];
    /** How each method takes `self`: owned, shared, mutable, none, unknown. */
    forms?: Record<string, string>;
  };
  /** For a struct, enum or union: how many generic parameters it declares. */
  params?: number;
  /** For a type alias to a path: the path's segments and the written type. */
  alias?: { path: string[]; text: string };
  /** An attribute macro on the item itself may rewrite or remove it. */
  rewritten?: true;
  /** For a const or static: its written type, a static, `static mut`. */
  valueType?: string;
  static?: true;
  mutable?: true;
};
export type ModuleFacts = {
  names: Map<string, Binding[]>;
  globs: { path: string[]; public: boolean }[];
  /** Names may exist here that the source walk could not read. */
  open: boolean;
  /** Names a local `macro_rules!` expansion here may define; not read. */
  expanded?: Set<string>;
  /** Inherent impls here, by the plain type name they are written for. */
  inherent?: Map<string, InherentImpl[]>;
  /** Its file did not parse cleanly, so even its own items are unsure. */
  failed?: true;
  /**
   * In a proc-macro crate: every identifier its local `macro_rules!`
   * invocations can emit (a macro they declare is named by one of them),
   * whether those and attribute macros are the only reason it is open, and
   * whether one of them could emit others.
   */
  procWords?: Set<string>;
  procWordsOnly?: true;
  procWordsUnbounded?: true;
  /**
   * Every identifier its local `macro_rules!` invocations can bind at item
   * level (see `itemWords`), or unbounded when one of them cannot be read.
   */
  itemWords?: Set<string>;
  itemWordsUnbounded?: true;
  /** An attribute or derive here may be a macro, which adds names. */
  attributeOpen?: true;
};
export type FileFacts = {
  /** Module facts by path below the file's own module (`""` is the file). */
  modules: Map<string, ModuleFacts>;
  /** `#[macro_export]` macros anywhere in the file (they live at the root). */
  macroExports: string[];
  /** Each exported macro's definitions, every cfg alternative. */
  macroProfiles: [string, DependencyMacro][];
  /**
   * The file can export macros that were not read: `macro_export` inside a
   * macro body, or an item-level `include!`.
   */
  unreadMacros: boolean;
  /**
   * Out-of-line `mod name;` declarations to read, with candidate files;
   * `modRs` when the file's own children live in its directory.
   */
  files: { module: string; candidates: string[]; modRs: boolean }[];
  /** The file did not parse cleanly. */
  failed: boolean;
};

const GRAMMAR = fileURLToPath(
  new URL("../../../../grammars/rust/tree-sitter-rust.wasm", import.meta.url),
);
type Helper = Awaited<ReturnType<typeof createTagsParser>>;
let loading: Promise<Helper> | undefined;
let helper: Helper | undefined;
let pending: ((root: TreeNode) => void) | undefined;

/** Loads the grammar once per thread, before any synchronous `fileFacts`. */
export async function prepareDependencyParser(): Promise<void> {
  loading ??= createTagsParser({
    wasmPath: GRAMMAR,
    query: "(source_file) @file",
    mapDefinition: () => undefined,
    secondPass: ({ tree }) => pending?.(tree.rootNode),
  });
  helper = await loading;
}
const exported = (attrs: readonly Meta[]) =>
  attrs.some(
    (m) =>
      m.name === "macro_export" ||
      (m.name === "cfg_attr" && /\bmacro_export\b/.test(m.args?.text ?? "")),
  );

const valueItems = new Set(["function_item", "const_item", "static_item"]);
const typeItems = new Set([
  "enum_item",
  "union_item",
  "trait_item",
  "type_item",
]);

/**
 * A trait's declared associated functions and supertrait paths. A macro in
 * its body may declare more functions; a bound that is not a plain path
 * (beyond `?Sized` and lifetimes) leaves the supertraits unknown.
 */
function traitFacts(item: Node): {
  methods: string[] | null;
  supers: string[][];
  forms: Record<string, string>;
} {
  let methods: string[] | null = [];
  const forms: Record<string, string> = {};
  for (const member of field(item, "body")?.namedChildren ?? []) {
    if (
      member.type === "function_item" ||
      member.type === "function_signature_item"
    ) {
      const name = field(member, "name")?.text;
      if (name) {
        methods?.push(compact(name));
        const info = receiverInfo(member);
        forms[compact(name)] = info.kind === "none" ? "none" : info.borrow;
      }
    } else if (member.type === "macro_invocation") methods = null;
  }
  const supers: string[][] = [];
  const bounds = [
    ...(field(item, "bounds")?.namedChildren ?? []),
    ...item.namedChildren
      .filter((c) => c.type === "where_clause")
      .flatMap((w) => w.namedChildren)
      .filter((p) => compact(field(p, "left")?.text ?? "") === "Self")
      .flatMap((p) => field(p, "bounds")?.namedChildren ?? []),
  ];
  for (const bound of bounds) {
    if (bound.type === "lifetime" || /^\?/.test(bound.text)) continue;
    const path = bound.type === "generic_type" ? field(bound, "type") : bound;
    if (
      !path ||
      !["type_identifier", "scoped_type_identifier"].includes(path.type)
    )
      return { methods: null, supers, forms };
    supers.push(usePath(path.text));
  }
  return { methods, supers, forms };
}

/** A non-builtin attribute on an item may be a macro that adds names. */
function attributeMayAddNames(m: Meta, module: ModuleFacts): boolean {
  // A tool attribute (`rustfmt::skip`) is inert; any other path may be a
  // macro.
  const head = attributeRules.get(m.name.split("::")[0]!);
  const rule = !m.name.includes("::")
    ? attributeRules.get(m.name)
    : head?.category === "tool"
      ? head
      : undefined;
  if (m.name === "derive")
    return (m.args ? payloads(m.args) : []).some(
      (derive) => !standardDerive(derive.name, module),
    );
  // The builtin `proc_macro*` attributes declare a macro; they add no name.
  return (
    !rule ||
    (rule.effect === "macro" && rule.category !== "builtin") ||
    rule.effect === "opaque" ||
    (m.name === "cfg_attr" && !!m.args && cfgAttrMayAddNames(m.args, module))
  );
}
/** `#[cfg_attr(…, path = …)]`. */
function cfgAttrPath(m: Meta): boolean {
  return (
    m.name === "cfg_attr" &&
    !!m.args &&
    payloads(m.args)
      .slice(1)
      .some((p) => p.name === "path")
  );
}
function cfgAttrMayAddNames(args: Node, module: ModuleFacts): boolean {
  return payloads(args)
    .slice(1)
    .some((m) => m.name === "path" || attributeMayAddNames(m, module));
}
/** A standard derive names only impls, unless a binding here may shadow it. */
function standardDerive(path: string, module: ModuleFacts): boolean {
  const parts = path.replace(/^::/, "").split("::");
  const name = parts.at(-1)!;
  if (!preludeDerives.has(name)) return false;
  if (parts.length > 1)
    return (
      ["std", "core"].includes(parts[0]!) &&
      (parts.length === 2 || parts[1] === preludeDerives.get(name))
    );
  return !module.names.has(name) && !module.globs.length;
}
/**
 * An item under `cfg(test)` or `cfg(doctest)` (alone or required by
 * `all(…)`): Cargo sets them only when that crate itself is tested, never
 * when it is built as a dependency, so a dependent never sees the item.
 */
function testOnly(attrs: readonly Meta[]): boolean {
  const off = (m: Meta): boolean =>
    m.name === "test" ||
    m.name === "doctest" ||
    (m.name === "all" && !!m.args && payloads(m.args).some(off));
  return attrs.some((m) => {
    const inner = m.name === "cfg" && m.args ? payloads(m.args) : [];
    return inner.length === 1 && off(inner[0]!);
  });
}
function visibility(item: Node): boolean {
  const v = item.namedChildren.find((c) => c.type === "visibility_modifier");
  return compact(v?.text ?? "") === "pub";
}
function attributesBefore(item: Node): Meta[] {
  const out: Meta[] = [];
  for (let p = previousNamedSibling(item); p; p = previousNamedSibling(p)) {
    if (p.type === "line_comment" || p.type === "block_comment") continue;
    if (p.type !== "attribute_item") break;
    out.push(meta(p));
  }
  return out.reverse();
}
function add(module: ModuleFacts, name: string, binding: Binding): void {
  const key = compact(name);
  const bindings = module.names.get(key);
  if (bindings) bindings.push(binding);
  else module.names.set(key, [binding]);
}
/** A type alias's target, when it is a path (`core::result::Result<T, E>`). */
function aliasOf(item: Node): { alias?: { path: string[]; text: string } } {
  const type = field(item, "type");
  const head = type?.type === "generic_type" ? field(type, "type") : type;
  return head &&
    ["type_identifier", "scoped_type_identifier"].includes(head.type)
    ? { alias: { path: usePath(head.text), text: compact(type!.text) } }
    : {};
}
function usePath(text: string): string[] {
  const path = compact(text);
  return path.startsWith("::")
    ? ["::", ...path.slice(2).split("::")]
    : path.split("::");
}

/**
 * The facts of one file. `fileModule` is the module the file is, `fileDir`
 * the file's directory and `directory` where its out-of-line child modules
 * live (crate-relative posix paths ending in `/`, or empty).
 */
export function fileFacts(
  text: string,
  fileModule: string,
  fileDir: string,
  directory: string,
  procMacroCrate: boolean,
): FileFacts {
  if (!helper) throw Error("Dependency parser used before it was prepared");
  const facts: FileFacts = {
    modules: new Map(),
    macroExports: [],
    macroProfiles: [],
    unreadMacros: false,
    files: [],
    failed: false,
  };
  /**
   * The names an item-level invocation of a macro in textual scope may
   * define, read from its definition; undefined when not bounded.
   */
  const expansion = (
    macro: string,
    input: Node | undefined,
    textual: ReadonlyMap<string, Node>,
    depth: number,
  ): Set<string> | undefined => {
    const definition = textual.get(macro);
    if (!definition || depth > 8) return undefined;
    const profile = macroProfile(definition);
    if (!profile.readable || profile.scope.opaque) return undefined;
    const names = new Set(profile.scope.names);
    if (profile.scope.inputCanBind && input) {
      const read = macroInput([input]);
      if (read.mayIntroduceUnknownNames) return undefined;
      for (const name of read.names) names.add(name);
    }
    for (const nested of profile.nested) {
      if (textual.has(nested)) {
        const inner = expansion(nested, undefined, textual, depth + 1);
        if (!inner) return undefined;
        for (const name of inner) names.add(name);
      } else if (!isScopeNeutralMacro(nested)) return undefined;
    }
    return names;
  };
  /**
   * Every identifier an invocation of a macro in textual scope can emit:
   * `macro_rules!` transcribes only tokens of its definition and its input,
   * and a nested macro in textual scope does the same. Undefined when it
   * may call another macro, which could build new ones.
   */
  const emitted = (
    macro: string,
    input: string,
    textual: ReadonlyMap<string, Node>,
    depth: number,
  ): Set<string> | undefined => {
    const definition = textual.get(macro);
    if (!definition || depth > 8 || /\$\w+\s*!/.test(definition.text))
      return undefined;
    // The definition's own name is not in its rules.
    const rules = definition.text.replace(/^macro_rules\s*!\s*\w+/, "");
    const words = new Set(
      `${rules} ${input}`.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [],
    );
    for (const nested of macroProfile(definition).nested) {
      if (textual.has(nested)) {
        const inner = emitted(nested, "", textual, depth + 1);
        if (!inner) return undefined;
        for (const word of inner) words.add(word);
      } else if (!isScopeNeutralMacro(nested)) return undefined;
    }
    return words;
  };
  /**
   * Identifiers an invocation of a macro in textual scope can bind at item
   * level. A `macro_rules!` expansion names its items with tokens at the top
   * level of a transcriber (a group holds an item's body, fields, attributes
   * or initializer, which bind no name here) or with tokens of its input.
   * Undefined when a transcriber defines a macro (`#[macro_export]` from any
   * depth lands at the crate root) or invokes one this cannot bound.
   */
  const itemWords = (
    macro: string,
    input: string,
    textual: ReadonlyMap<string, Node>,
    depth: number,
  ): Set<string> | undefined => {
    const definition = textual.get(macro);
    if (!definition || depth > 8) return undefined;
    const words = new Set(input.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []);
    for (const rule of definition.namedChildren) {
      if (rule.type !== "macro_rule") continue;
      const body = field(rule, "right");
      if (!body || /\bmacro(?:_rules)?\b|\$\w+\s*!/.test(body.text))
        return undefined;
      for (const token of flat(inner(body))) {
        const name = word(token);
        if (/^[A-Za-z_]/.test(name)) words.add(name);
      }
    }
    // A nested invocation's input is any of this definition's tokens.
    const rules = definition.text.replace(/^macro_rules\s*!\s*\w+/, "");
    for (const nested of macroProfile(definition).nested) {
      if (textual.has(nested)) {
        const bound = itemWords(nested, rules, textual, depth + 1);
        if (!bound) return undefined;
        for (const name of bound) words.add(name);
      } else if (!isScopeNeutralMacro(nested)) return undefined;
    }
    return words;
  };
  const walk = (
    container: Node,
    path: string,
    dir: string,
    inline: boolean,
    inherited: ReadonlyMap<string, Node> = new Map(),
  ) => {
    // `macro_rules!` definitions in textual scope, latest first.
    const textual = new Map(inherited);
    let module = facts.modules.get(path);
    if (!module) {
      module = { names: new Map(), globs: [], open: false };
      facts.modules.set(path, module);
    }
    const join = (name: string) => (path ? `${path}::${name}` : name);
    // Opened by an attribute or derive macro, or a local `macro_rules!`.
    let textualOpen = false,
      attributeOpen = false;
    for (const item of container.namedChildren) {
      if (item.type === "inner_attribute_item") {
        if (attributeMayAddNames(meta(item), module)) attributeOpen = true;
        if (cfgAttrPath(meta(item))) module.open = true;
        continue;
      }
      if (/comment$|^attribute_item$/.test(item.type)) continue;
      const attrs = attributesBefore(item);
      if (testOnly(attrs)) continue;
      if (attrs.some((m) => attributeMayAddNames(m, module)))
        attributeOpen = true;
      // Not a macro, but it may move a child module's file.
      if (attrs.some(cfgAttrPath)) module.open = true;
      // A derive only adds items; any other macro attribute takes the item.
      const rewritten = attrs.some(
        (m) => m.name !== "derive" && attributeMayAddNames(m, module),
      );
      const bind = (name: string, binding: Binding) =>
        add(
          module,
          name,
          rewritten ? { ...binding, rewritten: true } : binding,
        );
      const pub = visibility(item);
      const name = field(item, "name")?.text;
      const invocation =
        item.type === "macro_invocation"
          ? item
          : item.type === "expression_statement" &&
              item.namedChildren[0]?.type === "macro_invocation"
            ? item.namedChildren[0]
            : undefined;
      if (invocation) {
        const macro = compact(field(invocation, "macro")?.text ?? "");
        if (/^(?:(?:::)?(?:std|core)::)?include$/.test(macro))
          facts.unreadMacros = true;
        const expanded = textual.has(macro)
          ? expansion(
              macro,
              invocation.namedChildren.find((c) => c.type === "token_tree"),
              textual,
              0,
            )
          : undefined;
        const words =
          procMacroCrate && textual.has(macro)
            ? emitted(
                macro,
                invocation.namedChildren.find((c) => c.type === "token_tree")
                  ?.text ?? "",
                textual,
                0,
              )
            : undefined;
        if (words) {
          module.procWords ??= new Set();
          for (const word of words) module.procWords.add(word);
        } else if (procMacroCrate && textual.has(macro))
          module.procWordsUnbounded = true;
        const items = textual.has(macro)
          ? itemWords(
              macro,
              invocation.namedChildren.find((c) => c.type === "token_tree")
                ?.text ?? "",
              textual,
              0,
            )
          : undefined;
        if (items) {
          module.itemWords ??= new Set();
          for (const word of items) module.itemWords.add(word);
        } else if (textual.has(macro)) module.itemWordsUnbounded = true;
        if (expanded) {
          module.expanded ??= new Set();
          for (const added of expanded) module.expanded.add(added);
        } else if (words || items) textualOpen = true;
        else if (!isScopeNeutralMacro(macro.split("::").at(-1)!))
          module.open = true;
      } else if (item.type === "mod_item" && name) {
        bind(name, { kind: "module", public: pub });
        const body = field(item, "body");
        const pathAttr = attrs.find((m) => m.name === "path");
        const written = pathAttr?.value?.text.slice(1, -1);
        const child = join(compact(name));
        if (
          pathAttr &&
          (inline || !written || /^\/|\\|(^|\/)\.\.?(\/|$)/.test(written))
        )
          module.open = true;
        else if (body)
          walk(body, child, `${dir}${compact(name)}/`, true, textual);
        else
          facts.files.push(
            written
              ? {
                  module: child,
                  candidates: [`${fileDir}${written}`],
                  modRs: true,
                }
              : {
                  module: child,
                  candidates: [
                    `${dir}${compact(name)}.rs`,
                    `${dir}${compact(name)}/mod.rs`,
                  ],
                  modRs: false,
                },
          );
      } else if (item.type === "struct_item" && name) {
        const body = field(item, "body");
        bind(name, {
          kind: body?.type === "field_declaration_list" ? "type" : "type-value",
          public: pub,
          params: genericCount(item),
        });
      } else if (item.type === "trait_item" && name)
        bind(name, {
          kind: "type",
          public: pub,
          trait: traitFacts(item),
        });
      else if (typeItems.has(item.type) && name)
        bind(name, {
          kind: "type",
          public: pub,
          ...(item.type === "enum_item" || item.type === "union_item"
            ? { params: genericCount(item) }
            : {}),
          ...(item.type === "type_item" ? aliasOf(item) : {}),
        });
      else if (valueItems.has(item.type) && name) {
        const proc = procMacroCrate
          ? attrs.find((m) => m.name.startsWith("proc_macro"))
          : undefined;
        if (proc?.name === "proc_macro")
          bind(name, { kind: "bang", public: pub });
        else if (proc?.name === "proc_macro_attribute")
          bind(name, { kind: "attribute", public: pub });
        else if (proc?.name === "proc_macro_derive" && proc.args) {
          const [derive, attributes] = payloads(proc.args);
          if (derive)
            bind(derive.name, {
              kind: "derive",
              public: pub,
              helpers:
                attributes?.name === "attributes" && attributes.args
                  ? payloads(attributes.args).map((h) => h.name)
                  : [],
            });
        } else if (proc) module.open = true;
        else
          bind(name, {
            kind: "value",
            public: pub,
            ...(item.type !== "function_item" && field(item, "type")
              ? {
                  valueType: field(item, "type")!.text,
                  ...(item.type === "static_item"
                    ? { static: true as const }
                    : {}),
                  ...(item.namedChildren.some(
                    (c) => c.type === "mutable_specifier",
                  )
                    ? { mutable: true as const }
                    : {}),
                }
              : {}),
          });
      } else if (item.type === "use_declaration") {
        const argument = field(item, "argument");
        if (argument)
          useTree(argument, "", (leaf, written, alias) => {
            if (leaf.type === "use_wildcard")
              module.globs.push({
                path: usePath(written.replace(/::\*$/, "")),
                public: pub,
              });
            else
              bind(alias, {
                kind: "use",
                public: pub,
                path: usePath(written),
              });
          });
      } else if (item.type === "extern_crate_declaration") {
        const crate = field(item, "name")?.text;
        const alias = field(item, "alias")?.text ?? crate;
        if (crate && alias)
          bind(alias, {
            kind: "use",
            public: pub,
            path:
              compact(crate) === "self"
                ? ["crate"]
                : ["$extern", compact(crate)],
          });
      } else if (item.type === "foreign_mod_item") {
        for (const inner of field(item, "body")?.namedChildren ?? []) {
          const innerName = field(inner, "name")?.text;
          if (
            inner.type === "function_signature_item" ||
            inner.type === "static_item"
          ) {
            if (innerName)
              bind(innerName, {
                kind: "value",
                public: visibility(inner),
              });
          } else if (inner.type === "macro_invocation") module.open = true;
        }
      } else if (item.type === "macro_definition") {
        if (name) textual.set(compact(name), item);
      } else if (item.type === "impl_item") {
        const found = inherentImpl(item);
        if (found) {
          module.inherent ??= new Map();
          const list = module.inherent.get(found.name);
          if (list) list.push(found.impl);
          else module.inherent.set(found.name, [found.impl]);
        }
      } else if (item.type !== "empty_statement") module.open = true;
    }
    if (textualOpen || attributeOpen) {
      if (!module.open) module.procWordsOnly = true;
      if (attributeOpen) module.attributeOpen = true;
      module.open = true;
    }
  };
  pending = (tree) => {
    // Facts never read a function body or a constant's value, except for a
    // `macro_rules!` definition there, found below by type.
    const root = syntaxTree(
      tree,
      text,
      (node) =>
        (node.type === "block" ||
          (node.field === "value" &&
            (node.parent?.type === "const_item" ||
              node.parent?.type === "static_item"))) &&
        !node.text.includes("macro_rules"),
    );
    facts.failed = root.hasError;
    walk(root, fileModule, directory, false);
    for (const definition of descendantsOfType(root, "macro_definition")) {
      const name = field(definition, "name")?.text;
      if (name && exported(attributesBefore(definition))) {
        facts.macroExports.push(compact(name));
        const profile = macroProfile(definition);
        facts.macroProfiles.push([
          compact(name),
          {
            scope: profile.readable
              ? profile.scope
              : { ...profile.scope, opaque: true },
            nested: profile.nested,
          },
        ]);
      }
      if (
        descendantsOfType(definition, "token_tree").some((tree) =>
          /\bmacro_export\b/.test(tree.text),
        )
      )
        facts.unreadMacros = true;
    }
  };
  try {
    helper.parse(text);
  } finally {
    pending = undefined;
  }
  return facts;
}
