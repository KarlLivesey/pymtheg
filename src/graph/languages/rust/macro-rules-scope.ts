// SPDX-License-Identifier: MIT
// What a macro_rules! expansion can bind in the surrounding scope: the names
// in an invocation's input and the names and shapes its transcribers emit.
import {
  descendantsOfType,
  field,
  type SyntaxNode as Node,
} from "./syntax-tree.js";
import { compact } from "./parse-syntax.js";
import { attributeRules } from "./parse-attribute-rules.js";
import {
  inner,
  invocations,
  isGroup,
  isScopeNeutralMacro,
  ITEM_WORDS,
  opens,
  word,
} from "./macro-rules-tokens.js";

export type MacroInput = {
  names: string[];
  identifierList?: true;
  hasItemIdentifier?: true;
  hasAttributes?: true;
  /** An attribute in the input may be a macro (see attributeWritesNoCode). */
  attributesMayWrite?: true;
  itemNames?: string[];
  mayIntroduceUnknownNames?: true;
};

/** Rust identifier tokens and possible wildcard imports in the input. */
export function macroInput(
  nodes: readonly Node[],
  attachedItem = false,
): MacroInput {
  const pending = [...nodes];
  const names = new Set<string>();
  const itemNames = new Set<string>();
  let star = false;
  // Any nested macro other than a scope-neutral standard one can expand to
  // names that are not in these tokens.
  let nestedMacro = false;
  const unread = () => {
    nestedMacro = true;
  };
  const nestedCalls = (seq: Node[]) => {
    for (const { call } of invocations(seq, unread))
      if (!isScopeNeutralMacro(call.name.split("::").at(-1)!)) unread();
  };
  nestedCalls([...nodes]);
  let hasItemIdentifier = false;
  let hasAttributes = false;
  while (pending.length) {
    const node = pending.pop()!;
    if (/^(?:line_comment|block_comment)$|literal$/.test(node.type)) continue;
    if (
      attachedItem &&
      (node.type.endsWith("_item") ||
        node.type === "associated_type" ||
        node.type === "macro_definition")
    ) {
      const itemName = field(node, "name");
      if (itemName) itemNames.add(compact(itemName.text).normalize());
    }
    if (node.children.length) {
      if (node.type !== "macro_invocation") nestedCalls(node.children);
      else if (
        !isScopeNeutralMacro(
          compact(field(node, "macro")?.text ?? "")
            .split("::")
            .at(-1)!,
        )
      )
        unread();
      for (const child of node.children) pending.push(child);
    } else {
      star ||= node.type === "*";
      hasAttributes ||= node.type === "#";
      const name = /^(?:r#|['$])?([_\p{ID_Start}][_\p{ID_Continue}]*)$/u.exec(
        node.text,
      )?.[1];
      if (name) {
        names.add(name.normalize());
        hasItemIdentifier ||= node.type === "identifier" && name !== "_";
      }
    }
  }
  const mayIntroduceUnknownNames =
    (star && names.has("use")) ||
    (names.has("macro_use") && (names.has("mod") || names.has("extern"))) ||
    nestedMacro;
  return {
    names: [...names].sort(),
    ...(!attachedItem &&
    nodes.length === 1 &&
    isGroup(nodes[0]) &&
    inner(nodes[0]!).every(
      (token) =>
        token.type === "," ||
        /^[_\p{ID_Start}][_\p{ID_Continue}]*$/u.test(token.text),
    )
      ? { identifierList: true }
      : {}),
    ...(hasItemIdentifier &&
    !nodes.every((node) =>
      /^[\w.-]+(?:[/\\][\w.-]+)+$|^[\w-]+\.[\w.-]+$/.test(
        node.text.slice(1, -1).trim(),
      ),
    )
      ? { hasItemIdentifier: true }
      : {}),
    ...(itemNames.size ? { itemNames: [...itemNames].sort() } : {}),
    ...(hasAttributes ? { hasAttributes: true } : {}),
    ...(hasAttributes &&
    nodes.some((node) =>
      [...node.text.matchAll(/#\s*!?\s*\[\s*(\$?)([^\]]*)/gu)].some(
        (m) => !!m[1] || !attributeWritesNoCode(m[2]!),
      ),
    )
      ? { attributesMayWrite: true }
      : {}),
    ...(mayIntroduceUnknownNames ? { mayIntroduceUnknownNames: true } : {}),
  };
}

export type MacroScopeProfile = {
  names: string[];
  inputCanBind: boolean;
  opaque: boolean;
  keywordFromInput: boolean;
  /** With identifier-only input, the arm emits only implementation items. */
  implOnly?: true;
};

export function implSequence(tokens: Node[]): boolean {
  // A fixed impl keyword and delimiter enclose the associated items. A
  // substituted identifier cannot end that item or open a new one.
  const headerToken = (n: Node): boolean =>
    n.type !== ";" &&
    !opens(n, "{") &&
    (n.type !== "token_repetition" || inner(n).every(headerToken));
  const plainRepetition = (n: Node): boolean => {
    const close = n.children.find((child) => child.type === ")");
    const op = n.children.at(-1);
    if (!close || !op) return false;
    // The grammar does not always expose the separator as a child.
    const separator = n.text
      .slice(close.endIndex - n.startIndex, op.startIndex - n.startIndex)
      .trim();
    return separator === "" || separator === ",";
  };
  const reservedAttribute = (n: Node | undefined): boolean => {
    if (!opens(n, "[")) return false;
    const [name, args, extra] = inner(n!);
    return (
      !extra &&
      ((name?.text === "inline" && (!args || opens(args, "("))) ||
        ((name?.text === "allow" || name?.text === "cfg") && opens(args, "(")))
    );
  };
  // A nested macro could export to the crate root, so read each body too.
  // These reserved attributes keep or remove the annotated item.
  const closed = (seq: Node[]): boolean =>
    seq.every(
      (n, i) =>
        !n.hasError &&
        !n.isMissing &&
        !["!", "$", "macro", "macro_rules"].includes(word(n)) &&
        (n.type !== "#" || reservedAttribute(seq[i + 1])) &&
        (n.type !== "token_repetition" || plainRepetition(n)) &&
        (!(isGroup(n) || n.type === "token_repetition") || closed(inner(n))),
    );
  for (let i = 0; i < tokens.length; ) {
    if (tokens[i++]?.text !== "impl") return false;
    const start = i;
    while (i < tokens.length && !opens(tokens[i], "{")) {
      if (!headerToken(tokens[i++]!)) return false;
    }
    if (i === start || i === tokens.length) return false;
    i++;
  }
  return closed(tokens);
}

export function scopeRepetitionsAreWhole(tokens: Node[]): boolean {
  return tokens.every((token, index) => {
    if (token.type !== "token_repetition") return true;
    const repeated = inner(token);
    const previous = tokens[index - 1];
    const last = repeated.at(-1);
    // An omitted repetition inside a declaration can change the name slot:
    // `struct $($name)? Option;` can expand to `struct Option;`.
    return (
      (!previous || previous.type === ";") &&
      (last?.type === ";" || opens(last, "{")) &&
      scopeRepetitionsAreWhole(repeated)
    );
  });
}

export function inspectScope(
  top: Node[],
  kinds: ReadonlyMap<string, string>,
  names: Set<string>,
): Omit<MacroScopeProfile, "names"> {
  let inputCanBind = false;
  let keywordFromInput = false;
  // A top-level attribute or macro definition can change the tokens and
  // macro lookup of this expansion. Imports can also rebind nested macros.
  let opaque = false;
  const emitted = invocations(top, () => {
    opaque = true;
  });
  for (const { call } of emitted) {
    const input = macroInput([call.group]);
    for (const name of input.names) names.add(name);
    if (descendantsOfType(call.group, "metavariable").length)
      inputCanBind = true;
    // An attribute on a thread-local declaration can rewrite the static.
    if (call.name.endsWith("::thread_local") && input.hasAttributes)
      opaque = true;
    if (
      call.name
        .split("::")
        .some((part) => part.startsWith("$") && part !== "$crate")
    )
      opaque = true;
  }
  for (let i = 0; i < top.length; i++) {
    const token = top[i]!,
      keyword = word(token);
    if (
      token.type === "#" ||
      (token.type === "$" && top[i + 1]?.type !== "crate") ||
      keyword === "macro" ||
      keyword === "macro_rules"
    )
      opaque = true;
    if (keyword === "let") inputCanBind = true;
    if (token.type === "metavariable") {
      const kind = kinds.get(token.text);
      if (token.text === "$crate" && top[i + 1]?.type === "::") continue;
      if (top[i + 1]?.type === "!" || !kind) opaque = true;
      if (kind === "ident") {
        // An ident can be a keyword, as in `$kw Option` with `struct`.
        // Only these positions require the token to be a name.
        const previous = top[i - 1] ? word(top[i - 1]!) : "";
        const before = top[i - 2] ? word(top[i - 2]!) : "";
        if (
          !ITEM_WORDS.has(previous) &&
          previous !== "let" &&
          !(previous === "mut" && ["static", "let"].includes(before))
        ) {
          opaque = true;
          const next = top[i + 1];
          if (
            next &&
            (["identifier", "metavariable", "::"].includes(next.type) ||
              opens(next, "{") ||
              opens(next, "["))
          )
            keywordFromInput = true;
        }
      }
      if (kind && ["tt", "item", "stmt"].includes(kind)) {
        // The input may supply the keyword, not just the new item's name.
        inputCanBind = true;
        // A raw token or item can introduce an import, macro or attribute.
        opaque = true;
      }
    }
    if (!ITEM_WORDS.has(keyword) || keyword === "impl") continue;
    if (keyword === "use" || keyword === "extern") {
      const end = top.findIndex((n, j) => j > i && n.type === ";");
      const tokens = top.slice(i + 1, end < 0 ? undefined : end);
      // Include parent names for `use path::{self, ...}` and both sides
      // of aliases. Globs and macro-use imports have unbounded exports.
      if (
        emitted.length ||
        // A foreign block can introduce declarations via another macro.
        (keyword === "extern" &&
          (opens(top[i + 1], "{") || opens(top[i + 2], "{"))) ||
        tokens.some(
          (n) =>
            n.type === "*" ||
            descendantsOfType(n, "*").length > 0 ||
            n.type === "metavariable" ||
            descendantsOfType(n, "metavariable").length > 0,
        )
      )
        opaque = true;
      for (const name of macroInput(tokens).names) names.add(name);
      continue;
    }
    const next =
      top[i + (keyword === "static" && top[i + 1]?.text === "mut" ? 2 : 1)];
    if (next?.type === "metavariable") inputCanBind = true;
    else if (next?.type === "identifier")
      names.add(compact(next.text).normalize());
    else if (
      next &&
      /^(?:r#)?[_\p{ID_Start}][_\p{ID_Continue}]*$/u.test(next.text)
    )
      names.add(compact(next.text).normalize());
    else if (!next || !["_", "("].includes(next.type)) opaque = true;
  }
  return { inputCanBind, opaque, keywordFromInput };
}

const standardDerives = new Set([
  "Clone",
  "Copy",
  "Debug",
  "Default",
  "Eq",
  "PartialEq",
  "Ord",
  "PartialOrd",
  "Hash",
]);

/**
 * An attribute (its text after `#[`) that writes no code: a built-in inert
 * or conditional one, a `cfg_attr` of such, or a derive of standard traits.
 */
export function attributeWritesNoCode(attribute: string): boolean {
  const head =
    attribute.match(/^[_\p{ID_Start}][_\p{ID_Continue}]*/u)?.[0] ?? "";
  // Arguments cut short (a `]` inside them) are not read.
  if (attribute.includes("(") && !attribute.includes(")")) return false;
  const args = attribute.includes("(")
    ? attribute.slice(attribute.indexOf("(") + 1, attribute.lastIndexOf(")"))
    : "";
  if (head === "derive")
    return args
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)
      .every((n) => standardDerives.has(n));
  if (head === "cfg_attr") {
    const parts = topLevel(args);
    return parts.length > 1 && parts.slice(1).every(attributeWritesNoCode);
  }
  const effect = attributeRules.get(head)?.effect;
  return (
    head !== "cfg_attr" && (effect === "inert" || effect === "conditional")
  );
}

/** Comma-separated parts at bracket depth zero. */
function topLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0,
    start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "," && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}
