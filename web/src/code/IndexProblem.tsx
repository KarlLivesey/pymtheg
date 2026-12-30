// SPDX-License-Identifier: MIT
// Why a file could not be read whole, and the way to the next. Where in it is
// seen in its text.
import type { NodeDetail } from "../../../src/studio/code-graph-detail";
import { OpenInEditor } from "../own-editor";
import { CopyLocation } from "../DeclarationSource";

export function IndexProblem({
  detail: {
    file,
    status,
    diagnostic,
    problemLine,
    previousProblem,
    nextProblem,
  },
  onOpenProblem,
}: {
  detail: NodeDetail;
  onOpenProblem: (path: string) => void;
}) {
  const to = (path: string | undefined, label: string) =>
    path && (
      <button
        type="button"
        className="text-link"
        title={path}
        onClick={() => onOpenProblem(path)}
      >
        {label}
      </button>
    );
  return (
    <section
      className="code-graph-warning"
      aria-label="Indexing problem"
      aria-description={[file, diagnostic].filter(Boolean).join(". ")}
    >
      <h3>{status === "failed" ? "Not read" : "Read in part"}</h3>
      {diagnostic && <p>{diagnostic}</p>}
      {problemLine !== undefined && (
        <p className="code-graph-actions">
          <OpenInEditor file={file} line={problemLine} />
          <CopyLocation source={{ file, line: problemLine }} />
        </p>
      )}
      <p>
        What it declares and uses may be missing here. Mend it, then read the
        code again.
      </p>
      {(previousProblem || nextProblem) && (
        <div className="code-graph-actions">
          {to(previousProblem, "Previous problem")}
          {to(nextProblem, "Next problem")}
        </div>
      )}
    </section>
  );
}
