// SPDX-License-Identifier: MIT
import type { OpenCode } from "./CodeLinkActions";
import { useEffect } from "react";
import { proposeContractChange } from "../../src/architecture/planning";
import {
  planItemSchema,
  type ArchitectureEntity,
  type ArchitectureIndex,
  type PlanItem,
} from "../../src/architecture/schema";
import { CatalogueCompare } from "./CatalogueCompare";
import { CopyId } from "./CopyId";
import { DocumentReader } from "./DocumentReader";
import { PlanFromDocument } from "./PlanFromDocument";
import { PlanningEvidence } from "./PlanningEvidence";
import { RecordCodeLinks } from "./RecordCodeLinks";
import { RecordIssues } from "./plan/RecordIssues";
import { lookupEntity } from "./useEntityLookup";
import { RemovePlanRecord } from "./RemovePlanRecord";
import { RecordTitle } from "./RecordTitle";
import { proseSummary, TextBody } from "./TextGist";
import { statusFromCode } from "../../src/architecture/plan-status";
import { useShownState } from "./ArchitectureViewBrowser";
import { PlanStructureSummary } from "./PlanStructureFields";
import { FunctionDesignSummary } from "./FunctionDesign";
import { functionDesignOf } from "../../src/architecture/function-design";
import {
  object,
  planEdit,
  type Detail,
  type OpenedDocument,
  type PlanTarget,
} from "./ArchitectureViewData";
import { Button } from "./ui/Button";
import { StateMark } from "./ui/StateMark";
import { shownItemState, shownState } from "./ui/state";
import { SaveButton } from "./SaveButton";

/**
 * The selected design record with its contract, connections and possible
 * impact, or the selected document.
 */
/** Why a record shows another state than the status it has. */
function whyShown(kind: string, state: string, endedIn: string | undefined) {
  if (endedIn)
    return `as ${endedIn} finished it. To work on it again, plan it in a new version.`;
  if (kind === "question")
    return state === "answered"
      ? "as something accepted or built answers it."
      : "until something accepted or built answers it.";
  return statusFromCode(kind)
    ? "from its linked code."
    : "as the open version has it.";
}

export function ArchitectureViewDetail({
  rowStatus,
  onReturnToDesign,
  index,
  view,
  detail,
  openedDocument,
  documentQuery,
  byId,
  need,
  impactCount,
  setImpactCount,
  inspect,
  openDocument,
  onOpenSource,
  onOpenCode,
  planningChanges,
  planBlocked,
  editBlocked,
  startPlanning,
  editDocument,
  onRecordRemoved,
}: {
  rowStatus: string | undefined;
  onReturnToDesign: (() => void) | undefined;
  index: ArchitectureIndex;
  view: string;
  detail: Detail | null;
  openedDocument: OpenedDocument | null;
  documentQuery: string;
  byId: Map<string, ArchitectureEntity>;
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
  /** Whether another edit or draft recovery prevents document editing. */
  editBlocked: boolean;
  /** A planning record was deleted (in a new revision). */
  onRecordRemoved: (id: string) => void;
  startPlanning: (
    initial: PlanItem | undefined,
    target: PlanTarget | undefined,
  ) => void;
  editDocument: (
    path: string,
    text: string,
    label: string,
    createOnly: boolean,
  ) => void;
}) {
  const state = useShownState(index.id, detail?.entity.id, planningChanges);
  const data = detail && object(detail.data) ? detail.data : {};
  const calls = detail?.edges ?? [];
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
  return (
    <div
      className="architecture-detail"
      key={detail?.entity.id ?? openedDocument?.path}
    >
      {onReturnToDesign && (detail || openedDocument) && (
        <button className="text-link" onClick={onReturnToDesign}>
          ← Back to the map
        </button>
      )}
      {stale && (
        <p className="muted" role="status">
          Showing an earlier revision. Reopen this{" "}
          {detail ? "record" : "document"} to edit the current copy.
        </p>
      )}
      {detail ? (
        <>
          <span className="eyebrow">
            {displayStatus === detail.entity.status
              ? "Status as it was recorded"
              : detail.entity.kind === "question"
                ? "Status from its answer"
                : statusFromCode(detail.entity.kind)
                  ? "Status from its linked code"
                  : "Status from the plan’s versions"}
          </span>
          <h2>
            <RecordTitle record={detail.entity} />
          </h2>
          {detail.entity.conflictOf && (
            <p role="alert" className="message error-message">
              Conflicting identity: {detail.entity.conflictOf}. This definition
              comes from {detail.entity.document}; other definitions remain
              separately visible.
            </p>
          )}
          {proseSummary(detail.entity) ? (
            <TextBody text={detail.entity.summary} />
          ) : (
            <p className="record-summary">{detail.entity.summary}</p>
          )}
          <p className="record-state">
            <StateMark state={shownState(displayStatus)} />
          </p>
          {displayStatus !== detail.entity.status &&
            detail.entity.id.startsWith("plan:") && (
              <p className="muted">
                Its own status, “{shownState(detail.entity.status).word}”, is
                saved. It shows “
                {shownItemState(displayStatus, detail.entity.kind).word}”{" "}
                {whyShown(detail.entity.kind, displayStatus, state?.endedIn)}
              </p>
            )}
          <RecordIssues
            id={detail.entity.id}
            revision={index.id}
            changes={planningChanges}
            onOpenCopy={(id) =>
              void lookupEntity(index.id, id).then(
                (copy) => copy && openDocument(copy.document),
              )
            }
          />
          {!detail.entity.id.startsWith("plan:") && (
            <>
              <button
                className="button primary"
                disabled={planBlocked || stale}
                onClick={() =>
                  startPlanning(
                    proposeContractChange(
                      crypto.randomUUID(),
                      detail.entity,
                      index.id,
                    ),
                    undefined,
                  )
                }
              >
                Propose a change
              </button>
              <p className="muted">
                Create a linked decision while keeping this original contract
                intact.
              </p>
            </>
          )}
          {detail.entity.id.startsWith("plan:") ? (
            <>
              <p className="plan-identity">
                {typeof data.id === "string" && (
                  <>
                    <code className="record-key" title={data.id}>
                      {data.id}
                    </code>
                    <CopyId
                      key={data.id}
                      id={data.id}
                      label="Copy record ID"
                      accessibleName={`Copy record ID ${data.id}`}
                    />
                  </>
                )}
                <span>
                  <strong>Owner:</strong> {detail.entity.owner}
                </span>
              </p>
              {detail.entity.kind === "decision" &&
                object(data.previousDecision) && (
                  <p className="message notice-message">
                    The decision wording changed. Choose Edit planning record to
                    compare it with the earlier wording and accept it again.
                  </p>
                )}
              {/* The record's main action, first; removal stays last. */}
              <SaveButton
                look="primary"
                disabled={planBlocked || stale}
                onClick={() => {
                  const { item, target } = planEdit(detail);
                  startPlanning(item, target);
                }}
              >
                Edit planning record
              </SaveButton>
              {typeof data.originRevision === "string" && (
                <p>
                  Based on stored revision{" "}
                  <code>{data.originRevision.slice(0, 12)}</code>. This is a
                  proposal, not a rewritten imported contract.
                </p>
              )}
              <FunctionDesignSummary design={functionDesignOf(data)} />
              <h3>Done when</h3>
              <p>
                {(typeof data.acceptance === "string" && data.acceptance) ||
                  "No acceptance criteria recorded yet."}
              </p>
              <PlanningEvidence
                detail={detail}
                byId={byId}
                inspect={inspect}
                limit={impactCount}
                showMore={() => setImpactCount((n) => n + 100)}
              />
              <PlanStructureSummary
                item={data}
                parts={detail.parts}
                byId={byId}
                inspect={inspect}
              />
              <RecordCodeLinks
                onOpenCode={onOpenCode}
                record={detail.entity.id}
                changes={planningChanges}
              />
              {detail.entity.document === "architecture/plan.json" &&
              detail.entity.conflictOf ? (
                // Delete works by ID, which names every duplicate definition.
                <p className="muted">
                  This ID has more than one definition. Edit one of them to a
                  new ID to resolve the duplicate; then either can be deleted.
                </p>
              ) : detail.entity.document === "architecture/plan.json" ? (
                <RemovePlanRecord
                  key={detail.entity.id}
                  id={planItemSchema.parse(detail.data).id}
                  contentHash={detail.entity.contentHash}
                  disabled={planBlocked || stale}
                  onRemoved={onRecordRemoved}
                />
              ) : null}
            </>
          ) : detail.entity.id.startsWith("source:") ? (
            <>
              <h3>Retained source component</h3>
              <p>
                This is the source snapshot saved with a plan, not a live
                verification result.
              </p>
              <pre>
                {typeof data.source === "string"
                  ? data.source
                  : "Source unavailable"}
              </pre>
              {typeof data.file === "string" && onOpenSource && (
                <button
                  className="button secondary"
                  onClick={() => onOpenSource(data.file as string)}
                >
                  Open {data.file} in source editor
                </button>
              )}
            </>
          ) : [
              "type",
              "document",
              "heading",
              "route",
              "command",
              "review",
              "profile",
              "release",
            ].includes(detail.entity.kind) ? (
            <>
              <h3>
                {detail.entity.kind === "type"
                  ? "Type definition"
                  : "Retained architecture record"}
              </h3>
              <pre>
                {typeof detail.data === "string"
                  ? detail.data
                  : JSON.stringify(detail.data, null, 2)}
              </pre>
            </>
          ) : (
            <>
              <h3>Inputs</h3>
              {object(data.args) ? (
                <dl>
                  {Object.entries(data.args).map(([name, type]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>
                        {typeof type === "string" ? type : JSON.stringify(type)}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p>No structured inputs were recorded.</p>
              )}
              <h3>Returns</h3>
              <p>
                {typeof data.returns === "string"
                  ? data.returns
                  : "See the source contract below."}
              </p>
            </>
          )}
          {detail.entity.kind === "function" &&
            !detail.entity.id.startsWith("plan:") && (
              <details>
                <summary>Failure, state and review contract</summary>
                <dl>
                  {[
                    ["errors", "Declared errors"],
                    ["allowedErrors", "Allowed errors"],
                    ["state", "State contract"],
                    ["mode", "Execution mode"],
                    ["scope", "Scope"],
                    ["profile", "Ownership, cancellation and retry profile"],
                    ["tests", "Recorded tests"],
                    ["suite", "Test suite"],
                    ["contractRevision", "Contract revision"],
                  ]
                    .filter(([key]) => data[key!] !== undefined)
                    .map(([key, title]) => (
                      <div key={key}>
                        <dt>{title}</dt>
                        <dd>
                          {typeof data[key!] === "string" ? (
                            String(data[key!])
                          ) : (
                            <pre>{JSON.stringify(data[key!], null, 2)}</pre>
                          )}
                        </dd>
                      </div>
                    ))}
                </dl>
              </details>
            )}
          <h3>
            {detail.entity.id.startsWith("plan:")
              ? "Linked design records"
              : "Connections from this record"}
          </h3>
          {calls.map((e, i) => (
            <button
              key={i}
              className="architecture-call"
              disabled={e.unresolved}
              onClick={() => void inspect(e.to)}
            >
              <strong>{byId.get(e.to)?.key ?? e.targetName}</strong>
              <span>
                {e.kind}
                {e.binding !== "not-applicable" && (
                  <> · argument bindings {e.binding}</>
                )}
                {e.unresolved ? " · target missing or ambiguous" : ""}
              </span>
            </button>
          ))}
          {Array.isArray(data.edges) && data.edges.length > 0 && (
            <details>
              <summary>
                Conditions, argument mappings and error handling for these calls
              </summary>
              {data.edges.map((edge, i) => (
                <div key={i}>
                  <h4>Call {i + 1}</h4>
                  <pre>{JSON.stringify(edge, null, 2)}</pre>
                </div>
              ))}
            </details>
          )}
          {!calls.length && <p>No outgoing relationships recorded.</p>}
          <h3>{detail.dependents.length} potentially affected records</h3>
          <p>
            Recorded dependencies only. Type mentions are conservative
            references; unsupported syntax and missing external contracts can
            leave gaps.
          </p>
          {(["direct", "transitive", "planning"] as const).map((kind) => (
            <section key={kind}>
              <h4>
                {kind === "direct"
                  ? "Direct consumers"
                  : kind === "transitive"
                    ? "Transitive consumers"
                    : "Planning records"}{" "}
                ({detail.impact[kind].length})
              </h4>
              {detail.impact[kind].slice(0, impactCount).map((id) => (
                <button
                  className="text-link"
                  key={id}
                  onClick={() => void inspect(id)}
                >
                  {byId.get(id)?.key ?? id} ↗
                </button>
              ))}
              {detail.impact[kind].length > impactCount && (
                <Button onClick={() => setImpactCount((n) => n + 100)}>
                  Show more {kind} records
                </Button>
              )}
            </section>
          ))}
          <details>
            <summary>Structured record and obligations</summary>
            <p>
              Exact numeric literals that cannot be represented by the runtime
              use a <code>$exactNumber</code> record. Open the original document
              for its unchanged text.
            </p>
            <pre>{JSON.stringify(detail.data, null, 2)}</pre>
          </details>
          <button
            className="text-link"
            onClick={() => void openDocument(detail.entity.document)}
          >
            Open original document ↗
          </button>
        </>
      ) : openedDocument ? (
        <>
          <h2>{openedDocument.path}</h2>
          {openedDocument.path.startsWith(".pymtheg") ? (
            <p>
              Managed by Pymtheg. Inspect or download this metadata; use
              planning and import controls to change the workspace.
            </p>
          ) : (
            <>
              <button
                className="button secondary"
                disabled={editBlocked || stale}
                onClick={() =>
                  editDocument(
                    openedDocument.path,
                    openedDocument.text,
                    "Update " + openedDocument.path,
                    false,
                  )
                }
              >
                Edit stored copy
              </button>
              <PlanFromDocument
                key={"plan" + openedDocument.path}
                path={openedDocument.path}
                revision={openedDocument.revision}
              />
            </>
          )}
          <CatalogueCompare
            key={"compare" + openedDocument.since + openedDocument.path}
            revision={index.id}
            path={openedDocument.path}
          />
          <DocumentReader
            key={openedDocument.since + openedDocument.path}
            path={openedDocument.path}
            text={openedDocument.text}
            query={documentQuery}
            fragment={openedDocument.fragment ?? ""}
            paths={new Set(index.documents.map((d) => d.path))}
            onOpen={(path, fragment) => void openDocument(path, fragment)}
          />
        </>
      ) : (
        <p className="empty-state">Select a document to see it here.</p>
      )}
    </div>
  );
}
