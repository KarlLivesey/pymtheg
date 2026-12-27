// SPDX-License-Identifier: MIT
// The open record of the plan, beside the list: what it is and how it stands,
// when it is done, its code, why it is so, what it needs and what needs it.
// A part with nothing in it is offered in one line at the end, not shown.
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import {
  codeKinds,
  keptCodeStatuses,
} from "../../../src/architecture/plan-status";
import {
  planItemSchema,
  planTextLimit,
  type ArchitectureEntity,
} from "../../../src/architecture/schema";
import { statusSettled } from "../../../src/architecture/plan-progress";
import { functionDesignOf } from "../../../src/architecture/function-design";
import type { PlanItemDetail } from "../../../src/architecture/plan-item-reads";
import { object, planEdit, type Detail } from "../ArchitectureViewData";
import { readUntilAnswered } from "../api";
import type { OpenCode } from "../CodeLinkActions";
import { CopyId } from "../CopyId";
import { shownRecordId } from "../display";
import { FunctionDesignSummary } from "../FunctionDesign";
import type { RecordInVersion } from "../../../src/shared/plan-list";
import { useRead } from "../home/useRead";
import { useFocusOnRemoval } from "../useFocusOnRemoval";
import { ago } from "../ago";
import { useWhy, WhyPart } from "../questions/WhyPart";
import { PlanningEvidence } from "../PlanningEvidence";
import { RecordCodeLinks } from "../RecordCodeLinks";
import { RecordTitle } from "../RecordTitle";
import { RemovePlanRecord } from "../RemovePlanRecord";
import { SaveButton, useSavingWaits } from "../SaveButton";
import { Menu } from "../ui/Menu";
import { drifted, shownItemState, shownState } from "../ui/state";
import { InPlace } from "./InPlace";
import { useRecordEdit, type Base, type EditedField } from "./useRecordEdit";
import { setInVain, whyShown } from "./why-shown";
import { StateMark } from "../ui/StateMark";
import { besideLink, Connections } from "./Connections";
import { Named, NextStep } from "./NextStep";
import { RecordIssues } from "./RecordIssues";
import "./inspector.css";

/** Links shown before one asks for all of them. */
const atFirst = 8;

export function Inspector({
  detail,
  status,
  drift,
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
  offers,
  onEdit: openForm,
  onRemoved,
}: {
  detail: Detail;
  /** Its state as the list shows it. */
  status: string;
  drift: boolean;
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
  /** An earlier version of the plan: changed by the form alone. */
  past: boolean;
  offers: { owners: string[]; groups: string[] };
  onEdit: (last: Base) => void;
  onRemoved: (id: string) => void;
}) {
  const { entity, edges, impact, parts } = detail;
  const data = object(detail.data) ? detail.data : {};
  const id = typeof data.id === "string" ? data.id : shownRecordId(entity.id);
  const evidence = typeof data.evidence === "string" && data.evidence;
  const was = Array.isArray(data.previousIds) ? data.previousIds : [];
  const parent = typeof data.parent === "string" ? data.parent : "";
  /** Where its code will be, as the plan has it. */
  const lives = object(data.location)
    ? ["path", "symbol", "signature"]
        .flatMap(
          (part) => (data.location as Record<string, string>)[part] ?? [],
        )
        .join(" · ")
    : "";
  const needs = edges.filter((edge) => edge.kind !== "part-of");
  const question = entity.kind === "question";
  // All of it from one reading, so that nothing on the page denies another.
  // The plan as it is has no revision here: right after a save the one shown
  // is an earlier one.
  const [again, setAgain] = useState(0);
  // What names this record, and what only depends on it through others.
  const why = useWhy(past || question ? null : id, changes + again);
  // What “Why” names stands there, and not once more below.
  const led = new Set(
    [
      ...(why.value?.reasons.map((reason) => reason.question) ?? []),
      ...(why.value?.undecided.map((one) => one.id) ?? []),
      ...(why.value?.fallen.map((one) => one.id) ?? []),
    ].map((one) => `plan:${one}`),
  );
  const near = [...new Set([...impact.direct, ...impact.planning])].filter(
    (other) => !led.has(other),
  );
  const incoming = detail.incoming.filter(({ from }) => !led.has(from));
  const far = impact.transitive.filter(
    (other) => !near.includes(other) && !led.has(other),
  );
  const savingWaits = useSavingWaits();
  const read = useRead<RecordInVersion>(
    "architecture/record-in-version?" +
      new URLSearchParams({
        ...(past ? { revision } : {}),
        id: entity.id,
      }).toString(),
    changes + again,
    entity.id,
  );
  const stands = read.value;
  const shown = stands?.shown;
  const next = stands?.next;
  const issues = stands?.issues ?? [];
  // Said beside what they are about, or offered at the end: not twice.
  const wrong = issues.filter(
    (issue) =>
      issue.kind !== "linked-code" &&
      !["missing-criteria", "open-decision", "open-question"].includes(
        issue.kind,
      ) &&
      !besideLink(issue, needs),
  );
  const text = (field: string) =>
    typeof data[field] === "string" ? data[field] : "";
  const place = stands?.place;
  const top = useRef<HTMLParagraphElement>(null);
  // A connection removed elsewhere takes its button with it.
  const heading = useRef<HTMLHeadingElement>(null);
  const leaving = useFocusOnRemoval(heading);
  const { valueOf, keep, refused, forget, whenSaved } = useRecordEdit(
    detail,
    place,
    top,
  );
  const onEdit = () => whenSaved(openForm);
  const own: Record<EditedField, string> = {
    title: text("title"),
    detail: text("detail"),
    status: text("status"),
    owner: text("owner"),
    acceptance: text("acceptance"),
    group: place?.group ?? "",
  };
  /** What a field shows, and keeps. */
  const field = (name: EditedField) => ({
    value: valueOf(name, own[name]),
    blocked: blocked || past || !editable,
    refused: refused?.field === name ? refused : undefined,
    onForget: forget,
    onKeep: (value: string, was: string) => keep(name, value, was),
  });
  const native = entity.document === "architecture/plan.json";
  // One of two definitions of an ID is changed by the form alone.
  const editable = !entity.conflictOf;
  const acceptance = valueOf("acceptance", own.acceptance);
  const note = valueOf("detail", own.detail);
  const owner = valueOf("owner", entity.owner);
  const owned = owner && owner !== "unassigned";
  const ownStatus = valueOf("status", entity.status);
  // What was kept a moment ago shows in the state too, where that was it.
  const state = shownItemState(
    status === entity.status ? ownStatus : status,
    entity.kind,
  );
  const whyThisState = whyShown(
    status === entity.status ? ownStatus : status,
    entity.kind,
    shown,
    next?.do === "read-code",
  );
  const shownWord = state.word;
  const setWord = shownState(ownStatus).word;
  type Added = "detail" | "owner" | "acceptance";
  const [adding, setAdding] = useState<Added>();
  const add = (name: Added, words: string) =>
    blocked || past || !editable || savingWaits ? (
      words
    ) : (
      <button
        type="button"
        className="text-link"
        onClick={() => setAdding(name)}
      >
        {words}
      </button>
    );
  /** Leads to what the sentence speaks of, further down. */
  const goTo = (what: string, or = what) => {
    const record = top.current?.parentElement;
    const at =
      record?.querySelector<HTMLElement>(what) ??
      record?.querySelector<HTMLElement>(or);
    if (!at) return;
    const folded = at.matches("summary") && at.closest("details");
    if (folded) folded.open = true;
    at.focus({ preventScroll: true });
    at.scrollIntoView({ block: "nearest" });
    return at;
  };
  /** Presses what is further down, or leads there while it is not offered. */
  const pressAt = (button: string, or: string) => {
    const at = goTo(button, or);
    if (at?.matches(button)) at.click();
  };
  const code = (
    <RecordCodeLinks
      onOpenCode={onOpenCode}
      record={entity.id}
      hash={entity.contentHash}
      changes={changes}
      never={question || statusSettled.has(entity.kind)}
    />
  );
  const missing: ReactNode[] = [
    ...(note ? [] : [add("detail", "what it is")]),
    ...(acceptance ? [] : [add("acceptance", "when it is done")]),
    ...(owned ? [] : [add("owner", "an owner")]),
    ...(evidence || incoming.length || question ? [] : ["evidence"]),
    ...(needs.length ? [] : ["what it needs"]),
  ];
  const link = (target: string, note?: string) => (
    <button
      ref={leaving}
      type="button"
      className="text-link opens"
      onClick={() => void inspect(target)}
    >
      <Named id={target} record={byId.get(target)} />
      {note && <small>{note}</small>}
    </button>
  );
  return (
    <>
      <p className="inspector-top" ref={top}>
        <code title={id}>{id}</code>
        <span>{entity.kind.replaceAll("-", " ")}</span>
        <CopyId
          key={id}
          id={id}
          label="Copy ID"
          accessibleName={`Copy record ID ${id}`}
        />
        <SaveButton
          bar
          look="primary"
          aria-label="Edit planning record"
          disabled={blocked}
          onClick={onEdit}
        >
          Edit
        </SaveButton>
      </p>
      <div data-field="title">
        <InPlace label="title" needed most={240} {...field("title")}>
          <h2 ref={heading} tabIndex={-1}>
            <RecordTitle
              record={
                own.title === valueOf("title", own.title)
                  ? entity
                  : { ...entity, name: valueOf("title", own.title) }
              }
            />
          </h2>
        </InPlace>
      </div>
      {next && stands && (
        <NextStep
          next={next}
          stands={stands}
          accept={() => keep("status", "accepted", ownStatus)}
          blocked={blocked}
          onEdit={onEdit}
          inspect={inspect}
          goTo={goTo}
          pressAt={pressAt}
          faults={wrong.length}
        />
      )}
      {entity.conflictOf && (
        <p role="alert" className="message error-message">
          Conflicting identity: {entity.conflictOf}. This definition comes from{" "}
          {entity.document}; other definitions remain separately visible.
        </p>
      )}
      {(note || adding === "detail" || refused?.field === "detail") && (
        <div data-field="detail">
          <InPlace
            key={adding}
            label="what it is"
            long
            most={planTextLimit}
            {...field("detail")}
            open={adding === "detail"}
            onDone={() => setAdding(undefined)}
          >
            <p className="record-summary">{note}</p>
          </InPlace>
        </div>
      )}
      <dl className="inspector-facts">
        <dt>State</dt>
        <dd>
          <span className="record-state">
            <StateMark state={drift ? drifted(state) : state} />
          </span>
          {editable && !past && (
            <span data-field="status">
              <Menu
                className="in-place-menu"
                label="Change"
                ariaLabel="Change status"
                title={
                  savingWaits ?? `Its own status: ${shownState(ownStatus).word}`
                }
                disabled={blocked || !!savingWaits}
                intro={
                  setWord === shownWord
                    ? undefined
                    : `Set to ${setWord}. Shown as ${shownWord}${whyThisState && `: ${whyThisState}`}.`
                }
                items={planItemSchema.shape.status.options
                  .filter(
                    (word) =>
                      !codeKinds.has(entity.kind) || keptCodeStatuses.has(word),
                  )
                  .map((word) => ({
                    label: `${word === ownStatus ? "✓ " : ""}${shownState(word).word}`,
                    onSelect: () => {
                      if (word !== ownStatus) keep("status", word, ownStatus);
                    },
                  }))}
              />
            </span>
          )}
          <small className="eyebrow">
            {past ? "as recorded" : whyThisState}
          </small>
          {refused?.field === "status" && (
            <span role="alert" className="in-place-refused">
              “{shownState(refused.value).word}” was not kept. {refused.reason}
            </span>
          )}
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
        {place && (
          <>
            <dt>Group</dt>
            <dd data-field="group">
              <InPlace
                label="group"
                most={120}
                offers={offers.groups}
                {...field("group")}
              >
                {valueOf("group", own.group) || (
                  <span className="muted">none in {place.version}</span>
                )}
              </InPlace>
            </dd>
          </>
        )}
        {(owned || adding === "owner" || refused?.field === "owner") && (
          <>
            <dt>Owner</dt>
            <dd data-field="owner">
              <InPlace
                key={adding}
                label="owner"
                most={120}
                offers={offers.owners.filter((name) => name !== "unassigned")}
                {...field("owner")}
                value={owned ? owner : ""}
                onKeep={(name, was) =>
                  keep("owner", name || "unassigned", was || "unassigned")
                }
                open={adding === "owner"}
                onDone={() => setAdding(undefined)}
              />
            </dd>
          </>
        )}
        {was.length > 0 && (
          <>
            <dt>ID before</dt>
            <dd>{was.join(", ")}</dd>
          </>
        )}
      </dl>
      {setInVain(entity.status, shown) && (
        <p className="muted">{setInVain(entity.status, shown)}</p>
      )}
      {(acceptance ||
        adding === "acceptance" ||
        refused?.field === "acceptance") && (
        <section data-field="acceptance">
          <h3>Done when</h3>
          <InPlace
            key={adding}
            label="when it is done"
            long
            most={planTextLimit}
            {...field("acceptance")}
            open={adding === "acceptance"}
            onDone={() => setAdding(undefined)}
          />
        </section>
      )}
      {!past && !question && (
        <WhyPart
          key={`why ${id}`}
          read={why}
          title={own.title}
          about={{ of: "record", id }}
          on={id}
          onAgain={() => setAgain((n) => n + 1)}
        />
      )}
      {code}
      {(wrong.length > 0 || read.error) && (
        <RecordIssues
          read={{
            issues: wrong,
            error: read.error,
            retry: () => setAgain((n) => n + 1),
          }}
          loud={false}
          onOpenCopy={onOpenCopy}
        />
      )}
      <Connections
        edges={needs}
        all={edges}
        issues={issues}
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
          incoming={incoming}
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
          Not said yet:{" "}
          {missing.map((what, i) => (
            <Fragment key={i}>
              {i > 0 && ", "}
              {what}
            </Fragment>
          ))}
          .{" "}
          <button
            type="button"
            className="text-link"
            disabled={blocked}
            title={savingWaits}
            aria-disabled={!!savingWaits}
            onClick={() => {
              if (!savingWaits) onEdit();
            }}
          >
            Open the form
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
        {native && entity.conflictOf ? (
          // Delete works by ID, which names every duplicate definition.
          <p className="muted">
            This ID has more than one definition. Edit one of them to a new ID
            to resolve the duplicate; then either can be deleted.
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
        <pre>{JSON.stringify(detail.data, null, 2)}</pre>
      </details>
    </>
  );
}

/** A list with a heading; the first few, then all when asked. */
function Few({ label, children }: { label: string; children: ReactNode[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? children : children.slice(0, atFirst);
  return (
    <section aria-label={label} className="inspector-links">
      <h3 tabIndex={-1}>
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
    readUntilAnswered(
      "code-graph/plan-item?item=" + encodeURIComponent(item),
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
