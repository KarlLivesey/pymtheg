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
  const title = go ? "Unresolved Go package name" : "Missing global types";
  return (
    <section className="code-graph-warning" aria-label={title}>
      <h3>{title}</h3>
      <p>
        The graph couldn’t confirm <code>{name}</code> on line {line} because{" "}
        {go
          ? "more than one import could supply the package name."
          : "the global type declarations may be incomplete."}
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
        {advice(go)} After changes, run <code>pymtheg graph index</code> from
        the project root.
      </p>
    </section>
  );
}

function advice(go: NodeDetail["goImport"]) {
  if (!go)
    return (
      <>
        Check <code>compilerOptions.types</code>, type references and the
        project’s installed type packages.
      </>
    );
  if (go.reason === "dependency-not-downloaded")
    return (
      <>
        Dependency source was missing. If you trust this module, run{" "}
        <code>go mod download</code> in its directory.
      </>
    );
  return "Check the imported packages’ declared names and any import aliases.";
}
