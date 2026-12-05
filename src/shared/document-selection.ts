// SPDX-License-Identifier: MIT
const folders = new Set([
  "docs",
  "doc",
  "documentation",
  "design",
  "architecture",
  "spec",
  "specs",
]);
export function documentationDirectory(path: string): boolean {
  return folders.has(path.split("/")[0]!.toLowerCase());
}
/**
 * A project document: a prose document format (Markdown, plain text,
 * reStructuredText, AsciiDoc, Org) or a named design JSON file, at the root
 * or in a documentation folder. Images, fonts, styles and other assets kept
 * beside the documents are not documents.
 */
export function projectDocumentationPath(path: string): boolean {
  if (path.includes("/") && !documentationDirectory(path)) return false;
  const name = path.slice(path.lastIndexOf("/") + 1);
  return (
    /\.(md|markdown|mdx|txt|rst|adoc|asciidoc|org)$/i.test(name) ||
    /^(architecture|design|requirements|decisions|contracts)[^/]*\.json$/i.test(
      name,
    )
  );
}

/** Setup reports authored document changes, not the accompanying import ledger. */
export function documentationChanges<
  T extends { added: string[]; changed: string[]; removed: string[] },
>(summary: T): T {
  const visible = (path: string) => !path.startsWith(".pymtheg");
  return {
    ...summary,
    added: summary.added.filter(visible),
    changed: summary.changed.filter(visible),
    removed: summary.removed.filter(visible),
  };
}
