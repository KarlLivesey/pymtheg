// SPDX-License-Identifier: MIT
// What a Markdown text says in words, taken apart as the document reader does
// it (react-markdown): one understanding of what is a heading, code, a table or
// a comment.
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { beginningLength } from "../../src/shared/document-titles";
import { firstSentence } from "../../src/shared/opening";

export interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
}
const reader = unified().use(remarkParse).use(remarkGfm);
const parse = (text: string): MarkdownNode => reader.parse(text);

const fence = /^---[ \t]*$/,
  closes = /^(?:---|\.\.\.)[ \t]*$/,
  isKey =
    /^(?:[\p{L}\p{N}_][\p{L}\p{N}_.-]*|"[^"]*"|'[^']*')[ \t]*:(?:[ \t]|$)/u,
  isItem = /^-(?:[ \t]|$)/;
/** How many brackets a line of YAML leaves open, without those in quotes. */
function opened(line: string): number {
  const bare = line.replace(/"[^"]*"|'[^']*'|(?:^|\s)#.*$/g, "");
  return (
    (bare.match(/[[{]/g)?.length ?? 0) - (bare.match(/[\]}]/g)?.length ?? 0)
  );
}
/** A Markdown document as what stands above its text for programs (YAML front
 * matter), as it is written, and the text. It is that only where all of it can
 * be: names with their values. Whoever shows the document shows both. */
export function partsOf(document: string): {
  matter: string;
  text: string;
  /** Its beginning is front matter, whose end is not here. */
  isOpen?: true;
} {
  const none = { matter: "", text: document },
    lines = document.replace(/^\uFEFF/, "").split(/(?<=\n)/);
  if (!fence.test(lines[0]!.trimEnd())) return none;
  let hasKey = false,
    brackets = 0;
  for (const [i, written] of lines.entries()) {
    if (!i) continue;
    const line = written.replace(/\r?\n$/, "");
    if (closes.test(line))
      return hasKey
        ? {
            matter: lines.slice(1, i).join(""),
            text: lines.slice(i + 1).join(""),
          }
        : none;
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const isInside =
      hasKey && (/^[ \t]/.test(line) || (brackets > 0 && /^[\]}]/.test(line)));
    if (isKey.test(line)) hasKey = true;
    else if (!isInside && !(hasKey && isItem.test(line))) return none;
    brackets = Math.max(0, brackets + opened(line));
  }
  return hasKey ? { ...none, isOpen: true } : none;
}

/** Its words without markup. A picture has none. */
function wordsOf({ type, value, children }: MarkdownNode): string {
  if (type === "text" || type === "inlineCode") return value ?? "";
  if (type === "break" || type === "html") return " ";
  return (children ?? []).map(wordsOf).join("");
}
export const wordsIn = (text: string) => wordsOf(parse(text)).trim();

/** The first paragraph with words of its own, also in a list or a quote. */
export function firstParagraph(node: MarkdownNode): MarkdownNode | undefined {
  for (const child of node.children ?? []) {
    const found =
      child.type === "paragraph"
        ? /[\p{L}\p{N}]/u.test(wordsOf(child))
          ? child
          : undefined
        : child.type === "footnoteDefinition"
          ? undefined
          : firstParagraph(child);
    if (found) return found;
  }
  return undefined;
}

const wordsOfFirst = (children: MarkdownNode[]) => {
  const found = firstParagraph({ type: "root", children });
  return found && wordsOf(found);
};
/** What a picture or a link is called whose address stands elsewhere:
 * `![alt][name]`, `![name]`, `[text][name]` and `[name][]`, but not `[name]`, which
 * can be meant as it stands, nor `rows[0][1]`. */
const namesIn = (words: string) =>
  Array.from(
    words.matchAll(
      /!\[([^[\]]*)\](?:\[([^[\]]*)\])?|(?<![\p{L}\p{N}_)\]])\[([^[\]]*)\]\[([^[\]]*)\]/gu,
    ),
    ([, alt, picture, text, link]) => picture || alt || link || text || "",
  ).filter(Boolean);
/** The words of the first paragraph of a text that is cut off. What follows
 * changes the last of its blocks, but none before it. An address can stand
 * further down, and is taken to. */
function firstWords(text: string): string | undefined {
  const named: string[] = [];
  for (;;) {
    const { children = [] } = parse(
      [...named.map((name) => `[${name}]: #`), "", text].join("\n"),
    );
    const words = wordsOfFirst(children.slice(0, -1)),
      // Each round names what stands in the first paragraph that is left.
      more = namesIn(words ?? "").filter((name) => !named.includes(name));
    if (!more.length) return words;
    named.push(...more);
  }
}

const mostWords = 300;
const read = new Map<string, string | undefined>(),
  mostRead = 2000;
/** Its first heading, as the lists call it; none where it has none near its
 * top. */
export function headingOf(document: string): string | undefined {
  const { children = [] } = parse(
    partsOf(document.slice(0, beginningLength)).text,
  );
  const heading = children.find(({ type }) => type === "heading");
  return (heading && wordsOf(heading).trim()) || undefined;
}
/** The first sentence of a document, by its beginning; none where that does
 * not tell it. It is taken apart once. */
export function openingOf(beginning: string): string | undefined {
  if (read.has(beginning)) return read.get(beginning);
  const opening = readOpening(beginning);
  if (read.size >= mostRead) read.delete(read.keys().next().value!);
  read.set(beginning, opening);
  return opening;
}
export const isOpeningRead = (beginning: string) => read.has(beginning);

function readOpening(beginning: string): string | undefined {
  const { text, isOpen } = partsOf(beginning),
    isCut = beginning.length >= beginningLength;
  // The text begins further down.
  if (isCut && isOpen) return undefined;
  let words: string | undefined;
  if (!isCut) words = wordsOfFirst(parse(text).children ?? []);
  else
    // Mostly it stands near the top, and the rest need not be taken apart.
    for (let length = beginningLength / 8; words === undefined; length *= 2) {
      words = firstWords(text.slice(0, length));
      if (length >= text.length) break;
    }
  if (words === undefined) return undefined;
  const said = firstSentence(words);
  return said.length > mostWords
    ? said.slice(0, mostWords).replace(/\s+\S*$/, "") + " …"
    : said;
}
