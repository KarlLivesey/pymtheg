// SPDX-License-Identifier: MIT
import { VersionPicker } from "./VersionPicker";
import type { ImplementationDraft } from "../../src/studio/implementation-draft";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { api } from "./api";
import {
  graphPageSchema,
  type GraphPage,
} from "../../src/implementation/protocol";
import { ImplementationGraphCapture } from "./ImplementationGraphCapture";
import { useImplementationDetail } from "./ImplementationGraphDetailData";
import { ImplementationGraphDiagram } from "./ImplementationGraphDiagram";
import { ImplementationGraphRecord } from "./ImplementationGraphRecord";
import { statusLabels, statusText } from "./ImplementationGraphStatus";
const version = z.object({
  id: z.string(),
  label: z.string(),
  created: z.string(),
});
const versionsSchema = z.object({
  activeRevision: z.string().nullable(),
  plans: z.array(version),
  observations: z.array(version),
  total: z.number(),
  observationTotal: z.number(),
  offset: z.number(),
  nextOffset: z.number().nullable(),
});
async function fetchVersions() {
  return versionsSchema.parse(await api("implementation/versions"));
}
export function ImplementationGraph({
  runId,
  onChanged,
  drafts = [],
  onDrafts,
  recoverySaved = false,
}: {
  runId?: string | undefined;
  onChanged: () => void;
  drafts?: ImplementationDraft[];
  onDrafts?: ((drafts: ImplementationDraft[]) => void) | undefined;
  recoverySaved?: boolean;
}) {
  const [versions, setVersions] = useState<z.infer<
    typeof versionsSchema
  > | null>(null);
  const [planVersion, setPlanVersion] = useState("");
  const [codeVersion, setCodeVersion] = useState("");
  const [mode, setMode] = useState<"planned" | "existing" | "gaps">("gaps");
  const [page, setPage] = useState<GraphPage | null>(null);
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState("");
  const [label, setLabel] = useState("Working implementation");
  const [captureOpen, setCaptureOpen] = useState(false);
  const draft = drafts.find((d) => d.planId === selected);
  const linkTarget = draft?.nodeId ?? "";
  const note = draft?.note ?? "";
  const pendingSelection = useRef<string | null>(null);
  const recordList = useRef<HTMLDivElement>(null);
  const [refresh, setRefresh] = useState(0);
  const [message, setMessage] = useState("");
  function showVersions(next: z.infer<typeof versionsSchema>) {
    setVersions(next);
    setPlanVersion((v) => v || next.activeRevision || "");
    setCodeVersion((v) => v || next.observations[0]?.id || "");
    return next;
  }
  async function reloadVersions() {
    return showVersions(await fetchVersions());
  }
  useEffect(() => {
    void fetchVersions()
      .then(showVersions)
      .catch((e) => setError(String(e)));
  }, []);
  // A new listing request clears the previous error.
  const pageRequest = JSON.stringify([
    versions?.activeRevision,
    planVersion,
    codeVersion,
    mode,
    query,
    offset,
    refresh,
  ]);
  const [pageRequested, setPageRequested] = useState(pageRequest);
  if (pageRequested !== pageRequest) {
    setPageRequested(pageRequest);
    if (versions?.activeRevision) setError("");
  }
  useEffect(() => {
    if (!versions?.activeRevision) return;
    const abort = new AbortController();
    void api(
      "implementation",
      {
        mode,
        query,
        offset,
        limit: 20,
        ...(planVersion ? { planRevision: planVersion } : {}),
        ...(codeVersion ? { codeRevision: codeVersion } : {}),
      },
      abort.signal,
    )
      .then((raw) => {
        if (!abort.signal.aborted) setPage(graphPageSchema.parse(raw));
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(String(e));
      });
    return () => abort.abort();
  }, [
    versions?.activeRevision,
    planVersion,
    codeVersion,
    mode,
    query,
    offset,
    refresh,
  ]);
  // Another view or version starts without a selected record.
  const view = JSON.stringify([mode, planVersion, codeVersion]);
  const [selectionView, setSelectionView] = useState(view);
  if (selectionView !== view) {
    setSelectionView(view);
    setSelected("");
  }
  const item = page?.items.find((i) => i.id === selected);
  const detail = useImplementationDetail({
    selected,
    view,
    mode,
    planVersion,
    codeVersion,
    linkTarget,
    itemShown: !!item,
    setError,
  });
  const { setReviewed, setCodeOffset, setCodeSearch, setInspectedLink } =
    detail;
  const currentPage =
    !!page &&
    page.planRevision === planVersion &&
    page.mode === mode &&
    page.offset === offset &&
    page.query === query &&
    (!codeVersion || page.codeRevision === codeVersion);
  function editLink(
    patch: Partial<Pick<ImplementationDraft, "nodeId" | "note">>,
  ) {
    if (!item || !page || !onDrafts) return;
    if (!draft && drafts.length >= 100) {
      setError(
        "There are 100 unfinished links. Finish or discard one before starting another.",
      );
      return;
    }
    const next: ImplementationDraft = {
      planId: item.id,
      planName: item.name,
      planHash: item.planHash ?? "",
      planRevision: page.planRevision,
      codeRevision: page.codeRevision ?? "",
      observationId: page.observationId ?? "",
      nodeId: "",
      note: "",
      ...draft,
      ...patch,
    };
    onDrafts([...drafts.filter((d) => d.planId !== item.id), next]);
  }
  function discardDraft(planId: string) {
    onDrafts?.(drafts.filter((d) => d.planId !== planId));
    setReviewed(false);
  }
  useEffect(() => {
    if (!currentPage || !pendingSelection.current) return;
    const target = pendingSelection.current;
    if (page?.items.some((i) => i.id === target)) {
      setSelected(target);
      Array.from(
        recordList.current?.querySelectorAll<HTMLButtonElement>(
          "button[data-record-id]",
        ) ?? [],
      )
        .find((button) => button.dataset.recordId === target)
        ?.focus();
      pendingSelection.current = null;
    }
  }, [page, currentPage]);
  async function capture() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const receipt = z
        .object({
          storage: z.object({
            newBytes: z.number(),
            reusedBytes: z.number(),
            newParts: z.number(),
            reusedParts: z.number(),
          }),
        })
        .parse(
          await api("implementation/observe", {
            files: files
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean),
            label,
            expectedRevision: versions?.activeRevision ?? null,
            ...(runId ? { runId } : {}),
          }),
        );
      const v = await reloadVersions();
      setPlanVersion(v.activeRevision ?? "");
      setCodeVersion(v.observations[0]?.id ?? "");
      setCaptureOpen(false);
      setRefresh((r) => r + 1);
      onChanged();
      setMessage(
        `Code version retained: ${receipt.storage.newBytes.toLocaleString()} new bytes; ${receipt.storage.reusedBytes.toLocaleString()} bytes reused. Review a plan record and choose its code declaration to link them.`,
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function link() {
    if (!page || !item) return;
    setBusy(true);
    setError("");
    try {
      await api("implementation/link", {
        revision: page.activeRevision,
        planId: item.id,
        planHash: item.planHash,
        nodeId: linkTarget,
        observationId: page.observationId,
        note,
      });
      discardDraft(item.id);
      const v = await reloadVersions();
      setPlanVersion(v.activeRevision ?? "");
      setRefresh((r) => r + 1);
      onChanged();
      setMessage(
        "Link saved. Code presence is recorded separately from correctness evidence.",
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function unlink(nodeId: string) {
    if (!page || !item) return;
    setBusy(true);
    setError("");
    try {
      await api("implementation/unlink", {
        revision: page.activeRevision,
        planId: item.id,
        nodeId,
      });
      const next = await reloadVersions();
      setPlanVersion(next.activeRevision ?? "");
      setRefresh((value) => value + 1);
      onChanged();
      setMessage(
        "That link was removed. Other declarations and earlier versions are preserved.",
      );
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  }
  const choose = (id: string) => {
    setSelected(id);
    setCodeOffset(0);
    setCodeSearch("");
  };
  async function reviewRefreshed() {
    pendingSelection.current = selected;
    const next = await reloadVersions();
    setInspectedLink("");
    setPlanVersion(next.activeRevision ?? "");
    setCodeVersion(next.observations[0]?.id ?? "");
    setRefresh((r) => r + 1);
    setMessage(
      "Current versions loaded. Reopen the link comparison to review them; your unfinished draft is retained.",
    );
  }
  async function reviewAccepted() {
    pendingSelection.current = selected;
    const next = await reloadVersions();
    setPlanVersion(next.activeRevision ?? "");
    setRefresh((r) => r + 1);
    onChanged();
    setMessage(
      "Reviewed this link. Other links and unfinished drafts are unchanged.",
    );
  }
  return (
    <section
      className="implementation-workspace"
      aria-label="Planned and existing system"
    >
      <div className="implementation-heading">
        <div>
          <h2>Plan, code and the gap between them</h2>
          <p>
            Keep named versions of what you intend and what exists. Links are
            explicit; a body of code is not proof of correct behaviour.
          </p>
        </div>
        <button
          className="button primary"
          onClick={() => setCaptureOpen((v) => !v)}
          disabled={busy || !versions}
        >
          Capture code version
        </button>
      </div>
      {!!drafts.length && (
        <section
          className="message"
          aria-label="Unfinished implementation links"
        >
          <h3>Unfinished links</h3>
          <p role="status">
            {recoverySaved
              ? "Link drafts saved locally."
              : "Saving link drafts locally…"}{" "}
            Review source again before saving a link.
          </p>
          {drafts.map((saved) => (
            <div key={saved.planId}>
              <button
                className="text-link"
                onClick={() => {
                  pendingSelection.current = saved.planId;
                  setMode("gaps");
                  setQuery(saved.planId);
                  setOffset(0);
                  setPlanVersion(versions?.activeRevision ?? "");
                  setCodeVersion(versions?.observations[0]?.id ?? "");
                  setRefresh((r) => r + 1);
                }}
              >
                Resume link: {saved.planName}
              </button>
              <button
                className="text-link"
                onClick={() => discardDraft(saved.planId)}
              >
                Discard link draft: {saved.planName}
              </button>
            </div>
          ))}
        </section>
      )}
      {captureOpen && (
        <ImplementationGraphCapture
          label={label}
          onLabel={setLabel}
          files={files}
          onFiles={setFiles}
          runId={runId}
          busy={busy}
          ready={!!versions}
          onCapture={capture}
        />
      )}
      {error && (
        <p role="alert" className="message error">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="message">
          {message}
        </p>
      )}
      {!versions ? (
        <p role="status">Loading retained versions…</p>
      ) : !versions.activeRevision ? (
        <div className="implementation-empty">
          <h3>Start with the plan</h3>
          <p>
            Add a requirement or create a design first. When code exists,
            capture it here and link its declarations to your plan.
          </p>
          <p>
            You can also capture an existing project's source now; no
            implementation is invented for an empty project.
          </p>
        </div>
      ) : (
        <>
          <div className="implementation-controls">
            <button
              className="button secondary"
              onClick={() =>
                void reloadVersions()
                  .then(() => setRefresh((n) => n + 1))
                  .catch((e) => setError(String(e)))
              }
            >
              Refresh versions
            </button>
            <VersionPicker
              kind="plan"
              value={planVersion}
              onChange={(id) => {
                setPlanVersion(id);
                setOffset(0);
              }}
              refresh={`${refresh}:${versions.activeRevision}`}
            />
            <VersionPicker
              kind="code"
              value={codeVersion}
              onChange={(id) => {
                setCodeVersion(id);
                setOffset(0);
              }}
              refresh={`${refresh}:${versions.activeRevision}`}
            />
          </div>
          <div
            className="implementation-tabs"
            role="group"
            aria-label="System graph view"
          >
            {(
              [
                ["planned", "Planned system"],
                ["existing", "Existing code"],
                ["gaps", "Implementation gaps"],
              ] as const
            ).map(([id, title]) => (
              <button
                className="button secondary"
                key={id}
                aria-pressed={mode === id}
                onClick={() => {
                  setMode(id);
                  setOffset(0);
                }}
              >
                {title}
              </button>
            ))}
          </div>
          {!currentPage && (
            <p role="status">
              {error
                ? "No results are available for this selection."
                : "Loading the selected snapshots…"}
            </p>
          )}
          {page && currentPage && (
            <>
              <div className="implementation-counts">
                {Object.entries(page.counts)
                  .filter(([, n]) => n > 0)
                  .map(([s, n]) => (
                    <span key={s}>
                      <b>{n}</b> {statusLabels[s] ?? s}
                    </span>
                  ))}
              </div>
              {mode !== "existing" && (
                <p className="implementation-boundary">
                  Counts show every condition; one record can appear in more
                  than one count.
                </p>
              )}
              <p className="implementation-boundary">
                {page.coverage
                  ? `Code declaration coverage: ${page.coverage.declarations}. Relationship coverage: ${page.coverage.relationships}.`
                  : "No code observed for this comparison."}{" "}
                {page.meaning}
              </p>
              <details className="implementation-limits">
                <summary>Observation limits</summary>
                <ul>
                  {page.limitations.map((limit, i) => (
                    <li key={i}>{limit}</li>
                  ))}
                </ul>
              </details>
              <label className="implementation-search">
                Find a record or declaration
                <input
                  type="search"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setOffset(0);
                  }}
                />
              </label>
              <div className="implementation-layout">
                <div>
                  <ImplementationGraphDiagram
                    mode={mode}
                    items={page.items}
                    edges={page.edges}
                    selected={selected}
                    onChoose={choose}
                  />
                  <div
                    className="implementation-list"
                    ref={recordList}
                    role="list"
                    aria-label="System records"
                  >
                    {page.items.map((n) => (
                      <div role="listitem" key={n.id}>
                        <button
                          disabled={busy || !currentPage}
                          className={selected === n.id ? "selected" : ""}
                          data-record-id={n.id}
                          onClick={() => {
                            setSelected(n.id);
                            setCodeOffset(0);
                            setCodeSearch("");
                          }}
                        >
                          <strong>{n.name}</strong>
                          <span>
                            {statusText(n)}
                            {!!n.linkCount &&
                              ` · ${n.linkCount} link${n.linkCount === 1 ? "" : "s"}`}
                          </span>
                          <small>{n.id}</small>
                        </button>
                      </div>
                    ))}
                  </div>
                  {!page.items.length && (
                    <p>No matching records in this version and scope.</p>
                  )}
                  <div className="implementation-pagination">
                    <button
                      className="button secondary"
                      disabled={offset === 0}
                      onClick={() => setOffset(Math.max(0, offset - 20))}
                    >
                      Previous
                    </button>
                    <span>
                      {page.total
                        ? `${offset + 1}–${offset + page.items.length}`
                        : "0"}{" "}
                      of {page.total}
                    </span>
                    <button
                      className="button secondary"
                      disabled={page.nextOffset === null}
                      onClick={() => setOffset(page.nextOffset!)}
                    >
                      Next
                    </button>
                  </div>
                </div>
                <aside
                  className="implementation-detail"
                  aria-label="Selected implementation record"
                >
                  {item ? (
                    <ImplementationGraphRecord
                      item={item}
                      page={page}
                      detail={detail}
                      mode={mode}
                      selected={selected}
                      planVersion={planVersion}
                      codeVersion={codeVersion}
                      busy={busy}
                      draft={draft}
                      linkTarget={linkTarget}
                      note={note}
                      onEdit={editLink}
                      onLink={link}
                      onUnlink={unlink}
                      onReviewRefresh={reviewRefreshed}
                      onReviewAccepted={reviewAccepted}
                    />
                  ) : (
                    <>
                      <h3>Inspect a connection</h3>
                      <p>
                        Select a record from the list to see its source
                        identity, relationships and implementation gap.
                      </p>
                    </>
                  )}
                </aside>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
