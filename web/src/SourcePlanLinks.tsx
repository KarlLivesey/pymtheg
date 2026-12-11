// SPDX-License-Identifier: MIT
import { sourceFileName } from "../../src/shared/identity-values";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { PlanItem } from "../../src/architecture/schema";
import {
  sourceContractPageSchema,
  sourceSelectionSchema,
} from "../../src/shared/source-contracts";
import { api } from "./api";
import { SourcePlanLink, type Page } from "./SourcePlanLinksCard";
import { SourcePlanLinksChoices } from "./SourcePlanLinksChoices";

export function SourcePlanLinks({
  item,
  revision,
  onChange,
  onOpenSource,
  onBusyChange,
  onBegin,
}: {
  /** The start of an action that may change the record. */
  onBegin?: (() => void) | undefined;
  item: PlanItem;
  revision: string;
  onChange: (item: PlanItem) => void;
  onOpenSource?: ((file: string) => void) | undefined;
  onBusyChange?: ((busy: boolean) => void) | undefined;
}) {
  const [page, setPage] = useState<Page | null>(null);
  const [reviewChecks, setReviewChecks] = useState<
    Record<string, { snapshotId: string; available: boolean | null }>
  >({});
  const onReviewableChange = useCallback(
    (id: string, snapshotId: string, available: boolean | null) => {
      setReviewChecks((checks) => ({
        ...checks,
        [id]: { snapshotId, available },
      }));
    },
    [],
  );
  // Asynchronous handlers continue from the latest committed item.
  const itemRef = useRef(item);
  useLayoutEffect(() => {
    itemRef.current = item;
  });
  const [selecting, setSelecting] = useState(false);
  const readChoice = async (
    snapshotId: string,
    targets: string[],
    signal?: AbortSignal,
  ) =>
    sourceSelectionSchema.parse(
      await api(
        "architecture/source-selection",
        { snapshotId, targets },
        signal,
      ),
    );
  const [query, setQuery] = useState("");
  const [finderOpen, setFinderOpen] = useState(
    () => !item.links.some((link) => link.target.startsWith("source:")),
  );
  // Another plan item opens the finder only when it has no source links.
  const [finderItem, setFinderItem] = useState(item.id);
  if (finderItem !== item.id) {
    setFinderItem(item.id);
    setFinderOpen(
      !item.links.some((link) => link.target.startsWith("source:")),
    );
  }
  const [scopeFile, setScopeFile] = useState("");
  const [repairTarget, setRepairTarget] = useState<string | null>(null);
  const [replacement, setReplacement] = useState<string | null>(null);
  const [request, setRequest] = useState({
    query: "",
    offset: 0,
    snapshot: "",
    generation: 0,
    file: "",
    browseAll: false,
  });
  // A listing request is loading until it settles; a later error replaces
  // the settled outcome until the next request.
  const [settled, setSettled] = useState<typeof request | null>(null),
    [error, setError] = useState("");
  const loading = settled !== request;
  const [errorFor, setErrorFor] = useState(request);
  if (errorFor !== request) {
    setErrorFor(request);
    setError("");
  }
  const reportChange = useEffectEvent(onChange);
  useEffect(() => {
    const cancel = new AbortController();
    const item = itemRef.current;
    const params = new URLSearchParams({
      q: request.query,
      offset: String(request.offset),
      limit: "10",
    });
    if (request.snapshot) params.set("snapshotId", request.snapshot);
    else if (request.file) params.set("file", request.file);
    else if (
      !request.browseAll &&
      item.links.some((l) => l.target.startsWith("source:"))
    )
      params.set(
        "targets",
        JSON.stringify(
          item.links
            .filter((l) => l.target.startsWith("source:"))
            .map((l) => l.target),
        ),
      );
    void api(
      "architecture/source-contracts?" + params.toString(),
      undefined,
      cancel.signal,
    )
      .then(async (value) => {
        const next = sourceContractPageSchema.parse(value);
        setPage(next);
        if (request.generation > 0 && !request.snapshot && !request.file) {
          const targets = itemRef.current.links
            .filter(
              (link) =>
                link.target.startsWith("source:") &&
                (!itemRef.current.sourceExpectations?.[link.target] ||
                  !!itemRef.current.sourceSelections?.[link.target]),
            )
            .map((link) => link.target);
          const choices = await Promise.all(
            targets.map(
              async (target) =>
                [
                  target,
                  await readChoice(next.snapshotId, [target], cancel.signal),
                ] as const,
            ),
          );
          if (!cancel.signal.aborted)
            reportChange({
              ...itemRef.current,
              sourceSelections: {
                ...itemRef.current.sourceSelections,
                ...Object.fromEntries(choices),
              },
              sourceSelectionSnapshot: undefined,
              sourceReviewSnapshot: undefined,
              sourceReviewSelection: undefined,
            });
        }
      })
      .catch((e) => {
        if (!cancel.signal.aborted) setError(String(e));
      })
      .finally(() => {
        if (!cancel.signal.aborted) setSettled(request);
      });
    return () => cancel.abort();
  }, [request]);
  const links = item.links.filter((l) => l.target.startsWith("source:"));
  const reviewable =
    !!page &&
    links.every(
      (link) =>
        reviewChecks[link.target]?.snapshotId === page.snapshotId &&
        reviewChecks[link.target]?.available === true,
    );
  const unavailable =
    !!page &&
    links.some(
      (link) =>
        reviewChecks[link.target]?.snapshotId === page.snapshotId &&
        reviewChecks[link.target]?.available === false,
    );
  useEffect(() => {
    onBusyChange?.(selecting || (loading && links.length > 0));
    return () => onBusyChange?.(false);
  }, [selecting, loading, links.length, onBusyChange]);
  function choose(id: string, snapshotId: string) {
    if (repairTarget) {
      setReplacement(id);
      return;
    }
    onBegin?.();
    setSelecting(true);
    setError("");
    void readChoice(snapshotId, [id])
      .then((choice) => {
        const latest = itemRef.current;
        if (latest.links.some((link) => link.target === id)) return;
        onChange({
          ...latest,
          sourceSelectionSnapshot: undefined,
          sourceSelections: {
            ...latest.sourceSelections,
            [id]: choice,
          },
          links: [...latest.links, { kind: "depends-on", target: id }],
        });
      })
      .catch((error) => setError(String(error)))
      .finally(() => setSelecting(false));
  }
  return (
    <section className="source-plan-links" aria-label="Link checked source">
      <h3>Connect to a checked component</h3>
      <p>
        Link the actual function, type or flow this plan concerns. Later changes
        to it or its dependencies will need review. A link does not prove the
        requirement.
      </p>
      <button
        type="button"
        className="button secondary"
        disabled={loading || selecting}
        onClick={() => {
          // A refresh re-reads the selections of the record's source
          // links; with none it cannot change the record.
          if (links.length) onBegin?.();
          setRequest((r) => ({
            query,
            offset: 0,
            snapshot: "",
            generation: r.generation + 1,
            file: "",
            browseAll: !!repairTarget,
          }));
        }}
      >
        Refresh checked components
      </button>
      {loading && <p role="status">Checking saved source…</p>}
      {selecting && <p role="status">Keeping the selected source details…</p>}
      {error && <p role="alert">{error}</p>}
      {repairTarget && (
        <p role="status">
          Choose a replacement for {repairTarget}. Compare both sources below;
          your saved link stays unchanged until you replace it and save.
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              setRepairTarget(null);
              setReplacement(null);
            }}
          >
            Cancel replacement
          </button>
        </p>
      )}
      <details
        open={finderOpen || !!repairTarget}
        onToggle={(event) => setFinderOpen(event.currentTarget.open)}
      >
        <summary>Choose a source component</summary>
        <details>
          <summary>Choose a source file in a large project</summary>
          <label>
            Source file path
            <input
              className="text-input"
              value={scopeFile}
              placeholder={sourceFileName("design/payments")}
              onChange={(e) => setScopeFile(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="button secondary"
            disabled={loading || !scopeFile.trim()}
            onClick={() =>
              setRequest((r) => ({
                query: "",
                offset: 0,
                snapshot: "",
                generation: r.generation + 1,
                file: scopeFile.trim(),
                browseAll: !!repairTarget,
              }))
            }
          >
            Load source file
          </button>
        </details>
        <label>
          Find a source component
          <input
            className="text-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Component name or source file"
          />
        </label>
        <button
          type="button"
          className="button secondary"
          disabled={loading}
          onClick={() =>
            setRequest((r) => ({
              ...r,
              query,
              offset: 0,
              snapshot: page?.snapshotId ?? "",
            }))
          }
        >
          Find components
        </button>
        {page && !loading && (
          <SourcePlanLinksChoices
            page={page}
            linked={(id) => item.links.some((l) => l.target === id)}
            busy={selecting || loading}
            comparing={!!repairTarget}
            onChoose={(id) => choose(id, page.snapshotId)}
            onOffset={(offset) =>
              setRequest((r) => ({ ...r, offset, snapshot: page.snapshotId }))
            }
          />
        )}
      </details>
      {page &&
        links.map((link) => (
          <SourcePlanLink
            key={link.target}
            id={link.target}
            page={page}
            revision={revision}
            item={item}
            onReviewableChange={onReviewableChange}
            onOpenSource={onOpenSource}
            onFindReplacement={() => {
              setRepairTarget(link.target);
              setReplacement(null);
              setRequest((r) => ({
                ...r,
                query: "",
                offset: 0,
                snapshot: "",
                file: "",
                generation: 0,
                browseAll: true,
              }));
            }}
            onPreviewReplacement={(candidate) => {
              setRepairTarget(link.target);
              setReplacement(candidate);
            }}
          />
        ))}
      {repairTarget && replacement && page && (
        <section aria-label="Compare source replacement">
          <h4>Proposed replacement</h4>
          <p>
            Compare this source with the retained source above. A matching shape
            does not establish that it is the same component.
          </p>
          <SourcePlanLink
            id={replacement}
            page={page}
            revision={revision}
            item={item}
            onOpenSource={onOpenSource}
            showDependencies={false}
          />
          <button
            type="button"
            className="button primary"
            disabled={
              loading ||
              selecting ||
              item.links.some((l) => l.target === replacement)
            }
            onClick={() => {
              setSelecting(true);
              setError("");
              const old = repairTarget,
                next = replacement;
              void readChoice(page.snapshotId, [next])
                .then((choice) => {
                  const latest = itemRef.current;
                  if (!latest.links.some((l) => l.target === old))
                    throw Error(
                      "The original link changed. Select a replacement again.",
                    );
                  onChange({
                    ...latest,
                    links: latest.links.map((l) =>
                      l.target === old ? { ...l, target: next } : l,
                    ),
                    sourceSelections: {
                      ...latest.sourceSelections,
                      [next]: choice,
                    },
                    sourceReviewSelection: undefined,
                    sourceReviewSnapshot: undefined,
                  });
                  setRepairTarget(null);
                  setReplacement(null);
                })
                .catch((e) => setError(String(e)))
                .finally(() => setSelecting(false));
            }}
          >
            Replace source link
          </button>
        </section>
      )}
      {!!links.length && page && (
        <>
          {unavailable && (
            <p role="status">
              A linked component is missing, ambiguous, or could not be checked.
              Remove or replace missing links before reviewing the current
              source. You can save the record with its historical links without
              a new source review.
            </p>
          )}
          <button
            type="button"
            className="button secondary"
            disabled={loading || selecting || !!error || !reviewable}
            onClick={() => {
              const targets = itemRef.current.links
                .filter((link) => link.target.startsWith("source:"))
                .map((link) => link.target);
              setSelecting(true);
              setError("");
              void readChoice(page.snapshotId, targets)
                .then((choice) => {
                  const latest = itemRef.current;
                  const currentTargets = latest.links
                    .filter((link) => link.target.startsWith("source:"))
                    .map((link) => link.target);
                  if (
                    JSON.stringify(currentTargets) !== JSON.stringify(targets)
                  )
                    throw Error(
                      "Links changed during review; inspect the current links and review again.",
                    );
                  onChange({
                    ...latest,
                    sourceReviewSelection: choice,
                    sourceReviewSnapshot: undefined,
                    sourceSelectionSnapshot: undefined,
                  });
                })
                .catch((error) => setError(String(error)))
                .finally(() => setSelecting(false));
            }}
          >
            I reviewed these source components and dependencies
          </button>
          {item.sourceReviewSelection && (
            <p>
              Source review is ready to save. Saving rechecks that this source
              has not changed.
            </p>
          )}
        </>
      )}
    </section>
  );
}
