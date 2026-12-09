// SPDX-License-Identifier: MIT
/** A summary as a list row shows it (`TextGist`): its first paragraph as
 * plain text, clamped to a line by CSS; and as a record's detail shows it
 * (`TextBody`): whole, its markup rendered. Both read it with the Markdown
 * handling the document reader uses, so headings (Markdown or
 * reStructuredText underlines), code blocks, emphasis, code spans and links
 * get one treatment. */
import { memo, type ReactNode } from "react";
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

/** A heading inside a summary, below the record's own title. */
const SummaryHeading = ({ children }: { children?: ReactNode }) => (
  <h4>{children}</h4>
);

export const TextBody = memo(function TextBody({ text }: { text: string }) {
  return (
    <div className="record-summary">
      <Markdown
        remarkPlugins={[remarkGfm]}
        // A link shows its text and an image its description: a summary
        // opens and loads nothing (the document reader follows links).
        disallowedElements={["a"]}
        unwrapDisallowed
        components={{
          h1: SummaryHeading,
          h2: SummaryHeading,
          h3: SummaryHeading,
          h4: SummaryHeading,
          h5: SummaryHeading,
          h6: SummaryHeading,
          img: ({ alt }) => <span>[Image: {alt || "no description"}]</span>,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
});
