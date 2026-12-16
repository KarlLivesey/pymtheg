// SPDX-License-Identifier: MIT
import type { NodeDetail } from "../../src/studio/code-graph-detail";

export function CodeGraphLinkHint({
  detail,
  onShowInFile,
}: {
  detail: NodeDetail;
  onShowInFile: ((path: string, id: string) => void) | null;
}) {
  const example =
    detail.rustDependency ??
    detail.goImport ??
    detail.missingGlobalTypes ??
    detail.tsImport;
  if (!example) return null;
  const { name, line, sourceId } = example;
  const { title, reason, advice } = guidance(detail);
  return (
    <section className="code-graph-warning" aria-label={title}>
      <h3>{title}</h3>
      <p>
        {detail.tsImport
          ? "The graph couldn’t resolve"
          : "The graph couldn’t confirm"}{" "}
        <code>{name}</code> on line {line}
        {reason ? <> because {reason}</> : "."}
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

function guidance({ rustDependency, goImport: go, tsImport }: NodeDetail) {
  if (tsImport?.reason === "unresolved-alias")
    return {
      title: "Unresolved import alias",
      reason: null,
      advice: (
        <>
          Check the alias in <code>tsconfig.json</code> or{" "}
          <code>package.json</code>. Make sure it points to the intended file.
        </>
      ),
    };
  if (tsImport)
    return {
      title: "Unresolved module import",
      reason: null,
      advice:
        "Check the path and its spelling. For assets, check the project’s module declarations.",
    };
  if (rustDependency)
    return {
      title: "Missing Rust dependency source",
      reason: (
        <>
          the source for the <code>{rustDependency.crate}</code> crate was
          unavailable during indexing.
        </>
      ),
      advice: (
        <>
          If you trust this workspace, run <code>cargo fetch</code> in its
          directory.
        </>
      ),
    };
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
