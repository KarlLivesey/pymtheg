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

/** Whether the document reader shows `path` as Markdown (any other
 * document as its exact source). */
export const markdownDocument = (path: string) =>
  /\.(md|markdown)$/i.test(path);

/** Whether a record's summary is prose to render (`TextBody`): a section
 * read from a Markdown document. Any other summary (a catalogue rule, a
 * signature, a record's own field) is literal text: its characters mean
 * what they say ("width*height" is a product, not emphasis). */
export const proseSummary = (record: { kind: string; document: string }) =>
  record.kind === "heading" && markdownDocument(record.document);

/** A table in its own horizontal scroll, so a wide one leaves the page at
 * its width; focusable, so the keyboard can scroll it. */
export const DocumentTable = ({ children }: { children?: ReactNode }) => (
  <div
    className="document-table"
    tabIndex={0}
    role="region"
    aria-label="Document table"
  >
    <table>{children}</table>
  </div>
);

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
          table: DocumentTable,
        }}
      >
        {text}
      </Markdown>
    </div>
  );
});
