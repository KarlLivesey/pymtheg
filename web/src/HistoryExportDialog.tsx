// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from "react";
import { withdrawalEvents } from "../../src/architecture/acknowledgements";
import { revisionSchema } from "../../src/architecture/schema";
import { api } from "./api";
import { AnalysisList } from "./AnalysisList";
import { downloadJson, object } from "./app-helpers";

// Keep the exact response for download. A later save must not change what
// the user reviewed. Inspect only the inventory, never parse stored runs.
function preview(archive: unknown) {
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
  const paths = new Set<string>();
  for (const snapshot of archive.snapshots) {
    if (!object(snapshot) || !Array.isArray(snapshot.documents))
      throw Error("Studio could not read the document list.");
    for (const doc of snapshot.documents) {
      if (!object(doc) || typeof doc.path !== "string")
        throw Error("Studio could not read a document path.");
      paths.add(doc.path);
    }
  }
  const reviewers = new Set<string>();
  for (const revision of archive.revisions) {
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
    revisions: archive.revisions.length,
    versions: archive.design.planVersions.length,
    links: archive.design.codeLinks.length,
    runs,
    lists: [
      { label: "Document paths", rows: [...paths] },
      { label: "Authors", rows: [...authors] },
      { label: "Reviewers", rows: [...reviewers] },
      { label: "Actor IDs", rows: [...actors] },
      { label: "Machine IDs", rows: [...machines] },
    ],
  };
}

export function HistoryExportDialog({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<ReturnType<typeof preview>>();
  const [error, setError] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
    const controller = new AbortController();
    const { signal } = controller;
    void api("architecture/history", undefined, signal)
      .then((archive) => {
        if (!signal.aborted) setData(preview(archive));
      })
      .catch((e: unknown) => {
        if (!signal.aborted)
          setError(e instanceof Error ? e.message : String(e));
      });
    return () => controller.abort();
  }, []);

  function download() {
    if (!data) return;
    try {
      downloadJson(data.archive, "pymtheg-architecture-history.json");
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
      <h2 id="history-export-title">Review history export</h2>
      {!data && !error && (
        <p role="status">Preparing revisions, records and saved runs…</p>
      )}
      {data && (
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
          {data.lists.map(({ label, rows }) =>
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
        </>
      )}
      {error && <p role="alert">{error} Close and try exporting again.</p>}
      <div className="modal-actions">
        <button
          className="button secondary"
          onClick={() => dialog.current?.close()}
        >
          Cancel
        </button>
        <button className="button primary" disabled={!data} onClick={download}>
          Download history
        </button>
      </div>
    </dialog>
  );
}
