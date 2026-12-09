// SPDX-License-Identifier: MIT
/** A summary as a list row shows it: its first paragraph as plain text.
 * It is read with the Markdown handling the document reader uses, so
 * headings (Markdown or reStructuredText underlines), code blocks, emphasis,
 * code spans and links get one treatment; CSS clamps it to a line and the
 * record's detail shows it whole. */
import { memo } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

interface Node {
  type: string;
  children?: Node[];
}

/** The first paragraph, looking inside lists and quotes. */
function firstParagraph(node: Node): Node | undefined {
  for (const child of node.children ?? []) {
    if (child.type === "paragraph") return child;
    const inner = firstParagraph(child);
    if (inner) return inner;
  }
  return undefined;
}

/** A remark step: the tree becomes its first paragraph alone. */
const onlyFirstParagraph = () => (tree: Node) => {
  const found = firstParagraph(tree);
  tree.children = found ? [found] : [];
};

export const TextGist = memo(function TextGist({ text }: { text: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm, onlyFirstParagraph]}
      // Every element unwrapped: its text, without markup.
      allowedElements={[]}
      unwrapDisallowed
    >
      {text}
    </Markdown>
  );
});
