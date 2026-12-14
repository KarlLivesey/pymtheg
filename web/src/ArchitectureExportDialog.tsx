// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from "react";
import { withdrawalEvents } from "../../src/architecture/acknowledgements";
import { revisionSchema } from "../../src/architecture/schema";
import { api } from "./api";
import { AnalysisList } from "./AnalysisList";
import { downloadJson, object } from "./app-helpers";

function documentPaths(snapshots: unknown[]) {
  const paths = new Set<string>();
  for (const snapshot of snapshots) {
    if (!object(snapshot) || !Array.isArray(snapshot.documents))
      throw Error("Studio could not read the document list.");
    for (const doc of snapshot.documents) {
      if (!object(doc) || typeof doc.path !== "string")
        throw Error("Studio could not read a document path.");
      paths.add(doc.path);
    }
  }
  return [...paths];
}

function reviewerNames(revisions: unknown[]) {
  const reviewers = new Set<string>();
  for (const revision of revisions) {
    if (!object(revision)) throw Error("Studio could not read a revision.");
    const records = revisionSchema.shape.reviewRecords.safeParse(
      revision.reviewRecords,
    );
    if (!records.success)
      throw Error("Studio could not read the branch reviews.");
    for (const record of records.data ?? []) {
      if (record.reviewer) reviewers.add(record.reviewer);
      for (const event of withdrawalEvents(record))
        if (event.reviewer) reviewers.add(event.reviewer);
    }
  }
  return [...reviewers];
}

function revisionPreview(archive: unknown, id: string) {
  if (
    !object(archive) ||
    archive.schema !== "pymtheg.architecture-bundle/v3" ||
    !object(archive.index) ||
    archive.index.id !== id ||
    !Array.isArray(archive.index.entities) ||
    !Array.isArray(archive.documents)
  )
    throw Error("Studio could not read the selected revision.");
  if (!archive.documents.length)
    throw Error(
      "This revision has no shared documents. Choose another revision.",
    );
  // A filtered export omits the checkpoint label and source.
  const revision = archive.revision;
  let label: string | undefined;
  if (revision !== undefined) {
    if (
      !object(revision) ||
      revision.id !== id ||
      typeof revision.label !== "string"
    )
      throw Error("Studio could not identify this checkpoint.");
    label = revision.label;
  }
  let plans = 0;
  for (const entity of archive.index.entities) {
    if (!object(entity)) throw Error("Studio could not read a design record.");
    if (entity.planning) plans++;
  }
  return {
    kind: "revision" as const,
    archive,
    filename: "architecture-" + id.slice(0, 8) + ".json",
    label,
    plans,
    lists: [
      { label: "Document paths", rows: documentPaths([archive]) },
      {
        label: "Reviewers",
        rows: reviewerNames(
          revision ? [archive.index, revision] : [archive.index],
        ),
      },
    ],
  };
}

// Keep the exact response for download. A later save must not change what
// the user reviewed. Inspect only the inventory, never parse stored runs.
function historyPreview(archive: unknown) {
  if (
    !object(archive) ||
    archive.schema !== "pymtheg.architecture-history/v4" ||
    !Array.isArray(archive.revisions) ||
    !Array.isArray(archive.snapshots) ||
    !object(archive.design) ||
    !Array.isArray(archive.design.changes) ||
    !Array.isArray(archive.design.planVersions) ||
    !Array.isArray(archive.design.codeLinks)
  )
    throw Error("Studio could not read the history inventory.");

  let runs = 0;
  if (archive.verification !== undefined) {
    const { verification } = archive;
    if (!object(verification) || !Array.isArray(verification.runs))
      throw Error("Studio could not read the saved runs.");
    runs = verification.runs.length;
  }
  const authors = new Set<string>();
  const actors = new Set<string>();
  const machines = new Set<string>();
  for (const change of archive.design.changes) {
    if (
      !object(change) ||
      !object(change.origin) ||
      typeof change.origin.author !== "string" ||
      typeof change.origin.actor !== "string" ||
      typeof change.origin.machine !== "string"
    )
      throw Error("Studio could not read the change history.");
    authors.add(change.origin.author);
    actors.add(change.origin.actor);
    machines.add(change.origin.machine);
  }

  return {
    archive,
    kind: "history" as const,
    filename: "pymtheg-architecture-history.json",
    revisions: archive.revisions.length,
    versions: archive.design.planVersions.length,
    links: archive.design.codeLinks.length,
    runs,
    lists: [
      { label: "Document paths", rows: documentPaths(archive.snapshots) },
      { label: "Authors", rows: [...authors] },
      { label: "Reviewers", rows: reviewerNames(archive.revisions) },
      { label: "Actor IDs", rows: [...actors] },
      { label: "Machine IDs", rows: [...machines] },
    ],
  };
}

export function ArchitectureExportDialog({
  initialRevision,
  close,
}: {
  initialRevision: string | undefined;
  close: () => void;
}) {
  const [revision, setRevision] = useState(initialRevision);
  const [attempt, setAttempt] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] =
    useState<ReturnType<typeof historyPreview | typeof revisionPreview>>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    title.current?.focus();
    const controller = new AbortController();
    const { signal } = controller;
    const path = revision
      ? "architecture/export?revision=" + encodeURIComponent(revision)
      : "architecture/history";
    void api(path, undefined, signal)
      .then((archive) => {
        if (!signal.aborted)
          setData(
            revision
              ? revisionPreview(archive, revision)
              : historyPreview(archive),
          );
      })
      .catch((e: unknown) => {
        if (!signal.aborted)
          setError(e instanceof Error ? e.message : String(e));
      });
    return () => controller.abort();
  }, [revision, attempt]);

  function download() {
    if (!data) return;
    try {
      downloadJson(data.archive, data.filename);
      dialog.current?.close();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <dialog
      ref={dialog}
      className="modal history-export"
      aria-labelledby="history-export-title"
      onClose={close}
    >
      <h2 id="history-export-title" ref={title} tabIndex={-1}>
        {revision ? "Review revision export" : "Review history export"}
      </h2>
      {!data && !error && (
        <p role="status">
          {revision
            ? "Preparing documents and records…"
            : "Preparing revisions, records and saved runs…"}
        </p>
      )}
      {data?.kind === "revision" && (
        <>
          <p>
            This file contains the shared documents and {data.plans} planning
            {data.plans === 1 ? " record" : " records"} from one revision
            {data.label && (
              <>
                {" "}
                <strong>“{data.label}”</strong>
              </>
            )}
            .
          </p>
          <p>
            Earlier revisions, plan versions, code links and saved runs are left
            out. Recipients may need the full history to compare reviewed links
            or check older evidence.
          </p>
          <p>
            Review document text, names and paths before sharing. Private
            sources are excluded.
          </p>
        </>
      )}
      {data?.kind === "history" && (
        <>
          <p>
            This archive includes earlier document text and revision labels.
            Review names and identifiers before sharing. Documents from private
            sources are excluded.
          </p>
          <ul>
            <li>Named revisions: {data.revisions}</li>
            <li>Plan versions: {data.versions}</li>
            <li>Code links (including removed): {data.links}</li>
            <li>Verification runs: {data.runs}</li>
            <li>Recovery draft: {data.archive.draft ? "included" : "none"}</li>
          </ul>
          {data.links > 0 && (
            <p>Code links can contain source text and earlier file paths.</p>
          )}
          {data.runs > 0 && (
            <p>
              Saved runs can contain source text, findings and trace values.
            </p>
          )}
        </>
      )}
      {data?.lists.map(({ label, rows }) =>
        rows.length ? (
          <details key={label}>
            <summary>
              {label} ({rows.length})
            </summary>
            <AnalysisList label={label} rows={rows}>
              {(value) => (
                <p key={value}>
                  <code>{value || "(empty)"}</code>
                </p>
              )}
            </AnalysisList>
          </details>
        ) : null,
      )}
      {error && <p role="alert">{error}</p>}
      <div className="modal-actions">
        <button
          className="button secondary"
          onClick={() => dialog.current?.close()}
        >
          Cancel
        </button>
        {error && !data && (
          <button
            className="button secondary"
            onClick={() => {
              setError("");
              setAttempt((n) => n + 1);
            }}
          >
            Retry preview
          </button>
        )}
        {revision && (
          <button
            className="button secondary"
            onClick={() => {
              setData(undefined);
              setError("");
              setRevision(undefined);
            }}
          >
            Review full history
          </button>
        )}
        <button className="button primary" disabled={!data} onClick={download}>
          {revision ? "Download revision" : "Download history"}
        </button>
      </div>
    </dialog>
  );
}
