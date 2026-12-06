// SPDX-License-Identifier: MIT
// Token-level facts about `macro_rules!` definitions and macro invocation
// arguments. Nothing here expands a macro: it reads the token trees the one
// parse already produced and records what is provable from them. The resolver
// decides, per invocation, whether these facts apply (R1-K).
import {
  descendantsOfType,
  field,
  type SyntaxNode as Node,
} from "./syntax-tree.js";

import {
  FIRST_PIECE_ONLY,
  flat,
  inner,
  invocations,
  isGroup,
  ITEM_WORDS,
  opens,
  pathEndingAt,
  pieces,
  standardFormatName,
  word,
} from "./macro-rules-tokens.js";
import { attributeRules } from "./parse-attribute-rules.js";
import {
  implSequence,
  inspectScope,
  scopeRepetitionsAreWhole,
  type MacroScopeProfile,
} from "./macro-rules-scope.js";

export {
  consumingBuiltins,
  formatStandardMacros,
  inner,
  isMacroItemKeyword,
  pieces,
  standardFormatName,
  type MacroCall,
} from "./macro-rules-tokens.js";
export {
  macroInput,
  type MacroInput,
  type MacroScopeProfile,
} from "./macro-rules-scope.js";
export { argumentCalls, type ArgumentCall } from "./macro-rules-arguments.js";

export type MacroProfile = {
  /** Every arm was read. */
  readable: boolean;
  /** No arm emits an item or a `let` into the caller's scope, provided every
   * name in `nested` is itself neutral where the macro is invoked. */
  neutral: boolean;
  /** No caller-scope item, with the same condition on nested macros. */
  itemNeutral: boolean;
  /** Macros invoked at the top level of some arm, as written. */
  nested: string[];
  /** Upper bound on names introduced into the surrounding scope. */
  scope: MacroScopeProfile;
  /** Every arm that takes input passes all of it, unchanged and as the tail of
   * an argument list, to one of these macros; null when unproved. */
  forwards: string[] | null;
  /** Names bound by items in transcriber groups enclosing a forward site
   * (`*` when unknown). Call-site names in forwarded tokens may be shadowed. */
  forwardShadow: string[];
  /** Number of arms. Body facts are per macro, so several arms are unproved. */
  arms: number;
  /** No arm has an attribute anywhere, or an item other than a readable
   * `use`, in the code it emits: nothing in the expansion can remove a call
   * or rebind a name except what `forwardShadow`/`shadow` and the nested
   * invocations (`bodyMacros`, each to be proved harmless) account for. */
  clean: boolean;
  /** Defined inside a block: locals in scope at the definition can capture
   * one-segment names in the body (mixed-site hygiene). */
  blockLocal: boolean;
  /** Path calls written in code positions of the transcribers. */
  calls: {
    path: string;
    argumentCount: number;
    shadow: string[];
    /** A one-segment name in an arm that binds locals, or in a macro defined
     * inside a block (may be one of those locals). */
    local: boolean;
    /** Inside a `$( … )` repetition: may be emitted zero times. */
    repeated: boolean;
    /** Standard-looking macros whose arguments hold the call, outermost
     * first: each must be the standard macro where the expansion lands. */
    within: string[];
  }[];
  /** Every macro invoked in code positions of the transcribers, standard
   * ones included. Each must be harmless where the macro is invoked. */
  bodyMacros: { name: string; shadow: string[]; repeated: boolean }[];
  /**
   * Every identifier the transcribers can emit (an expansion writes no other
   * name but its input's and its nested macros'), or null when an arm calls
   * a macro named by a metavariable or carries an attribute that may be a
   * macro, either of which could write any name.
   */
  implWords: string[] | null;
  /** Names that a `use` anywhere in the transcribers binds (`*`: unknown).
   * A macro invoked inside this expansion, at any depth, whose name starts
   * with one of them may be the imported one, not the one it looks like. */
  useNames: string[];
  /** First segment of every macro name the transcribers invoke. */
  macroHeads: string[];
};

/** Names an item statement in `seq` binds, `*` when not readable. */
function itemNames(seq: Node[]): string[] {
  const names: string[] = [];
  for (let i = 0; i < seq.length; i++) {
    const w = word(seq[i]!);
    if (!ITEM_WORDS.has(w)) continue;
    if (w === "use") {
      let j = i + 1;
      const tree: Node[] = [];
      while (j < seq.length && seq[j]!.type !== ";") tree.push(seq[j++]!);
      const leaves = (ns: Node[]): void => {
        for (let k = 0; k < ns.length; k++) {
          const n = ns[k]!;
          if (isGroup(n)) leaves(inner(n));
          else if (n.type === "*" || n.type === "metavariable") names.push("*");
          else if (word(n) === "as" && ns[k + 1]) {
            names.pop();
            names.push(word(ns[k + 1]!));
            k++;
          } else if (
            ["identifier", "self", "super", "crate"].includes(n.type) &&
            ns[k + 1]?.type !== "::"
          )
            names.push(word(n));
        }
      };
      leaves(tree);
      i = j;
      continue;
    }
    if (w === "impl" || w === "extern") {
      // `extern crate x as y;` binds y; impl blocks bind nothing.
      if (w === "extern" && word(seq[i + 1] ?? seq[i]!) === "crate") {
        const j = i + 2;
        let name = seq[j] ? word(seq[j]) : "*";
        if (seq[j + 1] && word(seq[j + 1]!) === "as")
          name = seq[j + 2] ? word(seq[j + 2]!) : "*";
        names.push(name || "*");
      } else if (w === "extern") names.push("*");
      continue;
    }
    const next = seq[i + (seq[i + 1]?.type === "!" ? 2 : 1)];
    if (!next || next.type === "metavariable") names.push("*");
    else if (next.type === "identifier") names.push(word(next));
  }
  return names;
}

/**
 * Pattern positions in a token sequence: after `let` to the `=`, `for` to
 * `in`, and match-arm heads up to `=>`. Calls are never recorded there.
 */
function patternMask(seq: Node[], arms: boolean): boolean[] {
  const mask = seq.map(() => false);
  let armStart = arms;
  for (let i = 0; i < seq.length; i++) {
    const w = word(seq[i]!);
    if (armStart) {
      let j = i;
      while (j < seq.length && seq[j]!.type !== "=>") mask[j++] = true;
      i = j;
      armStart = false;
      continue;
    }
    if (
      arms &&
      (seq[i]!.type === "," ||
        (isGroup(seq[i]) && opens(seq[i], "{") && seq[i - 1]?.type === "=>"))
    )
      armStart = seq[i]!.type === "," || seq[i + 1]?.type !== ",";
    if (w === "let" || w === "for") {
      const stop = w === "let" ? "=" : "in";
      let j = i + 1;
      while (j < seq.length && word(seq[j]!) !== stop && seq[j]!.type !== ";")
        mask[j++] = true;
      i = j;
    }
  }
  return mask;
}
const matchArmsGroup = (seq: Node[], i: number): boolean => {
  if (!opens(seq[i], "{")) return false;
  for (let j = i - 1; j >= 0; j--) {
    if (word(seq[j]!) === "match") return true;
    if (seq[j]!.type === ";" || opens(seq[j], "{")) return false;
  }
  return false;
};

/**
 * `#[name ...]` at `top[i]` where `name` is a built-in inert attribute (a lint
 * level such as `allow`): it cannot add or rewrite code at the site.
 */
function inertAttribute(top: readonly Node[], i: number): boolean {
  const group = top[i + 1];
  if (!opens(group, "[")) return false;
  const head = inner(group!)[0];
  return !!head && attributeRules.get(word(head))?.effect === "inert";
}

/** Analyse one `macro_definition` node. */
export function macroProfile(definition: Node): MacroProfile {
  const rules = definition.namedChildren.filter((c) => c.type === "macro_rule");
  let readable = rules.length > 0,
    neutral = true,
    itemNeutral = true;
  const nested = new Set<string>(),
    scopeNames = new Set<string>(),
    forwardTargets = new Set<string>(),
    forwardShadow = new Set<string>(),
    calls: MacroProfile["calls"] = [],
    bodyMacros: MacroProfile["bodyMacros"] = [],
    useNames = new Set<string>(),
    macroHeads = new Set<string>();
  let forwards = true,
    clean = true,
    scopeInputCanBind = false,
    scopeOpaque = false,
    scopeKeywordFromInput = false,
    scopeImplOnly = rules.length > 0;
  let blockLocal = false;
  for (let a = definition.parent; a && a.type !== "source_file"; a = a.parent)
    if (a.type === "block") blockLocal = true;
  for (const rule of rules) {
    const matcher = field(rule, "left"),
      body = field(rule, "right");
    if (!matcher || !body) {
      readable = false;
      continue;
    }
    // Fragment kinds by metavariable name.
    const kinds = new Map<string, string>();
    for (const b of descendantsOfType(matcher, "token_binding_pattern")) {
      const v = b.namedChildren.find((c) => c.type === "metavariable"),
        k = b.namedChildren.find((c) => c.type === "fragment_specifier");
      if (v && k) kinds.set(v.text, k.text);
    }
    // Whole-input forwarding: the matcher is exactly `$($x:tt)*` (or `+`),
    // or empty. Any other matcher shape is left unproved.
    const m = inner(matcher).filter((c) => !c.type.endsWith("comment"));
    let whole: string | null = null;
    if (m.length === 1 && m[0]!.type === "token_repetition_pattern") {
      const parts = m[0]!.children.filter((c) => !c.type.endsWith("comment"));
      const bindings = parts.filter((c) => c.type === "token_binding_pattern");
      const op = parts.at(-1)?.type;
      if (
        bindings.length === 1 &&
        parts.length === 5 &&
        (op === "*" || op === "+") &&
        kinds.get(bindings[0]!.namedChildren[0]!.text) === "tt"
      )
        whole = bindings[0]!.namedChildren[0]!.text;
    }
    const takesInput = m.length > 0;
    let armForwards = false;
    // Neutrality: inspect the top level of the transcriber.
    const transcriber = inner(body);
    scopeImplOnly &&= implSequence(transcriber);
    const top = flat(transcriber);
    const scope = inspectScope(top, kinds, scopeNames);
    scopeInputCanBind ||= scope.inputCanBind;
    scopeOpaque ||= scope.opaque || !scopeRepetitionsAreWhole(transcriber);
    scopeKeywordFromInput ||= scope.keywordFromInput;
    for (let i = 0; i < top.length; i++) {
      const n = top[i]!,
        w = word(n);
      // `if let`, `while let` and let chains bind only inside their block.
      const statementLet =
        w === "let" &&
        !["if", "while", "&&"].includes(top[i - 1] ? word(top[i - 1]!) : "");
      if (statementLet) neutral = false;
      if (ITEM_WORDS.has(w) || (n.type === "#" && !inertAttribute(top, i)))
        neutral = itemNeutral = false;
      if (
        n.type === "metavariable" &&
        !(n.text === "$crate" && top[i + 1]?.type === "::")
      ) {
        const kind = kinds.get(n.text);
        if (!kind || ["tt", "item", "stmt"].includes(kind))
          neutral = itemNeutral = false;
        if (top[i + 1]?.type === "!") neutral = itemNeutral = false;
      }
    }
    for (const { call } of invocations(top, () => {
      neutral = itemNeutral = false;
    }))
      if (
        call.name.split("::").some((s) => s.startsWith("$") && s !== "$crate")
      )
        neutral = itemNeutral = false;
      else nested.add(call.name);
    // Code positions: walk groups, skipping nested invocations other than the
    // standard format macros (their arguments are expressions).
    const armCalls: typeof calls = [];
    const bindsLocals = descendantsOfType(body, [
      "let",
      "|",
      "||",
      "match",
      "for",
      "fn",
    ]).some(() => true);
    const armMacros: typeof bodyMacros = [];
    const sites: { target: string; shadow: string[] }[] = [];
    let strayUse = false;
    const visitSeq = (
      seq: Node[],
      shadow: string[],
      arms: boolean,
      repeated = false,
      within: string[] = [],
    ) => {
      const bound = itemNames(seq);
      for (const x of bound) useNames.add(x);
      const here = [...shadow, ...bound];
      const mask = patternMask(seq, arms);
      const skipped = new Set<number>();
      // Attributes (cfg and others) and items other than `use` make the
      // expansion unclean. A nested `macro_rules!`/`macro` definition is not
      // code at this site: nothing in it is read.
      for (let i = 0; i < seq.length; i++) {
        const w = word(seq[i]!);
        if (seq[i]!.type === "#") clean = false;
        if (ITEM_WORDS.has(w) && w !== "use") clean = false;
        if (w === "macro_rules" || w === "macro") {
          let j = i + 1;
          while (j < seq.length && !isGroup(seq[j])) j++;
          for (let k = i; k <= j && k < seq.length; k++) skipped.add(k);
        }
      }
      const calls = invocations(seq).filter(
        ({ call }) => !skipped.has(seq.indexOf(call.group)),
      );
      for (const { at, call } of calls) {
        macroHeads.add(call.name.replace(/^::/, "").split("::")[0]!);
        const groupIndex = seq.indexOf(call.group);
        skipped.add(groupIndex);
        const contents = inner(call.group);
        const forwardIndex = contents.findIndex(
          (c) =>
            c.type === "token_repetition" &&
            inner(c).length === 1 &&
            inner(c)[0]!.text === whole,
        );
        if (whole && forwardIndex >= 0) {
          const before = contents[forwardIndex - 1];
          const repetition = contents[forwardIndex]!;
          const separator = repetition.children.filter(
            (c) => !c.type.endsWith("comment"),
          );
          const plain =
            separator.length === 5 &&
            ["*", "+"].includes(separator.at(-1)!.type);
          // A forward site inside a repetition may be emitted zero times.
          if (
            plain &&
            !repeated &&
            (!before || before.type === ",") &&
            forwardIndex === contents.length - 1
          ) {
            sites.push({ target: call.name, shadow: here });
            armForwards = true;
          }
        }
        if (whole)
          for (const v of descendantsOfType(call.group, "metavariable"))
            if (v.text === whole && forwardIndex < 0) strayUse = true;
        const std = standardFormatName(call.name);
        // The forwarded repetition is accounted for above; read the rest.
        const forwarded =
          sites.at(-1)?.target === call.name && forwardIndex >= 0;
        const rest = forwarded
          ? contents.filter((_, i) => i !== forwardIndex)
          : contents;
        if (std)
          visitSeq(
            std && FIRST_PIECE_ONLY.has(std) ? pieces(rest, false)[0]! : rest,
            here,
            false,
            repeated,
            [...within, call.name],
          );
        if (
          call.name.split("::").some((x) => x.startsWith("$") && x !== "$crate")
        )
          clean = false;
        else armMacros.push({ name: call.name, shadow: here, repeated });
        void at;
      }
      for (let i = 0; i < seq.length; i++) {
        const n = seq[i]!;
        if (isGroup(n)) {
          if (!skipped.has(i))
            visitSeq(inner(n), here, matchArmsGroup(seq, i), repeated, within);
          if (opens(n, "(") && !mask[i] && !skipped.has(i)) {
            const path = pathEndingAt(seq, i - 1);
            const before = path ? seq[path.start - 1] : undefined;
            if (
              path &&
              !mask[path.start] &&
              !path.segments.some((s) => s.startsWith("$") && s !== "$crate") &&
              before?.type !== "." &&
              !(before && ITEM_WORDS.has(word(before)))
            )
              armCalls.push({
                repeated,
                within,
                local:
                  (bindsLocals || blockLocal) && path.segments.length === 1,
                path: path.segments.join("::"),
                argumentCount: pieces(inner(n), false).filter((p) => p.length)
                  .length,
                shadow: here,
              });
          }
        } else if (n.type === "token_repetition" && !skipped.has(i))
          visitSeq(inner(n), here, false, true, within);
        else if (whole && n.type === "metavariable" && n.text === whole)
          strayUse = true;
      }
    };
    visitSeq(inner(body), [], false);
    if (takesInput && (!armForwards || strayUse)) forwards = false;
    for (const s of sites) {
      forwardTargets.add(s.target);
      for (const x of s.shadow) forwardShadow.add(x);
    }
    calls.push(...armCalls);
    bodyMacros.push(...armMacros);
  }
  if (!readable) neutral = itemNeutral = false;
  // A `use` in the expansion that could rebind a macro name the expansion
  // invokes (or any name, for a glob) leaves the expansion unclean.
  if (useNames.has("*") || [...useNames].some((x) => macroHeads.has(x)))
    clean = false;
  return {
    readable,
    neutral,
    itemNeutral,
    nested: [...nested].sort(),
    scope: {
      names: [...scopeNames].sort(),
      inputCanBind: scopeInputCanBind,
      opaque: !readable || scopeOpaque,
      keywordFromInput: scopeKeywordFromInput,
      ...(readable && scopeOpaque && scopeImplOnly ? { implOnly: true } : {}),
    },
    forwards: readable && forwards ? [...forwardTargets].sort() : null,
    forwardShadow: [...forwardShadow].sort(),
    arms: rules.length,
    clean: readable && clean,
    blockLocal,
    useNames: [...useNames].sort(),
    macroHeads: [...macroHeads].sort(),
    calls,
    bodyMacros,
    implWords: readable ? transcriberWords(rules) : null,
  };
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

/** The identifiers of the arms' transcribers, or null as for `implWords`. */
function transcriberWords(rules: readonly Node[]): string[] | null {
  const words = new Set<string>();
  for (const rule of rules) {
    const body = rule.namedChildren.at(-1);
    if (!body) return null;
    const text = body.text;
    // A macro named by a metavariable can be any macro.
    if (/\$\s*[_\p{ID_Start}][_\p{ID_Continue}]*\s*!/u.test(text)) return null;
    // An attribute is inert, a standard derive, or may write anything.
    for (const m of text.matchAll(/#\s*!?\s*\[\s*([^\]]*)/g)) {
      const head =
        m[1]!.match(/^[_\p{ID_Start}][_\p{ID_Continue}]*/u)?.[0] ?? "";
      if (head === "derive") {
        const names = m[1]!
          .slice(m[1]!.indexOf("(") + 1)
          .split(/[,)]/)
          .map((x) => x.trim())
          .filter(Boolean);
        if (!names.every((n) => standardDerives.has(n))) return null;
      } else if (attributeRules.get(head)?.effect !== "inert") return null;
    }
    for (const w of text.match(/[_\p{ID_Start}][_\p{ID_Continue}]*/gu) ?? [])
      words.add(w);
  }
  return [...words].sort();
}
