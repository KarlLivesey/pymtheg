// SPDX-License-Identifier: MIT
import type { Likely } from "./search/RecordField";
import type { OpenCode } from "./CodeLinkActions";
import { useEffect, type ComponentProps, type ReactNode } from "react";
import {
  type ArchitectureEntity,
  type ArchitectureIndex,
  type PlanItem,
} from "../../src/architecture/schema";
import { OpenDocument } from "./documents/OpenDocument";
import type { Titles } from "./documents/useDocumentTitles";
import { DesignRecord } from "./plan/DesignRecord";
import { Inspector } from "./plan/Inspector";
import { lookupEntity } from "./useEntityLookup";
import { useShownState } from "./ArchitectureViewBrowser";
import {
  object,
  type Detail,
  type OpenedDocument,
  type PlanTarget,
} from "./ArchitectureViewData";

/**
 * The selected design record with its contract, connections and possible
 * impact, or the selected document.
 */
export function ArchitectureViewDetail({
  rowStatus,
  drifted,
  onReturnToDesign,
  index,
  view,
  detail,
  openedDocument,
  gone,
  reading,
  documentQuery,
  titles,
  byId,
  namesDue,
  need,
  impactCount,
  setImpactCount,
  inspect,
  openDocument,
  onOpenSource,
  onOpenCode,
  planningChanges,
  planBlocked,
  isSaving,
  offers,
  revisions,
  past,
  began,
  onAnswer,
  kept,
  editWaits,
  startPlanning,
  onPropose,
  editDocument,
  onRecordRemoved,
  isYours,
  you,
  said,
  onSay,
}: {
  rowStatus: string | undefined;
  /** Its code and the plan have come apart. */
  drifted: boolean;
  onReturnToDesign: (() => void) | undefined;
  index: ArchitectureIndex;
  view: string;
  detail: Detail | null;
  openedDocument: OpenedDocument | null;
  /** Said in the place of a document that is no longer there. */
  gone: ReactNode;
  /** It is being read again, or another in its place. */
  reading: boolean;
  documentQuery: string;
  titles: Titles | null;
  byId: Map<string, ArchitectureEntity>;
  /** Records whose names are still being read. */
  namesDue: ReadonlySet<string>;
  /** Looks up the records the detail names. */
  need: (ids: Iterable<string | undefined>) => void;
  impactCount: number;
  setImpactCount: React.Dispatch<React.SetStateAction<number>>;
  inspect: (id: string) => Promise<void>;
  openDocument: (path: string, fragment?: string) => Promise<void>;
  onOpenCode: OpenCode;
  onOpenSource: ((file: string) => void) | undefined;
  /** Counts planning store changes, so linked code is read again. */
  planningChanges: number;
  /** Whether another edit or draft recovery prevents planning. */
  planBlocked: boolean;
  /** No form is opened until that is answered. */
  isSaving: boolean;
  /** Owners and groups there are. */
  offers: { owners: string[]; groups: string[]; parents: Likely };
  revisions: ComponentProps<typeof Inspector>["revisions"];
  /** An earlier version of the plan is open. */
  past: boolean;
  began: ComponentProps<typeof Inspector>["began"];
  onAnswer: ComponentProps<typeof Inspector>["onAnswer"];
  /** What was written on the open document and is not saved. */
  kept: ReactNode;
  /** Why no document can be edited now. */
  editWaits: string | undefined;
  /** A planning record was deleted (in a new revision). */
  onRecordRemoved: (id: string) => void;
  isYours: ComponentProps<typeof Inspector>["isYours"];
  you: ComponentProps<typeof Inspector>["you"];
  said: ComponentProps<typeof Inspector>["said"];
  onSay: () => void;
  /** Begins a decision that changes this record. */
  onPropose: (entity: ArchitectureEntity) => void;
  startPlanning: (
    initial: PlanItem | undefined,
    target: PlanTarget | undefined,
    /** What it was read from, where that is not the revision shown. */
    revision?: string,
  ) => void;
  editDocument: (path: string, text: string, isNew: boolean) => void;
}) {
  const state = useShownState(
    past ? index.id : "",
    detail?.entity.id,
    planningChanges,
  );
  useEffect(() => {
    if (!detail) return;
    const parent = object(detail.data) ? detail.data.parent : undefined;
    need([
      ...detail.edges.map((e) => e.to),
      ...detail.parts,
      ...detail.incoming.slice(0, impactCount).map((link) => link.from),
      ...(typeof parent === "string" ? [parent] : []),
      ...(["direct", "transitive", "planning"] as const).flatMap((kind) =>
        detail.impact[kind].slice(0, impactCount),
      ),
    ]);
  }, [detail, impactCount, need]);
  if (view === "records" && !detail && !openedDocument) return null;
  // The editor uses the overview as its base. Never give it content
  // from the previous revision, even if the refresh failed or was cancelled.
  const readAt = detail?.revision ?? openedDocument?.revision;
  const stale = readAt !== undefined && readAt !== index.id;
  const displayStatus = detail
    ? (rowStatus ?? state?.state ?? detail.entity.status)
    : "";
  const openCopy = (id: string) =>
    void lookupEntity(index.id, id).then(
      (copy) => copy && openDocument(copy.document),
    );
  return (
    <div
      className="architecture-detail"
      key={detail?.entity.id ?? openedDocument?.path}
    >
      {onReturnToDesign && (detail || openedDocument) && (
        <button className="text-link return-to-map" onClick={onReturnToDesign}>
          ← Back to the map
        </button>
      )}
      {stale && !reading && (
        <p className="muted" role="status">
          The plan has changed since this was read, so it cannot be written in.{" "}
          <button
            type="button"
            className="text-link"
            onClick={(event) => {
              // It goes with the sentence.
              event.currentTarget
                .closest("main")
                ?.focus({ preventScroll: true });
              void (detail
                ? inspect(detail.entity.id)
                : openDocument(openedDocument!.path));
            }}
          >
            Read it again
          </button>
        </p>
      )}
      {detail?.entity.id.startsWith("plan:") ? (
        <Inspector
          detail={detail}
          status={displayStatus}
          drift={drifted}
          revision={index.id}
          byId={byId}
          namesDue={namesDue}
          impactCount={impactCount}
          setImpactCount={setImpactCount}
          inspect={inspect}
          openDocument={openDocument}
          onOpenCode={onOpenCode}
          onOpenDesign={onOpenSource}
          onOpenCopy={openCopy}
          changes={planningChanges}
          blocked={planBlocked || isSaving || stale}
          // What is written in its place is checked against what stood there,
          // so it need not wait while the record is read again.
          fieldsBlocked={planBlocked || (stale && !reading)}
          past={past}
          began={began}
          onAnswer={onAnswer}
          offers={offers}
          revisions={revisions}
          onEdit={({ item, target, revision }) =>
            startPlanning(item, target, revision)
          }
          onRemoved={onRecordRemoved}
          isYours={isYours}
          you={you}
          said={said}
          onSay={onSay}
        />
      ) : detail ? (
        <DesignRecord
          detail={detail}
          status={displayStatus}
          revision={index.id}
          changes={planningChanges}
          byId={byId}
          impactCount={impactCount}
          setImpactCount={setImpactCount}
          blocked={planBlocked || isSaving || stale}
          inspect={inspect}
          openDocument={openDocument}
          onOpenCopy={openCopy}
          onOpenSource={onOpenSource}
          onPropose={onPropose}
        />
      ) : openedDocument ? (
        <OpenDocument
          key={openedDocument.path}
          document={openedDocument}
          query={documentQuery}
          titles={titles}
          paths={new Set(index.documents.map((d) => d.path))}
          newest={index.id}
          kept={kept}
          editWaits={
            editWaits ?? (stale ? "Wait until it is read again." : undefined)
          }
          past={past}
          changes={planningChanges}
          onEdit={() =>
            editDocument(openedDocument.path, openedDocument.text, false)
          }
          onOpen={(path, fragment) => void openDocument(path, fragment)}
        />
      ) : (
        gone
      )}
    </div>
  );
}
