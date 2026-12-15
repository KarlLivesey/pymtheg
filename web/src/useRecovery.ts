// SPDX-License-Identifier: MIT
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { apiJson } from "./api";
import type { ProjectView } from "../../src/studio/protocol";
import type { SavedWorkspace } from "../../src/studio/recovery";

type Drafts = SavedWorkspace["drafts"];
type Snapshot = { drafts: Drafts; draftsJson: string; context: string };

// Draft records are rebuilt each render. A save can advance the base hash
// without changing the text, so compare all three fields in order.
function sameDrafts(a: Drafts, b: Drafts) {
  return (
    a.length === b.length &&
    a.every(({ path, text, baseHash }, i) => {
      const other = b[i];
      return (
        other?.path === path &&
        other.text === text &&
        other.baseHash === baseHash
      );
    })
  );
}

export function useRecovery(
  project: ProjectView | null,
  workspace: SavedWorkspace,
) {
  const owner = useRef(crypto.randomUUID());
  const [status, setStatus] = useState<
    "loading" | "saving" | "saved" | "error"
  >("loading");
  const [error, setError] = useState("");
  const [acknowledged, setAcknowledged] = useState<{
    snapshot: Snapshot;
    revision: number;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const revision = useRef<number | null>(null),
    latest = useRef<Snapshot | null>(null),
    pending = useRef<Snapshot | null>(null),
    busy = useRef(false),
    stopped = useRef(false);
  const { drafts } = workspace;
  const context = JSON.stringify(workspace.context);
  const recoveryEnabled = project?.recovery.enabled;
  const unavailable =
    project && !project.recovery.enabled
      ? (project.recovery.error ??
        "Local recovery is unavailable. Save your source before closing.")
      : null;
  // The first save continues from the revision the project reported.
  const projectRevision = useEffectEvent(
    () => project?.recovery.revision ?? null,
  );
  useEffect(() => {
    if (!recoveryEnabled) {
      latest.current = null;
      return;
    }
    if (revision.current === null) revision.current = projectRevision();
    if (stopped.current) return;
    const prior = latest.current;
    const unchanged = prior && sameDrafts(prior.drafts, drafts);
    if (unchanged && prior.context === context) return;
    const snapshot = {
      drafts,
      draftsJson: unchanged ? prior.draftsJson : JSON.stringify(drafts),
      context,
    };
    latest.current = snapshot;
    pending.current = snapshot;
    async function save() {
      if (busy.current) return;
      busy.current = true;
      try {
        while (pending.current !== null && !stopped.current) {
          const next = pending.current;
          pending.current = null;
          // Only the revision is determined at send time. The queued JSON
          // already captures the draft and editor state for this write.
          const result = await apiJson("recovery", {
            body: `{"expectedRevision":${JSON.stringify(revision.current)},"owner":${JSON.stringify(owner.current)},"workspace":{"drafts":${next.draftsJson},"context":${next.context}}}`,
          });
          if (
            !result ||
            typeof result !== "object" ||
            !("revision" in result) ||
            typeof result.revision !== "number"
          )
            throw Error("Invalid recovery acknowledgement");
          revision.current = result.revision;
          setAcknowledged({ snapshot: next, revision: result.revision });
        }
        if (!stopped.current) setStatus("saved");
      } catch (e) {
        stopped.current = true;
        setStatus("error");
        setError(
          `Local recovery was not saved. ${String(e)} Keep this window open or save your source files.`,
        );
      } finally {
        busy.current = false;
      }
    }
    void save();
  }, [recoveryEnabled, drafts, context, retry]);
  const currentAcknowledged =
    acknowledged?.snapshot.context === context &&
    sameDrafts(acknowledged.snapshot.drafts, drafts);
  // Saving starts whenever recovery is enabled and the workspace differs from
  // the last acknowledged copy.
  const effectiveStatus =
    unavailable !== null
      ? "error"
      : (status === "loading" && recoveryEnabled) ||
          (status === "saved" && !currentAcknowledged)
        ? "saving"
        : status;
  const hasDraft =
    workspace.drafts.length > 0 ||
    !!workspace.context?.typeDraft ||
    !!workspace.context?.declarationDraft ||
    !!workspace.context?.operationDraft ||
    !!workspace.context?.rangeDrafts?.length ||
    !!workspace.context?.interfaceDraft ||
    !!workspace.context?.newDesign;
  useEffect(() => {
    if (
      effectiveStatus !== "saving" &&
      !(effectiveStatus === "error" && hasDraft)
    )
      return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [effectiveStatus, hasDraft]);
  return {
    observeExternal: (event: { revision: number; owner?: string | null }) => {
      if (
        event.owner === owner.current ||
        // A reconnect snapshot has no owner. The next revision may be
        // our own pending write. Its acknowledgement settles ownership
        // (a competing write gives a conflict).
        (event.owner === undefined &&
          busy.current &&
          event.revision === (revision.current ?? 0) + 1) ||
        event.revision <= (revision.current ?? -1)
      )
        return;
      stopped.current = true;
      setStatus("error");
      setError(
        "Another Studio window now owns recovery. This window’s source and forms are kept here, but its recovery is paused. Review recovery before taking ownership back.",
      );
    },
    status: effectiveStatus,
    acknowledgedRevision: acknowledged?.revision ?? null,
    currentAcknowledged,
    error: unavailable ?? error,
    resume: (reviewedRevision: number) => {
      revision.current = reviewedRevision;
      latest.current = null;
      stopped.current = false;
      setStatus("saving");
      setError("");
      setRetry((n) => n + 1);
    },
  };
}
