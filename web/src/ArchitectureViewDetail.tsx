// SPDX-License-Identifier: MIT
import { useEffect } from "react";
import { proposeContractChange } from "../../src/architecture/planning";
import {
  planItemSchema,
  type ArchitectureEntity,
  type ArchitectureIndex,
  type PlanItem,
} from "../../src/architecture/schema";
import { CatalogueCompare } from "./CatalogueCompare";
import { DocumentReader } from "./DocumentReader";
import { PlanFromDocument } from "./PlanFromDocument";
import { RecordCodeLinks } from "./RecordCodeLinks";
import { RecordQuickEdit } from "./RecordQuickEdit";
import { RemovePlanRecord } from "./RemovePlanRecord";
import { proseSummary, TextBody } from "./TextGist";
import { useCodeStatus } from "./ArchitectureViewBrowser";
import { PlanStructureSummary } from "./PlanStructureFields";
import {
  object,
  status,
  type Detail,
  type OpenedDocument,
  type PlanTarget,
  recordIdentity,
} from "./ArchitectureViewData";

/**
 * The selected design record with its contract, connections and possible
 * impact, or the selected document.
 */
export function ArchitectureViewDetail({
  index,
  view,
  detail,
  openedDocument,
  byId,
  need,
  impactCount,
  setImpactCount,
  inspect,
  openDocument,
  onOpenSource,
  planningChanges,
  planBlocked,
  editBlocked,
  startPlanning,
  editDocument,
  current,
  inlineBlocked,
  onInlineDirty,
  beginInlineSave,
  onRecordRemoved,
}: {
  index: ArchitectureIndex;
  view: string;
  detail: Detail | null;
  openedDocument: OpenedDocument | null;
  byId: Map<string, ArchitectureEntity>;
  /** Looks up the records the detail names. */
  need: (ids: Iterable<string | undefined>) => void;
  impactCount: number;
  setImpactCount: React.Dispatch<React.SetStateAction<number>>;
  inspect: (id: string) => Promise<void>;
  openDocument: (path: string, fragment?: string) => Promise<void>;
  onOpenSource: ((file: string) => void) | undefined;
  /** Counts planning store changes, so linked code is read again. */
  planningChanges: number;
  /** Whether another edit or draft recovery prevents planning. */
  planBlocked: boolean;
  /** Whether another edit or draft recovery prevents document editing. */
  editBlocked: boolean;
  /** Whether the shown record was read at the current revision: only then
   * is it edited in place. */
  current: boolean;
  /** Whether a form or draft recovery prevents editing in place. */
  inlineBlocked: boolean;
  /** Whether the record has unsaved changes made in place. */
  onInlineDirty: (dirty: boolean) => void;
  /** An in-place save of the record shown as `identity` (`recordIdentity`,
   * entity ID `entity`) begins: its completion is returned. */
  beginInlineSave: (identity: string, entity: string) => () => void;
  /** A planning record was deleted (in a new revision). */
  onRecordRemoved: (id: string) => void;
  startPlanning: (
    initial: PlanItem | undefined,
    target: PlanTarget | undefined,
    base?: string,
  ) => void;
  editDocument: (
    path: string,
    text: string,
    label: string,
    createOnly: boolean,
  ) => void;
}) {
  const shown = useCodeStatus(index.id);
  const data = detail && object(detail.data) ? detail.data : {};
  const calls = detail?.edges ?? [];
  // A planning record, edited in place (`RecordQuickEdit`).
  const parsed = detail?.entity.id.startsWith("plan:")
    ? planItemSchema.safeParse(detail.data)
    : undefined;
  const planned = parsed?.success ? parsed.data : undefined;
  const planTarget: PlanTarget | undefined =
    detail && planned
      ? {
          document: detail.entity.document,
          originalId: planned.id,
          itemIndex:
            typeof detail.entity.pointer[1] === "number"
              ? detail.entity.pointer[1]
              : undefined,
        }
      : undefined;
  useEffect(() => {
    if (!detail) return;
    const parent = object(detail.data) ? detail.data.parent : undefined;
    need([
      ...detail.edges.map((e) => e.to),
      ...detail.parts,
      ...(typeof parent === "string" ? [parent] : []),
      ...(["direct", "transitive", "planning"] as const).flatMap((kind) =>
        detail.impact[kind].slice(0, impactCount),
      ),
    ]);
  }, [detail, impactCount, need]);
  return (
    <div className="architecture-detail">
      {detail ? (
        <>
          <span className="eyebrow">
            {shown(detail.entity) === detail.entity.status
              ? "STORED DESIGN · STATUS IS A RECORDED CLAIM"
              : detail.entity.kind === "question"
                ? "STORED DESIGN · STATUS FROM ITS ANSWER"
                : "STORED DESIGN · STATUS FROM LINKED CODE"}
          </span>
          <h2>{detail.entity.key}</h2>
          {detail.entity.conflictOf && (
            <p role="alert" className="message error-message">
              Conflicting identity: {detail.entity.conflictOf}. This definition
              comes from {detail.entity.document}; other definitions remain
              separately visible.
            </p>
          )}
          {planned && planTarget && current ? (
            // Edited where it is shown; the record's main action is here.
            <RecordQuickEdit
              key={recordIdentity(detail)}
              record={planned}
              target={planTarget}
              revision={detail.revision}
              blocked={inlineBlocked}
              onDirty={onInlineDirty}
              openForm={(base, item) => startPlanning(item, planTarget, base)}
              beginSave={() =>
                beginInlineSave(recordIdentity(detail), detail.entity.id)
              }
            />
          ) : proseSummary(detail.entity) ? (
            <TextBody text={detail.entity.summary} />
          ) : (
            <p className="record-summary">{detail.entity.summary}</p>
          )}
          <p className="badge pending">{status(shown(detail.entity))}</p>
          {!detail.entity.id.startsWith("plan:") && (
            <>
              <button
                className="button primary"
                disabled={planBlocked}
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
              <p>
                <strong>Owner:</strong> {detail.entity.owner}
              </p>
              {typeof data.originRevision === "string" && (
                <p>
                  Based on stored revision{" "}
                  <code>{data.originRevision.slice(0, 12)}</code>. This is a
                  proposal, not a rewritten imported contract.
                </p>
              )}
              <h3>Done when</h3>
              <p>
                {(typeof data.acceptance === "string" && data.acceptance) ||
                  "No acceptance criteria recorded yet."}
              </p>
              <h3>Evidence and review</h3>
              <p>
                {(typeof data.evidence === "string" && data.evidence) ||
                  "No supporting evidence recorded."}
              </p>
              {typeof data.evidenceRevision === "string" &&
                data.evidenceRevision && (
                  <p>
                    Concerns revision <code>{data.evidenceRevision}</code>
                  </p>
                )}
              {detail.entity.kind === "question" && (
                <QuestionAnswer
                  answers={detail.answeredBy ?? []}
                  byId={byId}
                  inspect={inspect}
                />
              )}
              <PlanStructureSummary
                item={data}
                parts={detail.parts}
                byId={byId}
                inspect={inspect}
              />
              <RecordCodeLinks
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
                  disabled={planBlocked}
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
              {" "}
              <h3>Inputs</h3>
              <dl>
                {object(data.args) ? (
                  Object.entries(data.args).map(([name, type]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>
                        {typeof type === "string" ? type : JSON.stringify(type)}
                      </dd>
                    </div>
                  ))
                ) : (
                  <p>No structured inputs were recorded.</p>
                )}
              </dl>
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
                <button onClick={() => setImpactCount((n) => n + 100)}>
                  Show more {kind} records
                </button>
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
                disabled={editBlocked}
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
            key={"compare" + index.id + openedDocument.path}
            revision={index.id}
            path={openedDocument.path}
          />
          <DocumentReader
            key={index.id + openedDocument.path}
            path={openedDocument.path}
            text={openedDocument.text}
            fragment={openedDocument.fragment ?? ""}
            paths={new Set(index.documents.map((d) => d.path))}
            onOpen={(path, fragment) => void openDocument(path, fragment)}
          />
        </>
      ) : (
        <p className="empty-state">
          {view === "records"
            ? "Select a record to see it here."
            : "Select a document to see it here."}
        </p>
      )}
    </div>
  );
}

/** A question's answer as the record read gives it (the satisfiers that
 * make it answered, by the rule its status reads); open until there is one. */
function QuestionAnswer({
  answers,
  byId,
  inspect,
}: {
  answers: string[];
  byId: Map<string, ArchitectureIndex["entities"][number]>;
  inspect: (id: string) => void | Promise<void>;
}) {
  if (!answers.length)
    return <p>Open: nothing that satisfies this question is settled yet.</p>;
  return (
    <p>
      Answered by:{" "}
      {answers.map((id, i) => (
        <span key={id}>
          {i > 0 && ", "}
          <button className="text-link" onClick={() => void inspect(id)}>
            {byId.get(id)?.name ?? id}
          </button>
        </span>
      ))}
    </p>
  );
}
