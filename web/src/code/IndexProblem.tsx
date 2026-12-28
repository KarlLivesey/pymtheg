// SPDX-License-Identifier: MIT
// Why a file could not be read whole, where in it, and the way to the next.
import type { RefObject } from "react";
import type { NodeDetail } from "../../../src/studio/code-graph-detail";
import { CopyLocation, NumberedSource } from "../DeclarationSource";

export function IndexProblem({
  detail: {
    file,
    status,
    diagnostic,
    problemSource,
    previousProblem,
    nextProblem,
  },
  section,
  onOpenProblem,
}: {
  detail: NodeDetail;
  section: RefObject<HTMLElement | null>;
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
      tabIndex={-1}
      ref={section}
      aria-description={[file, diagnostic].filter(Boolean).join(". ")}
    >
      <h3>
        {status === "failed"
          ? "File indexing failed"
          : "File partially indexed"}
      </h3>
      {diagnostic && <p>{diagnostic}</p>}
      {problemSource && (
        <>
          <h4>Indexed source · line {problemSource.line}</h4>
          <NumberedSource
            lines={problemSource.lines}
            firstLine={problemSource.firstLine}
            highlight={problemSource.line}
          />
          <CopyLocation source={{ file, line: problemSource.line }} />
        </>
      )}
      <p>
        Declarations and links may be missing. Fix the problem and re-index the
        project.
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
