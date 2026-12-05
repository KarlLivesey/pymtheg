// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import type { z } from "zod";
import type { PlanItem } from "../../src/architecture/schema";
import {
  sourceContractDetailSchema,
  type sourceContractPageSchema,
} from "../../src/shared/source-contracts";
import { api } from "./api";

export type Page = z.infer<typeof sourceContractPageSchema>;
type Detail = z.infer<typeof sourceContractDetailSchema>;
// One linked source component: its current and recorded source and the
// dependency changes that need review.
export function SourcePlanLink({
  id,
  page,
  revision,
  item,
  onOpenSource,
  showDependencies = true,
  onFindReplacement,
  onPreviewReplacement,
  onReviewableChange,
}: {
  id: string;
  page: Page;
  revision: string;
  item: PlanItem;
  onOpenSource?: ((file: string) => void) | undefined;
  showDependencies?: boolean;
  onFindReplacement?: (() => void) | undefined;
  onPreviewReplacement?: ((id: string) => void) | undefined;
  onReviewableChange?:
    | ((id: string, snapshotId: string, available: boolean | null) => void)
    | undefined;
}) {
  // The detail shown belongs to the inputs that loaded it.
  const inputs = [
    id,
    page.snapshotId,
    revision,
    item.sourceExpectations,
    item.sourceHashes,
  ];
  const [loaded, setLoaded] = useState<{
    inputs: unknown[];
    detail: Detail | null;
    error: string;
  } | null>(null);
  const current =
    loaded && loaded.inputs.every((value, i) => value === inputs[i])
      ? loaded
      : null;
  const detail = current?.detail ?? null,
    error = current?.error ?? "";
  const [inspecting, setInspecting] = useState<string | null>(null);
  const changes = detail?.changedDependencies ?? [];
  useEffect(() => {
    const cancel = new AbortController();
    const inputs = [
      id,
      page.snapshotId,
      revision,
      item.sourceExpectations,
      item.sourceHashes,
    ];
    onReviewableChange?.(id, page.snapshotId, null);
    void api(
      "architecture/source-contract",
      {
        id,
        snapshotId: page.snapshotId,
        revision: revision || undefined,
        expectations: item.sourceExpectations,
        sourceHashes: item.sourceHashes,
      },
      cancel.signal,
    )
      .then((value) => {
        const next = sourceContractDetailSchema.parse(value);
        setLoaded({ inputs, detail: next, error: "" });
        onReviewableChange?.(
          id,
          page.snapshotId,
          !!next.current && next.current.modelStatus !== "ambiguous",
        );
      })
      .catch((e) => {
        if (!cancel.signal.aborted) {
          setLoaded({ inputs, detail: null, error: String(e) });
          onReviewableChange?.(id, page.snapshotId, false);
        }
      });
    return () => cancel.abort();
  }, [
    id,
    page.snapshotId,
    revision,
    item.sourceExpectations,
    item.sourceHashes,
    onReviewableChange,
  ]);
  return (
    <section className="source-plan-card" aria-label={`Source link ${id}`}>
      <h4>{id.slice(id.lastIndexOf("#") + 1)}</h4>
      <p className="source-plan-location">{id.slice(7, id.lastIndexOf("#"))}</p>
      {error && <p role="alert">{error}</p>}
      {detail && (
        <>
          {!detail.current && (
            <div>
              <p role="alert">
                This component is unavailable in the checked source. If it was
                renamed or moved, find its replacement and compare both versions
                before changing this link.
              </p>
              {onFindReplacement && (
                <button
                  type="button"
                  className="button secondary"
                  onClick={onFindReplacement}
                >
                  Find a renamed or moved component
                </button>
              )}
              {detail.replacements.length > 0 && (
                <section aria-label="Suggested source replacements">
                  <p>{detail.replacementScope}</p>
                  {detail.replacements.map((candidate) => (
                    <div key={candidate.id}>
                      <code>{candidate.signature}</code>
                      <p>
                        {candidate.file} · {candidate.reason}
                      </p>
                      {onPreviewReplacement && (
                        <button
                          type="button"
                          className="button secondary"
                          onClick={() => onPreviewReplacement(candidate.id)}
                        >
                          Compare with {candidate.name}
                        </button>
                      )}
                    </div>
                  ))}
                  {detail.replacementCount > detail.replacements.length && (
                    <p>
                      Showing {detail.replacements.length} of{" "}
                      {detail.replacementCount} suggestions. Use the component
                      search to inspect other candidates.
                    </p>
                  )}
                </section>
              )}
            </div>
          )}
          {!!changes.length && (
            <p role="status">
              This component or a current dependency changed since this plan was
              saved: {changes.join(", ")}
            </p>
          )}
          {detail.dependencyPaths.map((path) => (
            <p key={path.target}>
              Why this affects this component: {path.truncated ? "… → " : ""}
              {path.via
                .map((id) => id.slice(id.lastIndexOf("#") + 1))
                .join(" → ")}
              {path.truncated ? " (path shortened)" : ""}
            </p>
          ))}
          {showDependencies &&
            changes
              .filter((target) => target !== id)
              .map((target) => (
                <button
                  key={target}
                  className="text-link"
                  type="button"
                  onClick={() => setInspecting(target)}
                >
                  Inspect {target}
                </button>
              ))}
          {showDependencies && inspecting && (
            <SourcePlanLink
              id={inspecting}
              page={page}
              revision={revision}
              item={item}
              onOpenSource={onOpenSource}
              showDependencies={false}
            />
          )}
          {detail.recorded &&
            detail.current?.source === detail.recorded.source &&
            !!changes.length && (
              <p>
                The displayed declaration text is unchanged. Inspect the changed
                dependency or binding above before accepting the new design.
              </p>
            )}
          {detail.current && (
            <>
              <p>
                Current saved source · {detail.current.file} ·{" "}
                {detail.current.modelStatus === "checked"
                  ? "Typed source"
                  : detail.current.modelStatus}
              </p>
              <pre>{detail.current.source}</pre>
              {detail.current.sourceTruncated && (
                <p>
                  Source preview shortened. Open the file to read the complete
                  component.
                </p>
              )}
              {onOpenSource && (
                <button
                  type="button"
                  className="text-link"
                  onClick={() => onOpenSource(detail.current!.file)}
                >
                  Open {detail.current.file} in source editor
                </button>
              )}
            </>
          )}
          {detail.recorded && (
            <details>
              <summary>
                {detail.recordedAtReview
                  ? "Source when this plan was last reviewed"
                  : "Previously retained source (exact review version unavailable)"}
              </summary>
              <pre>{detail.recorded.source}</pre>
              {detail.recorded.sourceTruncated && (
                <p>Recorded source preview shortened.</p>
              )}
            </details>
          )}
        </>
      )}
    </section>
  );
}
