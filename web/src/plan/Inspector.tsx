// SPDX-License-Identifier: MIT
// The open record of the plan, beside the list: what it is and how it stands,
// when it is done, its code, why it is so, what it needs and what needs it.
// A part with nothing in it is offered in one line at the end, not shown.
import { Fragment, useEffect, useState, type ReactNode } from "react";
import {
  planItemSchema,
  type ArchitectureEntity,
} from "../../../src/architecture/schema";
import { statusSettled } from "../../../src/architecture/plan-progress";
import { functionDesignOf } from "../../../src/architecture/function-design";
import type { ShownState } from "../../../src/architecture/plan-shown-state";
import type { PlanItemDetail } from "../../../src/architecture/plan-item-reads";
import { object, planEdit, type Detail } from "../ArchitectureViewData";
import { api } from "../api";
import type { OpenCode } from "../CodeLinkActions";
import { CopyId } from "../CopyId";
import { shownRecordId } from "../display";
import { FunctionDesignSummary } from "../FunctionDesign";
import type { RecordInVersion } from "../../../src/shared/plan-list";
import { useRead } from "../home/useRead";
import { ago } from "../ago";
import { PlanningEvidence } from "../PlanningEvidence";
import { RecordCodeLinks } from "../RecordCodeLinks";
import { RecordTitle } from "../RecordTitle";
import { RemovePlanRecord } from "../RemovePlanRecord";
import { Button } from "../ui/Button";
import { drifted, shownItemState } from "../ui/state";
import { nextStep, setInVain, whyShown } from "./why-shown";
import { StateMark } from "../ui/StateMark";
import { besideLink, Connections } from "./Connections";
import { RecordIssues, useRecordIssues } from "./RecordIssues";
import "./inspector.css";

/** Links shown before one asks for all of them. */
const atFirst = 8;

export function Inspector({
  detail,
  status,
  drift,
  shown,
  revision,
  byId,
  impactCount,
  setImpactCount,
  inspect,
  openDocument,
  onOpenCode,
  onOpenCopy,
  changes,
  blocked,
  past,
  onEdit,
  onRemoved,
}: {
  detail: Detail;
  /** Its state as the list shows it. */
  status: string;
  drift: boolean;
  /** What its state comes from. */
  shown: ShownState | undefined;
  /** The revision shown; null when the record was read from another. */
  revision: string;
  byId: Map<string, ArchitectureEntity>;
  impactCount: number;
  setImpactCount: React.Dispatch<React.SetStateAction<number>>;
  inspect: (id: string) => Promise<void>;
  openDocument: (path: string) => Promise<void>;
  onOpenCode: OpenCode;
  onOpenCopy: (id: string) => void;
  changes: number;
  /** Another edit or a draft to recover comes first. */
  blocked: boolean;
  /** An earlier version of the plan is open. */
  past: boolean;
  onEdit: () => void;
  onRemoved: (id: string) => void;
}) {
  const { entity, edges, impact, parts, incoming } = detail;
  const data = object(detail.data) ? detail.data : {};
  const id = typeof data.id === "string" ? data.id : shownRecordId(entity.id);
  const acceptance = typeof data.acceptance === "string" && data.acceptance;
  const evidence = typeof data.evidence === "string" && data.evidence;
  const parent = typeof data.parent === "string" ? data.parent : "";
  /** Where its code will be, as the plan has it. */
  const lives = object(data.location)
    ? ["path", "symbol", "signature"]
        .flatMap(
          (part) => (data.location as Record<string, string>)[part] ?? [],
        )
        .join(" · ")
    : "";
  const owned = entity.owner && entity.owner !== "unassigned";
  const needs = edges.filter((edge) => edge.kind !== "part-of");
  // What names this record, and what only depends on it through others.
  const near = [...new Set([...impact.direct, ...impact.planning])];
  const far = impact.transitive.filter((other) => !near.includes(other));
  const question = entity.kind === "question";
  const state = shownItemState(status, entity.kind);
  const native = entity.document === "architecture/plan.json";
  // Of the plan as it is: a number would be of the one before for a moment
  // after each save.
  const waitsAsked =
    entity.id.startsWith("plan:") && !entity.conflictOf && !past
      ? "architecture/record-in-version?" +
        new URLSearchParams({ id: entity.id }).toString()
      : null;
  const inVersion = useRead<RecordInVersion>(
    waitsAsked,
    changes,
    waitsAsked && entity.id,
  ).value;
  // The plan as it is without a revision: right after a save that would be
  // an earlier one.
  const issuesRead = useRecordIssues(entity.id, past ? revision : "", changes);
  // Said beside what they are about, or offered at the end: not twice.
  const wrong = (issuesRead.issues ?? []).filter(
    (issue) =>
      issue.kind !== "linked-code" &&
      !["missing-criteria", "open-decision", "open-question"].includes(
        issue.kind,
      ) &&
      !besideLink(issue, needs),
  );
  const step =
    inVersion &&
    shown &&
    issuesRead.issues &&
    nextStep({
      kind: entity.kind,
      state: status,
      shown,
      inVersion,
      issues: issuesRead.issues,
      parts: parts.length > 0,
      reworded: object(data.previousDecision),
    });
  const code = (
    <RecordCodeLinks
      onOpenCode={onOpenCode}
      record={entity.id}
      changes={changes}
      loud={step?.about === "code"}
      never={question || statusSettled.has(entity.kind)}
    />
  );
  const missing: string[] = [
    ...(entity.summary ? [] : ["what it is"]),
    ...(acceptance ? [] : ["when it is done"]),
    ...(owned ? [] : ["an owner"]),
    ...(evidence || incoming.length || question ? [] : ["evidence"]),
    ...(needs.length ? [] : ["what it needs"]),
  ];
  const link = (target: string, note?: string) => (
    <button
      type="button"
      className="text-link"
      onClick={() => void inspect(target)}
    >
      <Named id={target} record={byId.get(target)} />
      {note && <small>{note}</small>}
    </button>
  );
  return (
    <>
      <p className="inspector-top">
        <code title={id}>{id}</code>
        <span>{entity.kind.replaceAll("-", " ")}</span>
        <CopyId
          key={id}
          id={id}
          label="Copy ID"
          accessibleName={`Copy record ID ${id}`}
        />
        <Button
          bar
          look="primary"
          aria-label="Edit planning record"
          disabled={blocked}
          onClick={onEdit}
        >
          Edit
        </Button>
      </p>
      <h2 tabIndex={-1}>
        <RecordTitle record={entity} />
      </h2>
      {step && (
        <p className="next-step" aria-label="What to do next">
          {step.text}
          {step.waits &&
            inVersion.waitsFor.map((other, i) => (
              <Fragment key={other.id}>
                {i > 0 ? ", " : " "}
                <button
                  type="button"
                  className="text-link"
                  onClick={() => void inspect(other.id)}
                >
                  <Named id={other.id} record={other} />
                </button>
              </Fragment>
            ))}
          {step.waits &&
            (inVersion.waits > inVersion.waitsFor.length
              ? ` and ${inVersion.waits - inVersion.waitsFor.length} more.`
              : ".")}
        </p>
      )}
      {entity.conflictOf && (
        <p role="alert" className="message error-message">
          Conflicting identity: {entity.conflictOf}. This definition comes from{" "}
          {entity.document}; other definitions remain separately visible.
        </p>
      )}
      {entity.summary && <p className="record-summary">{entity.summary}</p>}
      <dl className="inspector-facts">
        <dt>State</dt>
        <dd>
          <span className="record-state">
            <StateMark state={drift ? drifted(state) : state} />
          </span>
          <small className="eyebrow">
            {past ? "as recorded" : whyShown(status, entity.kind, shown)}
          </small>
        </dd>
        {parent && (
          <>
            <dt>Part of</dt>
            <dd>{link(parent)}</dd>
          </>
        )}
        {lives && (
          <>
            <dt>Place</dt>
            <dd>
              <code>{lives}</code>
            </dd>
          </>
        )}
        {owned && (
          <>
            <dt>Owner</dt>
            <dd>{entity.owner}</dd>
          </>
        )}
      </dl>
      {setInVain(entity.status, shown) && (
        <p className="muted">{setInVain(entity.status, shown)}</p>
      )}
      {acceptance && (
        <>
          <h3>Done when</h3>
          <p>{acceptance}</p>
        </>
      )}
      {code}
      {(wrong.length > 0 || issuesRead.error) && (
        <RecordIssues
          read={{ ...issuesRead, issues: wrong }}
          loud={step?.about === "issue"}
          onOpenCopy={onOpenCopy}
        />
      )}
      <Connections
        edges={needs}
        issues={issuesRead.issues ?? []}
        revision={revision}
        edit={planEdit(detail)}
        editable={!blocked && !past && !entity.conflictOf}
        link={link}
        few={(label, rows) => <Few label={label}>{rows}</Few>}
      />
      {parts.length > 0 && (
        <Few label="Parts">
          {parts.map((part) => (
            <li key={part}>{link(part)}</li>
          ))}
        </Few>
      )}
      {entity.kind === "decision" && object(data.previousDecision) && (
        <p className="message notice-message">
          The decision wording changed. Choose Edit to compare it with the
          earlier wording and accept it again.
        </p>
      )}
      <FunctionDesignSummary design={functionDesignOf(data)} />
      {(evidence || incoming.length > 0 || question) && (
        <PlanningEvidence
          detail={detail}
          byId={byId}
          inspect={inspect}
          limit={impactCount}
          showMore={() => setImpactCount((n) => n + 100)}
        />
      )}
      {near.length > 0 && (
        <Few label="Needed by">
          {near.map((other) => (
            <li key={other}>{link(other)}</li>
          ))}
        </Few>
      )}
      {far.length > 0 && (
        <Few label="Needed further on">
          {far.map((other) => (
            <li key={other}>{link(other)}</li>
          ))}
        </Few>
      )}
      {missing.length > 0 && (
        <p className="inspector-missing">
          Not said yet: {missing.join(", ")}.{" "}
          <button
            type="button"
            className="text-link"
            disabled={blocked}
            onClick={onEdit}
          >
            Add it
          </button>
        </p>
      )}
      <History key={`history ${entity.id}`} item={id} changes={changes} />
      <details>
        <summary>More about this record</summary>
        {typeof data.originRevision === "string" && (
          <p>
            Based on stored revision{" "}
            <code>{data.originRevision.slice(0, 12)}</code>. This is a proposal,
            not a rewritten imported contract.
          </p>
        )}
        <p>
          <button
            type="button"
            className="text-link"
            onClick={() => void openDocument(entity.document)}
          >
            Open original document ↗
          </button>
        </p>
        <pre>{JSON.stringify(detail.data, null, 2)}</pre>
      </details>
      {native && entity.conflictOf ? (
        // Delete works by ID, which names every duplicate definition.
        <p className="muted">
          This ID has more than one definition. Edit one of them to a new ID to
          resolve the duplicate; then either can be deleted.
        </p>
      ) : native ? (
        <RemovePlanRecord
          key={`remove ${entity.id}`}
          id={planItemSchema.parse(detail.data).id}
          contentHash={entity.contentHash}
          disabled={blocked}
          onRemoved={onRemoved}
        />
      ) : null}
    </>
  );
}

const Named = ({
  id,
  record,
}: {
  id: string;
  record:
    | { name?: string; key?: string; kind?: string; document?: string }
    | undefined;
}) => (
  <>
    {id.startsWith("plan:") && <code>{shownRecordId(id)}</code>}{" "}
    {record?.name || record?.key || (id.startsWith("plan:") ? "" : id)}
    {record?.kind === "heading" && ` (section of ${record.document})`}
  </>
);

/** A list with a heading; the first few, then all when asked. */
function Few({ label, children }: { label: string; children: ReactNode[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? children : children.slice(0, atFirst);
  return (
    <section aria-label={label} className="inspector-links">
      <h3>
        {label}
        {children.length > atFirst && <small> {children.length}</small>}
      </h3>
      <ul>{shown}</ul>
      {shown.length < children.length && (
        <button
          type="button"
          className="text-link"
          onClick={() => setAll(true)}
        >
          Show all {children.length}
        </button>
      )}
    </section>
  );
}

/** The versions the record was in and its last changes, read when opened. */
function History({ item, changes }: { item: string; changes: number }) {
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<{
    of: number;
    detail?: PlanItemDetail;
    error?: string;
  }>();
  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    api(
      "code-graph/plan-item?item=" + encodeURIComponent(item),
      undefined,
      request.signal,
    )
      .then((value) => {
        if (!request.signal.aborted)
          setRead({ of: changes, detail: value as PlanItemDetail });
      })
      .catch((reason: unknown) => {
        if (!request.signal.aborted)
          setRead({
            of: changes,
            error: reason instanceof Error ? reason.message : String(reason),
          });
      });
    return () => request.abort();
  }, [open, item, changes]);
  const detail = read?.detail;
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>History</summary>
      {read?.error ? (
        <p role="alert">It could not be read. {read.error}</p>
      ) : !detail ? (
        <p role="status">Reading…</p>
      ) : (
        <ul>
          {detail.versions.map((version) => (
            <li key={version.version}>
              {version.version}: {shownItemState(version.state).word}
              {version.reason && ` (${version.reason})`}
            </li>
          ))}
          {detail.changes.map((change, i) => (
            <li key={i}>
              {change.change}{" "}
              <time dateTime={change.created}>{ago(change.created)}</time>:{" "}
              {change.label}
            </li>
          ))}
          {detail.changesTotal > detail.changes.length && (
            <li>and {detail.changesTotal - detail.changes.length} before</li>
          )}
        </ul>
      )}
    </details>
  );
}
