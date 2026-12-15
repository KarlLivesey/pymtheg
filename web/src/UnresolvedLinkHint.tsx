// SPDX-License-Identifier: MIT
import type { NodeDetail } from "../../src/studio/code-graph-detail";

export function UnresolvedLinkHint({
  detail,
  onShowInFile,
}: {
  detail: NodeDetail;
  onShowInFile: ((path: string, id: string) => void) | null;
}) {
  const go = detail.goImport;
  const example = go ?? detail.missingGlobalTypes;
  if (!example) return null;
  const { name, line, sourceId } = example;
  const { title, reason, advice } = guidance(go);
  return (
    <section className="code-graph-warning" aria-label={title}>
      <h3>{title}</h3>
      <p>
        The graph couldn’t confirm <code>{name}</code> on line {line} because{" "}
        {reason}
      </p>
      {sourceId && onShowInFile && (
        <button
          type="button"
          className="text-link"
          onClick={() => onShowInFile(detail.file, sourceId)}
        >
          Show affected declaration
        </button>
      )}
      <p>
        {advice} After changes, run <code>pymtheg graph index</code> from the
        project root.
      </p>
    </section>
  );
}

function guidance(go: NodeDetail["goImport"]) {
  if (!go)
    return {
      title: "Missing global types",
      reason: "the global type declarations may be incomplete.",
      advice: (
        <>
          Check <code>compilerOptions.types</code>, type references and the
          project’s installed type packages.
        </>
      ),
    };
  if (go.reason === "dependency-not-downloaded")
    return {
      title: "Missing Go dependency source",
      reason: "a dependency’s source was unavailable during indexing.",
      advice: (
        <>
          If you trust this module, run <code>go mod download</code> in its
          directory.
        </>
      ),
    };
  return {
    title: "Unresolved Go package name",
    reason: "more than one import could supply the package name.",
    advice:
      "Check the imported packages’ declared names and any import aliases.",
  };
}
