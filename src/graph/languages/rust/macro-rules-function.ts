// SPDX-License-Identifier: MIT
/** Token facts for one function emitted by a single macro arm. */
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import {
  consumingBuiltins,
  inner,
  isGroup,
  ITEM_WORDS,
  opens,
  word,
} from "./macro-rules-tokens.js";
import { conditionalAttributes } from "./parse-attribute-rules.js";

/**
 * A single conditional attribute on an otherwise plain function. In its
 * body only expression fragments can supply code. A nested macro must
 * consume its input, and the resolver must still check its binding.
 */
export function functionAttribute(
  tokens: Node[],
  kinds: Map<string, string>,
): string | undefined {
  const [hash, attr, fn, name, params, body] = tokens;
  if (
    tokens.length !== 6 ||
    hash?.type !== "#" ||
    !attr ||
    !opens(attr, "[") ||
    !fn ||
    word(fn) !== "fn" ||
    !name ||
    !(name.type === "identifier" || kinds.get(name.text) === "ident") ||
    !params ||
    !opens(params, "(") ||
    inner(params).length ||
    !body ||
    !opens(body, "{")
  )
    return;
  const [head, extra] = inner(attr);
  if (!head || extra || !conditionalAttributes.has(word(head))) return;

  function safe(group: Node): boolean {
    const seq = inner(group);
    for (let i = 0; i < seq.length; i++) {
      const token = seq[i]!;
      if (token.type === "!") {
        const macro = seq[i - 1];
        if (
          !macro ||
          macro.type !== "identifier" ||
          seq[i - 2]?.type === "::" ||
          !consumingBuiltins.has(word(macro)) ||
          !isGroup(seq[i + 1])
        )
          return false;
        i++;
      } else if (
        token.type === "#" ||
        token.type === "token_repetition" ||
        ITEM_WORDS.has(word(token)) ||
        (token.type === "metavariable" && kinds.get(token.text) !== "expr") ||
        (isGroup(token) && !safe(token))
      )
        return false;
    }
    return true;
  }
  if (safe(body)) return word(head);
}

/** The entire initializer of a let statement, outside patterns and guards. */
export function letInitializer(
  seq: Node[],
  start: number,
  end: number,
): boolean {
  const binding = seq[start - 2],
    keyword = seq[start - 3];
  return (
    seq[start - 1]?.type === "=" &&
    seq[end + 1]?.type === ";" &&
    !!binding &&
    (binding.type === "identifier" || opens(binding, "(")) &&
    !!keyword &&
    word(keyword) === "let" &&
    (start === 3 || seq[start - 4]?.type === ";")
  );
}
