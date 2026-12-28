// SPDX-License-Identifier: MIT
// The open record of the plan, beside the list: what it is and how it stands,
// when it is done, its code, why it is so, what it needs and what needs it.
// A part with nothing in it is offered in one line at the end, not shown.
import { useEffect, useRef, useState, type ReactNode } from "react";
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
import { SaidAbout } from "../questions/SaidAbout";
import { useWhy, WhyPart } from "../questions/WhyPart";
import { PlanningEvidence } from "../PlanningEvidence";
import { RecordCodeLinks } from "../RecordCodeLinks";
import { RecordTitle } from "../RecordTitle";
import { RemovePlanRecord } from "../RemovePlanRecord";
import { SaveButton, useSavingWaits } from "../SaveButton";
import { Menu } from "../ui/Menu";
import {
  drifted,
  shownItemState,
  shownState,
  waitsForYou,
  type ShownState,
} from "../ui/state";
import { IconButton } from "../ui/IconButton";
import { footSigns } from "../Rail";
import { writeAddress } from "../address";
import type { IsYours, SaidWaits } from "./slates";
import { InPlace } from "./InPlace";
import { beginEdit, editOf, useEdit, type Edit } from "./edit-drafts";
import { Tickets } from "./Tickets";
import { mostTickets, ticketsOf } from "../../../src/shared/ticket-names";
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
  fieldsBlocked,
  past,
  offers,
  onEdit: openForm,
  onRemoved,
  isYours,
  said,
  onSay,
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
  /** The same for what is written in its place. */
  fieldsBlocked: boolean;
  /** An earlier version of the plan: changed by the form alone. */
  past: boolean;
  offers: { owners: string[]; groups: string[] };
  onEdit: (last: Base) => void;
  onRemoved: (id: string) => void;
  /** Whether a question is one that whoever is here answers. */
  isYours: IsYours;
  /** What was said about it: whether some of it waits for whoever looks. */
  said: { waits: SaidWaits; round: number };
  onSay: () => void;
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
  // Its decision stands there too: what it says of this record is told below,
  // that it needs it is not.
  const decided = new Set(
    why.value?.reasons.map(({ decision }) => `plan:${decision ?? ""}`),
  );
  const near = [...new Set([...impact.direct, ...impact.planning])].filter(
    (other) => !led.has(other) && !decided.has(other),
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
  /** All it would say is that there is nothing to do. */
  const isIdle = next?.do === "nothing" && !wrong.length;
  const text = (field: string) =>
    typeof data[field] === "string" ? data[field] : "";
  const place = stands?.place;
  const top = useRef<HTMLParagraphElement>(null);
  // A connection removed elsewhere takes its button with it.
  const heading = useRef<HTMLHeadingElement>(null);
  const leaving = useFocusOnRemoval(heading);
  const { valueOf, keep, refused, whenSaved } = useRecordEdit(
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
    tickets: ticketsOf(data).join(" "),
    group: place?.group ?? "",
  };
  const notNow = past
    ? "This is an earlier version of the plan. Go to the current one to change it."
    : entity.conflictOf
      ? "This ID has two definitions. Edit changes one of them."
      : fieldsBlocked
        ? "Another edit, or a draft to recover, comes first."
        : undefined;
  /** What a field shows, and keeps. */
  const field = (name: EditedField) => ({
    value: valueOf(name, own[name]),
    notNow,
    of: editOf(entity.id, name),
    onKeep: (value: string, was: string) => keep(name, value, was),
  });
  const native = entity.document === "architecture/plan.json";
  // One of two definitions of an ID is changed by the form alone.
  const editable = !entity.conflictOf;
  const acceptance = valueOf("acceptance", own.acceptance);
  const note = valueOf("detail", own.detail);
  const tickets = valueOf("tickets", own.tickets);
  const owner = valueOf("owner", entity.owner).replace(/^unassigned$/, "");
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
  type Added = "detail" | "owner" | "acceptance" | "tickets";
  // Something is written there, though nothing is said there yet.
  const isWritten = (edit: Edit | undefined) =>
    !!edit && !(edit.isSent && !edit.words);
  const written: Record<Added, boolean> = {
    detail: isWritten(useEdit(editOf(entity.id, "detail"))),
    owner: isWritten(useEdit(editOf(entity.id, "owner"))),
    acceptance: isWritten(useEdit(editOf(entity.id, "acceptance"))),
    tickets: isWritten(useEdit(editOf(entity.id, "tickets"))),
  };
  /** Nothing is said there yet: one can, in its place. */
  const add = (name: Added, words: string) => {
    if (past || !editable) return null;
    // It stays while nothing can be saved, and the focus with it.
    const waits = savingWaits ?? notNow;
    return (
      <button
        type="button"
        className="invite"
        title={waits}
        aria-disabled={!!waits || undefined}
        onClick={() => {
          if (!waits) beginEdit(editOf(entity.id, name), "");
        }}
      >
        {words}
      </button>
    );
  };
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
  const link = (target: string, note?: string) => (
    <>
      {stands?.around[target] && (
        <Marked
          state={
            stands.around[target].waitsForAnswers?.some(isYours)
              ? waitsForYou
              : shownItemState(
                  stands.around[target].state,
                  byId.get(target)?.kind,
                )
          }
        />
      )}
      <button
        ref={leaving}
        type="button"
        className="text-link opens"
        onClick={() => void inspect(target)}
      >
        <Named id={target} record={byId.get(target)} />
        {note && <small>{note}</small>}
      </button>
    </>
  );
  // What waits for one's own answer is said once, on top.
  const answers = (stands?.asks ?? []).filter(({ id: one }) =>
      isYours(shownRecordId(one)),
    ),
    answer = answers[0];
  return (
    <>
      <p className="inspector-top" ref={top}>
        <CopyId
          key={id}
          id={id}
          label={id}
          accessibleName={`Copy record ID ${id}`}
        />
        <span>{entity.kind.replaceAll("-", " ")}</span>
        <IconButton
          className="where-say"
          label="Say something about it"
          onClick={onSay}
        >
          {footSigns.say}
        </IconButton>
        <SaveButton
          bar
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
      <dl className="inspector-facts">
        <div>
          <dt className="sr-only">State</dt>
          <dd>
            <span className="record-state">
              <StateMark
                state={answer ? waitsForYou : drift ? drifted(state) : state}
              />
            </span>
            {editable && !past && (
              <span data-field="status">
                <Menu
                  className="in-place-menu"
                  label="Change"
                  ariaLabel="Change status"
                  title={
                    savingWaits ??
                    `Its own status: ${shownState(ownStatus).word}`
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
                        !codeKinds.has(entity.kind) ||
                        keptCodeStatuses.has(word),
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
              {past ? "as recorded" : !answer && whyThisState}
            </small>
            {refused && (
              <span role="alert" className="in-place-refused">
                “{shownState(refused.value).word}” was not kept.{" "}
                {refused.reason}
              </span>
            )}
          </dd>
        </div>
        {parent && (
          <div>
            <dt>Part of</dt>
            <dd>{link(parent)}</dd>
          </div>
        )}
        {lives && (
          <div>
            <dt>Place</dt>
            <dd>
              <code>{lives}</code>
            </dd>
          </div>
        )}
        {place && (
          <div>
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
          </div>
        )}
        <div>
          <dt>Owner</dt>
          <dd data-field="owner">
            {!owner && !written.owner ? (
              (add("owner", "nobody yet") ?? "nobody yet")
            ) : (
              <InPlace
                label="owner"
                most={120}
                offers={offers.owners.filter((name) => name !== "unassigned")}
                {...field("owner")}
                value={owner}
              />
            )}
          </dd>
        </div>
        {was.length > 0 && (
          <div>
            <dt>ID before</dt>
            <dd>{was.join(", ")}</dd>
          </div>
        )}
      </dl>
      {setInVain(entity.status, shown) && (
        <p className="muted">{setInVain(entity.status, shown)}</p>
      )}
      {answer && (
        <p
          className="next-step waits"
          role="group"
          aria-label="What to do next"
        >
          <Marked state={waitsForYou} />
          <span>
            <strong>Waits for your answer</strong>
            {answer.id !== entity.id && answer.name}
          </span>
          <a
            className="button primary"
            href={writeAddress({
              view: "plan",
              show: "questions",
              question: shownRecordId(answer.id),
            })}
          >
            Answer
          </a>
        </p>
      )}
      {!answer && next && stands && !(isIdle && said.waits(id)) && (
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
      <div data-field="detail">
        {!note && !written.detail ? (
          add("detail", "Say what it is")
        ) : (
          <InPlace
            label="what it is"
            long
            most={planTextLimit}
            {...field("detail")}
          >
            <p className="record-summary">{note}</p>
          </InPlace>
        )}
      </div>
      {!past && <SaidAbout key={`said ${id}`} record={id} round={said.round} />}
      {!past && !question && !isAllTold(why, answer) && (
        <WhyPart
          key={`why ${id}`}
          read={withoutAnswer(why, answer && shownRecordId(answer.id))}
          title={own.title}
          about={{ of: "record", id }}
          on={id}
          onAgain={() => setAgain((n) => n + 1)}
        />
      )}
      {(!question || acceptance || written.acceptance) && (
        <section data-field="acceptance">
          <h3>Done when</h3>
          {!acceptance && !written.acceptance ? (
            (add("acceptance", "Say when it is done") ?? (
              <p className="muted">Not said yet.</p>
            ))
          ) : (
            <InPlace
              label="when it is done"
              long
              most={planTextLimit}
              {...field("acceptance")}
            />
          )}
        </section>
      )}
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
        edges={needs.filter(({ to }) => to !== answer?.id)}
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
      {(!question || tickets || written.tickets) && (
        <section
          className="inspector-links"
          aria-label="Tickets"
          data-field="tickets"
        >
          {!tickets && !written.tickets ? (
            add("tickets", "Add a ticket")
          ) : (
            <>
              <h3>Tickets</h3>
              <InPlace
                label="tickets"
                most={mostTickets * 101}
                hint="A space between two. The names go into Git with the plan."
                {...field("tickets")}
              >
                {tickets && (
                  <Tickets names={tickets} patterns={stands?.ticketPatterns} />
                )}
              </InPlace>
            </>
          )}
        </section>
      )}
      {code}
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

const Marked = ({ state }: { state: ShownState }) => (
  <StateMark state={state}>
    <span className="sr-only">{state.word}</span>
  </StateMark>
);

/** Nothing says why but that question. */
const isAllTold = (
  { value }: ReturnType<typeof useWhy>,
  answer: { id: string } | undefined,
) =>
  !!answer &&
  value?.reasons.length === 0 &&
  value.undecided.every(({ id }) => id === shownRecordId(answer.id));

/** Why it is so, without the question that is told on top. */
const withoutAnswer = (
  read: ReturnType<typeof useWhy>,
  question: string | undefined,
): ReturnType<typeof useWhy> =>
  read.value && question
    ? {
        ...read,
        value: {
          ...read.value,
          undecided: read.value.undecided.filter(({ id }) => id !== question),
        },
      }
    : read;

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
          {detail.versionsTotal > detail.versions.length && (
            <li>
              and {detail.versionsTotal - detail.versions.length} versions
              before
            </li>
          )}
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
