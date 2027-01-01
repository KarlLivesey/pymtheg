// SPDX-License-Identifier: MIT
// The open record of the plan, beside the list: what it is and how it stands,
// when it is done, its code, why it is so, what it needs and what needs it.
// A part with nothing in it is offered in one line at the end, not shown.
import { useEffect, useRef, useState } from "react";
import { isFocusFree } from "../free-focus";
import { codeKinds } from "../../../src/architecture/plan-status";
import {
  planItemSchema,
  planKinds,
  planTextLimit,
  type ArchitectureEntity,
  type PlanItem,
} from "../../../src/architecture/schema";
import { statusSettled } from "../../../src/architecture/plan-progress";
import {
  functionDesignOf,
  isFunctionKind,
} from "../../../src/architecture/function-design";
import type { Likely } from "../search/RecordField";
import type { SourceSelection } from "../../../src/shared/source-contracts";
import { object, planEdit, type Detail } from "../ArchitectureViewData";
import { NotKnown } from "../api";
import type { OpenCode } from "../CodeLinkActions";
import { CopyId } from "../CopyId";
import { recordId, shownRecordId } from "../display";
import type { RecordInVersion } from "../../../src/shared/plan-list";
import { useRead } from "../home/useRead";
import { usePhone } from "../useCompactArchitecture";
import { useFocusOnRemoval } from "../useFocusOnRemoval";
import { SaidAbout } from "../questions/SaidAbout";
import { useWhy, WhyPart } from "../questions/WhyPart";
import { PlanningEvidence } from "../PlanningEvidence";
import { RecordCodeLinks } from "../RecordCodeLinks";
import { RecordTitle } from "../RecordTitle";
import { RemovePlanRecord } from "../RemovePlanRecord";
import { SaveButton, useSavingWaits } from "../SaveButton";
import { Menu } from "../ui/Menu";
import {
  howItStands,
  shownItemState,
  studioState,
  waitsForYou,
  type ShownState,
} from "../ui/state";
import { IconButton } from "../ui/IconButton";
import { footSigns } from "../Rail";
import type { IsYours, SaidWaits } from "./slates";
import { AddConnection } from "./AddConnection";
import { verbOf } from "./verb-of";
import { AddToRecord } from "./AddToRecord";
import { AgreedWords } from "./AgreedWords";
import { ownFields } from "./what-changed";
import { designFields, HowItWorks } from "./HowItWorks";
import { aboutPart, DesignParts, partName } from "./DesignParts";
import { DefinedTwice } from "./DefinedTwice";
import { Few, FewLines } from "./Few";
import { InPlace } from "./InPlace";
import { EvidenceAbout, type SavedVersion } from "./EvidenceAbout";
import { PartOf } from "./PartOf";
import { placeFields, PlannedPlace } from "./PlannedPlace";
import { RecordHistoryFold } from "./RecordHistoryFold";
import { isStateKept } from "./past-state";
import {
  beginEdit,
  dropEdit,
  editNow,
  editOf,
  useEdit,
  type Edit,
} from "./edit-drafts";
import { Tickets } from "./Tickets";
import { UnreadLine } from "./UnreadLine";
import { mostTickets, ticketsOf } from "../../../src/shared/ticket-names";
import {
  useRecordEdit,
  type Base,
  type ChosenField,
  type EditedField,
} from "./useRecordEdit";
import { useAcceptedBy } from "./accepted-by";
import { AskedOfItBox, type AskedOfIt } from "./AskedOfIt";
import { statusChoices } from "./status-choices";
import { setInVain, whyShown } from "./why-shown";
import { StateMark } from "../ui/StateMark";
import { besideLink, Connections } from "./Connections";
import { Named, tellApart } from "./Named";
import { NextStep } from "./NextStep";
import { RecordIssues } from "./RecordIssues";
import "./inspector.css";

export function Inspector({
  detail,
  status,
  drift,
  revision,
  byId,
  namesDue,
  impactCount,
  setImpactCount,
  inspect,
  openDocument,
  onOpenCode,
  onOpenDesign,
  onOpenCopy,
  changes,
  blocked,
  fieldsBlocked,
  isOld,
  past,
  began,
  onAnswer,
  offers,
  revisions,
  onEdit: openForm,
  onRemoved,
  isYours,
  you,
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
  /** Records whose names are still being read: until then their lines keep
   * their room alone. */
  namesDue: ReadonlySet<string>;
  impactCount: number;
  setImpactCount: React.Dispatch<React.SetStateAction<number>>;
  inspect: (id: string) => Promise<void>;
  openDocument: (path: string) => Promise<void>;
  onOpenCode: OpenCode;
  /** Opens a design file; none where that cannot be. */
  onOpenDesign: ((file: string) => void) | undefined;
  onOpenCopy: (id: string) => void;
  changes: number;
  /** Another edit or a draft to recover comes first. */
  blocked: boolean;
  /** The same for what is written in its place. */
  fieldsBlocked: boolean;
  /** The plan is another by now, and this was not read again. */
  isOld: boolean;
  /** An earlier version of the plan: changed by the form alone. */
  past: boolean;
  /** When the read began that found this to be the current version of it; 0
   * where none did. */
  began: number;
  /** An answer to a save has come: it is to be read again. */
  onAnswer: () => void;
  offers: { owners: string[]; groups: string[]; parents: Likely };
  /** The saved versions of the design, the newest first. */
  revisions: readonly SavedVersion[];
  onEdit: (last: Base) => void;
  onRemoved: (id: string) => void;
  /** Whether a question is one that whoever is here answers. */
  isYours: IsYours;
  /** Whose answers are "you". */
  you: string | null;
  /** What was said about it: whether some of it waits for whoever looks. */
  said: { waits: SaidWaits; round: string };
  onSay: () => void;
}) {
  const { entity, edges, parts } = detail;
  const data = object(detail.data) ? detail.data : {};
  const id = typeof data.id === "string" ? data.id : shownRecordId(entity.id);
  /** Whole, to compare it by. */
  const planId = typeof data.id === "string" ? data.id : recordId(entity.id);
  const was = Array.isArray(data.previousIds) ? data.previousIds : [];
  const location = object(data.location) ? data.location : {};
  const needs = edges.filter((edge) => edge.kind !== "part-of");
  const question = entity.kind === "question";
  /** What one asked for in the menu, where it is not written but chosen. */
  const [asked, setAsked] = useState<{
    code: boolean;
    needs: boolean;
    why: number;
  }>({ code: false, needs: false, why: 0 });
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
  const behind = detail.dependents.filter(
    (other) => !led.has(other) && !decided.has(other) && !parts.includes(other),
  );
  const near = behind.filter((other) => detail.namedBy.has(other));
  const incoming = detail.incoming.filter(({ from }) => !led.has(from));
  const far = behind.filter((other) => !detail.namedBy.has(other));
  const goesWith =
    needs.length > 0 || parts.length > 0 || near.length > 0 || far.length > 0;
  const isPhone = usePhone();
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
  // Many can rest on one by way of others: how they stand is read for whoever
  // looks at them.
  const [furtherOf, setFurtherOf] = useState<string | null>(null);
  const further = useRead<RecordInVersion>(
    furtherOf === entity.id && !past
      ? `architecture/record-in-version?id=${encodeURIComponent(entity.id)}&further=1`
      : null,
    changes + again,
    entity.id,
  );
  // A design is often changed in another program, and nothing tells of that:
  // whoever comes back from there sees what it says now.
  const hasDesigns = !past && needs.some(({ to }) => to.startsWith("source:"));
  useEffect(() => {
    if (!hasDesigns) return;
    const look = () => setAgain((n) => n + 1);
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [hasDesigns]);
  /** The connections that were taken off on this page, and when that was
   * answered: what was read before still tells of them. */
  const [takenOff, setTakenOff] = useState<{ target: string; at: number }[]>(
    [],
  );
  const isTakenOff = (target: string) =>
    takenOff.some((one) => one.target === target && read.began < one.at);
  const stands = read.value;
  const shown = stands?.shown;
  // Before that only its own status is known, which can be another. Where that
  // cannot be read, it is what was recorded that stands there.
  const isRecordedOnly =
      !past && !stands && !!read.error && status === entity.status,
    isStateKnown =
      past || !!stands || status !== entity.status || isRecordedOnly;
  const next = stands?.next;
  const issues = stands?.issues ?? [];
  // Said beside what they are about, or offered at the end: not twice.
  const wrong = issues.filter(
    (issue) =>
      issue.kind !== "linked-code" &&
      !["missing-criteria", "open-decision", "open-question"].includes(
        issue.kind,
      ) &&
      !aboutPart(issue) &&
      !besideLink(issue, needs),
  );
  const ofDesigns = issues.filter(aboutPart);
  /** All it would say is that there is nothing to do. */
  const isIdle = next?.do === "nothing" && !wrong.length && !ofDesigns.length;
  const text = (field: string) => textOf(data, field);
  const place = stands?.place;
  const top = useRef<HTMLParagraphElement>(null);
  // A connection removed elsewhere takes its button with it.
  const heading = useRef<HTMLHeadingElement>(null);
  const leaving = useFocusOnRemoval(heading);
  const { valueOf, keep, change, refused, unsure, whenSaved, answeredAt } =
    useRecordEdit(
      detail,
      place,
      top,
      past || detail.revision !== revision,
      { record: began, place: read.began },
      () => {
        setAgain((n) => n + 1);
        onAnswer();
      },
    );
  const onEdit = () => whenSaved(openForm);
  const design = functionDesignOf(data);
  const asItem = planItemSchema.safeParse(detail.data).data,
    others = asItem ? ownFields(asItem).filter(({ value }) => value) : [];
  const own: Record<EditedField, string> = {
    title: text("title"),
    detail: text("detail"),
    status: text("status"),
    owner: text("owner"),
    acceptance: text("acceptance"),
    tickets: ticketsOf(data).join(" "),
    group: place?.group ?? "",
    kind: text("kind"),
    parent: text("parent"),
    requires: text("requires"),
    path: textOf(location, "path"),
    symbol: textOf(location, "symbol"),
    signature: textOf(location, "signature"),
    evidence: text("evidence"),
    evidenceRevision: text("evidenceRevision"),
    id: text("id"),
    why: design?.why ?? "",
    inputs: design?.inputs ?? "",
    outputs: design?.outputs ?? "",
    failures: design?.failures ?? "",
    recovery: design?.recovery ?? "",
  };
  const notNow = past
    ? "This is an earlier version of the plan. Go to the current one to change it."
    : entity.conflictOf
      ? "This ID has two definitions. Edit changes one of them."
      : fieldsBlocked
        ? "Another edit, or a draft to recover, comes first."
        : isOld
          ? "The plan has changed since this was read. Read it again first."
          : undefined;
  /** What a field shows, and keeps. */
  const field = (name: EditedField) => ({
    value: valueOf(name, own[name]),
    notNow,
    isFixed: past,
    of: editOf(entity.id, name),
    onKeep: (value: string, was: string) => keep(name, value, was),
  });
  const nameOf = (target: string) =>
    byId.get(target)?.name ??
    (target.startsWith("source:") ? partName(target) : shownRecordId(target));
  const native = entity.document === "architecture/plan.json";
  // One of two definitions of an ID is changed by the form alone.
  const editable = !entity.conflictOf;
  const acceptance = valueOf("acceptance", own.acceptance);
  const note = valueOf("detail", own.detail);
  const tickets = valueOf("tickets", own.tickets);
  const owner = valueOf("owner", entity.owner).replace(/^unassigned$/, "");
  const ownStatus = valueOf("status", entity.status);
  const kind = valueOf("kind", own.kind) || entity.kind,
    parent = valueOf("parent", own.parent),
    requiresParts = valueOf("requires", own.requires) === "parts";
  // What was kept a moment ago shows in the state too, where that was it.
  const wasOwn = [false, true].some(
    (isOpen) => studioState(entity.status, entity.kind, isOpen) === status,
  );
  // The press goes with what it was on: the focus then goes to the state.
  const isPressed = useRef(false);
  useEffect(() => {
    const record = top.current?.parentElement,
      state = record?.querySelector<HTMLElement>(
        '[data-field="status"] button',
      );
    if (!isPressed.current || !state) return;
    if (isFocusFree(state)) state.focus();
    else if (
      record?.querySelector(".next-step")?.contains(document.activeElement)
    )
      return;
    isPressed.current = false;
  });
  const accept = () => {
    isPressed.current = true;
    keep("status", "accepted", ownStatus);
  };
  const stateNow = wasOwn && ownStatus !== entity.status ? ownStatus : status;
  const state = shownItemState(stateNow, entity.kind);

  // The list has a row of it only where it shows one: what the record itself was
  // read with counts first.
  const seen = howItStands({
    state: stateNow,
    kind: entity.kind,
    drift: (stands ? stands.drift : drift) || undefined,
  });
  // What it is besides was not taken back: only the two have come apart.
  const isAccepted =
    !past &&
    shown?.because === "status" &&
    statusSettled.has(entity.kind) &&
    state.tone === "good";
  const acceptedBy = useAcceptedBy(
    isAccepted ? id : null,
    String(changes + again),
  );
  const whyThisState =
    seen !== state
      ? `${state.word}, but it and its code differ`
      : whyShown(stateNow, entity.kind, shown, next?.do === "read-code") ||
        acceptedBy;
  const shownWord = seen.word;
  // What one sets it to is shown by that: the open version does not have it.
  // One that an earlier version finished stands as that left it, and code says
  // of itself how it stands.
  const isOutside =
    stateNow === "unplanned" ||
    (!!stands?.version &&
      !stands.place &&
      !shown?.endedIn &&
      !codeKinds.has(entity.kind));
  const setWord = shownItemState(ownStatus, entity.kind, isOutside).word;
  type Added =
    | "detail"
    | "owner"
    | "acceptance"
    | "tickets"
    | "group"
    | "evidence"
    | (typeof designFields)[number]
    | (typeof placeFields)[number];
  // Something is written there, though nothing is said there yet.
  const isWritten = (edit: Edit | undefined) =>
    !!edit && !(edit.isSent && !edit.words);
  const written: Record<Added, boolean> = {
    detail: isWritten(useEdit(editOf(entity.id, "detail"))),
    owner: isWritten(useEdit(editOf(entity.id, "owner"))),
    acceptance: isWritten(useEdit(editOf(entity.id, "acceptance"))),
    tickets: isWritten(useEdit(editOf(entity.id, "tickets"))),
    group: isWritten(useEdit(editOf(entity.id, "group"))),
    path: isWritten(useEdit(editOf(entity.id, "path"))),
    symbol: isWritten(useEdit(editOf(entity.id, "symbol"))),
    signature: isWritten(useEdit(editOf(entity.id, "signature"))),
    evidence: isWritten(useEdit(editOf(entity.id, "evidence"))),
    why: isWritten(useEdit(editOf(entity.id, "why"))),
    inputs: isWritten(useEdit(editOf(entity.id, "inputs"))),
    outputs: isWritten(useEdit(editOf(entity.id, "outputs"))),
    failures: isWritten(useEdit(editOf(entity.id, "failures"))),
    recovery: isWritten(useEdit(editOf(entity.id, "recovery"))),
  };
  /** What it was part of when one began to look for another, here or on the
   * map; null while one does not. */
  const parentOf = editOf(entity.id, "parent"),
    parentSeen = useEdit(parentOf)?.was ?? null;
  const isPlaceWritten = placeFields.some((name) => written[name]),
    isPlaced = placeFields.some((name) => valueOf(name, own[name]));
  const canChange = !past && editable;
  const hasDesign = designFields.some(
      (name) => written[name] || valueOf(name, own[name]),
    ),
    // Another use of that field is left as it is.
    canHaveDesign = data.functionDesign === undefined || !!design;
  const evidence = valueOf("evidence", own.evidence);
  /** Accepted before in other words: said above everything else. */
  const agreed =
    canChange && entity.kind === "decision" && object(data.previousDecision)
      ? planItemSchema.safeParse(detail.data).data
      : undefined;
  // What the kind was when one opened the choices: another can come while they
  // are open.
  const kindSeen = useRef<string>(null);
  const seeKind = ({ currentTarget }: { currentTarget: HTMLSelectElement }) => {
    if (!isChoosing(currentTarget)) kindSeen.current = kind;
  };
  const begin = (name: Added) => beginEdit(editOf(entity.id, name), "");
  /** Nothing is said there yet: one can, in its place. */
  const add = (name: Added, words: string) => {
    if (!canChange) return null;
    // It stays while nothing can be saved, and the focus with it.
    const waits = savingWaits ?? notNow;
    return (
      <button
        type="button"
        className="invite"
        title={waits}
        aria-disabled={!!waits || undefined}
        onClick={() => {
          if (!waits) begin(name);
        }}
      >
        {words}
      </button>
    );
  };
  /** Leads to what the sentence speaks of, further down. */
  const goTo = (
    what: string,
    or = what,
    isShown = false,
  ): HTMLElement | undefined => {
    const record = top.current?.parentElement;
    const at =
      record?.querySelector<HTMLElement>(what) ??
      record?.querySelector<HTMLElement>(or);
    if (!at) {
      // Its code stands there once one asks for it.
      if (or !== codeHeading || isShown) return;
      toCode();
      return;
    }
    const folded = at.matches("summary") && at.closest("details");
    if (folded) folded.open = true;
    at.focus({ preventScroll: true });
    at.scrollIntoView({ block: "nearest" });
    return at;
  };
  /** Shows its code, also where there is none, and goes there. */
  function toCode() {
    setAsked((now) => ({ ...now, code: true }));
    requestAnimationFrame(() => goTo("[data-more-code]", codeHeading, true));
  }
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
      saidRound={said.round}
      never={question || statusSettled.has(entity.kind)}
      isAsked={asked.code}
      planned={
        isPlaced || isPlaceWritten
          ? {
              isWritten: isPlaceWritten,
              shown: (
                <PlannedPlace
                  field={field}
                  isWritten={(name) => written[name]}
                  add={add}
                />
              ),
            }
          : undefined
      }
    />
  );
  const apart = tellApart(
    [...needs.map(({ to }) => to), ...parts, ...near, ...far],
    byId,
  );
  const link = (target: string, note?: string, around = stands?.around) => (
    <>
      {!past && around?.[target] && (
        <Marked
          state={howItStands(
            { ...around[target], kind: byId.get(target)?.kind ?? "" },
            isYours,
          )}
        />
      )}
      <button
        ref={leaving}
        type="button"
        className="text-link opens"
        data-due={!byId.has(target) && namesDue.has(target) ? "" : undefined}
        onClick={() => void inspect(target)}
      >
        <Named id={target} record={byId.get(target)} apart={apart(target)} />
        {note && <small> {note}</small>}
      </button>
    </>
  );
  // Of what was chosen and refused.
  const inVain = refused && (
    <span role="alert" className="in-place-refused">
      {!refused.isUnknown && notKept(refused, entity.kind)} {refused.reason}
    </span>
  );
  // What waits for one's own answer is said once, on top.
  const answers = (stands?.asks ?? []).filter(({ id: one }) =>
      isYours(shownRecordId(one)),
    ),
    answer = answers[0];
  // Else one about it that holds nothing up: first the one for whoever looks.
  const open = (why.value?.undecided ?? []).filter(
      ({ way, askedIn }) => !way.length && !askedIn,
    ),
    about = open.find((one) => isYours(one.id)) ?? open[0];
  const isWhyKnown = question || !!why.value || !!why.error,
    canBegin =
      !stands?.waits &&
      ["implement", "design", "evidence"].includes(stands?.work ?? "");
  const holdsIt = (one: string) =>
    !!stands?.waitsFor.some(({ id }) => id === `plan:${one}`);
  const inBox: AskedOfIt | undefined = past
    ? undefined
    : answer
      ? {
          question: shownRecordId(answer.id),
          title: answer.name,
          isYours: true,
          holdsUp: true,
        }
      : about &&
          state.tone !== "good" &&
          next?.do !== "nothing" &&
          (next?.do !== "wait" || holdsIt(about.id))
        ? {
            question: about.id,
            title: about.title,
            isYours: isYours(about.id),
            waitsFor: about.waitsFor,
            holdsUp: holdsIt(about.id),
          }
        : undefined;
  return (
    <>
      <p className="inspector-top" ref={top}>
        <CopyId
          key={id}
          id={id}
          label={id}
          accessibleName={`Copy record ID ${id}`}
        />
        {canChange ? (
          <select
            className="in-place-choice"
            aria-label="Kind"
            data-field="kind"
            title={savingWaits ?? notNow}
            disabled={!!(savingWaits ?? notNow)}
            value={kind}
            onPointerDown={seeKind}
            onKeyDown={seeKind}
            onBlur={() => (kindSeen.current = null)}
            onChange={({ target }) => {
              keep("kind", target.value, kindSeen.current ?? kind);
              kindSeen.current = null;
            }}
          >
            {planKinds.map((one) => (
              <option key={one} value={one}>
                {one.replaceAll("-", " ")}
              </option>
            ))}
          </select>
        ) : (
          <span>{entity.kind.replaceAll("-", " ")}</span>
        )}
        {!past && (
          <IconButton
            className="where-say"
            label="Say something about it"
            onClick={onSay}
          >
            {footSigns.say}
          </IconButton>
        )}
        {/* All of it is changed where it stands. Of two with one ID neither
            can be named by it: the form changes one of them. */}
        {entity.conflictOf && !past && (
          <SaveButton
            bar
            aria-label="Edit planning record"
            disabled={blocked}
            onClick={onEdit}
          >
            Edit
          </SaveButton>
        )}
      </p>
      {isPhone && <UnreadLine />}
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
      {/* As often asked as what it is: before any text, however long that is. */}
      <dl className="inspector-facts inspector-state">
        {(!past || isStateKept(entity.status, entity.kind)) && (
          <div>
            <dt className="sr-only">State</dt>
            <dd>
              <span
                className="record-state"
                data-due={isStateKnown ? undefined : ""}
              >
                <StateMark state={answer ? waitsForYou : seen}>
                  {answer && (
                    <button
                      type="button"
                      className="text-link"
                      onClick={() => goTo(".next-step.waits .button")}
                    >
                      {waitsForYou.word}
                    </button>
                  )}
                </StateMark>
              </span>
              {editable && !past && (
                <span data-field="status">
                  <Menu
                    className="in-place-menu"
                    label="Change"
                    ariaLabel="Change status"
                    title={
                      savingWaits ?? notNow ?? `Its own status: ${setWord}`
                    }
                    disabled={!!(savingWaits ?? notNow)}
                    intro={
                      setWord === shownWord
                        ? undefined
                        : `Set to “${setWord}”. Shown as “${shownWord}”${whyThisState && `: ${whyThisState}`}.`
                    }
                    items={statusChoices(entity.kind, ownStatus, isOutside)
                      .filter(({ isKept }) => isKept)
                      .map(({ status, word }) => ({
                        id: status,
                        label: word,
                        isChosen: status === ownStatus,
                        onSelect: () => {
                          if (status !== ownStatus)
                            keep("status", status, ownStatus);
                        },
                      }))}
                  />
                </span>
              )}
              <small className="eyebrow">
                {past || isRecordedOnly
                  ? "as recorded"
                  : isStateKnown &&
                    !answer &&
                    !agreed?.previousDecision &&
                    whyThisState}
              </small>
              {refused?.field !== "parent" && inVain}
            </dd>
          </div>
        )}
      </dl>
      {!past && setInVain(entity, shown) && (
        <p className="muted">{setInVain(entity, shown)}</p>
      )}
      {unsure && (
        <p role="alert" className="message error-message not-known">
          {unsure.isKept
            ? "That was kept, but the record could not be read again."
            : new NotKnown().message}{" "}
          <button
            type="button"
            className="text-link"
            onClick={unsure.lookAgain}
          >
            Look again
          </button>
        </p>
      )}
      {entity.conflictOf && (
        <DefinedTwice id={entity.conflictOf} document={entity.document} />
      )}
      {inBox && (
        <AskedOfItBox
          asked={inBox}
          isOwn={inBox.question === shownRecordId(entity.id)}
          isAwaited={isTakenOff(`plan:${inBox.question}`)}
        >
          {!inBox.holdsUp && canBegin && "You can begin meanwhile."}
        </AskedOfItBox>
      )}
      {agreed?.previousDecision && (
        <AgreedWords
          item={agreed}
          previous={agreed.previousDecision}
          waits={savingWaits ?? notNow}
          onAccept={accept}
          onPutBack={(words) =>
            change((item) => ({ ...item, ...words }), {
              label: `Put the accepted words back: ${words.title}`,
              done: `Put the accepted words of ${id} back`,
            })
          }
        />
      )}
      {!past &&
        !inBox &&
        isWhyKnown &&
        next &&
        stands &&
        !agreed?.previousDecision &&
        !(isIdle && said.waits(planId)) && (
          <NextStep
            next={next}
            stands={stands}
            kind={entity.kind}
            you={you}
            title={valueOf("title", own.title)}
            accept={accept}
            isAccepting={ownStatus === "accepted"}
            blocked={notNow}
            inspect={inspect}
            goTo={goTo}
            pressAt={pressAt}
            faults={wrong.length}
            isTakenOff={isTakenOff}
          />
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
      {!past && (
        <SaidAbout key={`said ${id}`} record={planId} round={said.round} />
      )}
      {!past &&
        !question &&
        (asked.why > 0 || !isAllTold(why, inBox?.question)) && (
          <WhyPart
            key={`why ${id}`}
            read={why}
            toldAbove={inBox?.question}
            title={own.title}
            about={{ of: "record", id }}
            on={id}
            askedFor={asked.why}
            onAgain={() => setAgain((n) => n + 1)}
          />
        )}
      {acceptance || written.acceptance ? (
        <section data-field="acceptance">
          <h3>Done when</h3>
          <InPlace
            label="when it is done"
            long
            most={planTextLimit}
            {...field("acceptance")}
          />
        </section>
      ) : (
        !question && (
          <div data-field="acceptance">
            {add("acceptance", "Say when it is done")}
          </div>
        )
      )}
      {hasDesign && (
        <HowItWorks
          field={field}
          isWritten={(name) => written[name]}
          add={add}
        />
      )}
      <dl className="inspector-facts">
        {place && (own.group || valueOf("group", "") || written.group) && (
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
        {(owner || written.owner) && (
          <div>
            <dt>Owner</dt>
            <dd data-field="owner">
              <InPlace
                label="owner"
                most={120}
                offers={offers.owners.filter((name) => name !== "unassigned")}
                {...field("owner")}
                value={owner}
              />
            </dd>
          </div>
        )}
        {(parent || parentSeen !== null || refused?.field === "parent") && (
          <div className="part-of">
            <dt>Part of</dt>
            <dd data-field="parent">
              {canChange ? (
                <PartOf
                  id={entity.id}
                  parent={parent}
                  parts={parts}
                  likely={offers.parents}
                  revision={revision}
                  notNow={notNow}
                  was={parentSeen}
                  onOpen={(isOpen) =>
                    isOpen
                      ? beginEdit(parentOf, parent)
                      : dropEdit(parentOf, editNow(parentOf))
                  }
                  onKeep={(value, before) => keep("parent", value, before)}
                >
                  {parent ? (
                    link(parent)
                  ) : (
                    <span className="muted">nothing</span>
                  )}
                </PartOf>
              ) : (
                link(parent)
              )}
              {refused?.field === "parent" && inVain}
            </dd>
          </div>
        )}
        {was.length > 0 && (
          <div>
            <dt>ID before</dt>
            <dd>{was.join(", ")}</dd>
          </div>
        )}
      </dl>
      {!past && (wrong.length > 0 || read.error) && (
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
      {!past ? (
        code
      ) : isPlaced ? (
        <section>
          <h3>Its code was planned in</h3>
          <PlannedPlace
            field={field}
            isWritten={(name) => written[name]}
            add={add}
          />
        </section>
      ) : null}
      {ofDesigns.length > 0 && (
        <DesignParts
          item={planEdit(detail).item}
          revision={revision}
          issues={ofDesigns}
          waits={canChange ? (savingWaits ?? notNow) : null}
          onOpenDesign={onOpenDesign}
          onFits={(seen) =>
            change((item) => ({ ...item, sourceReviewSelection: seen }), {
              label: `Its designs still fit: ${own.title}`,
              done: `Said that ${id} still fits its designs`,
            })
          }
          onReplace={(old, next, seen) =>
            change((item) => withOther(item, old, next, seen), {
              label: `Connect: ${own.title}`,
              done: `Now ${id} is connected with ${partName(next)}`,
            })
          }
        />
      )}
      {goesWith && <h3 className="record-part">What goes with it</h3>}
      <Connections
        edges={needs}
        all={edges}
        issues={issues}
        revision={revision}
        item={planEdit(detail).item}
        onRemove={async (gone) => {
          await change((item) => withoutLink(item, gone), {
            label: `Take off a connection: ${own.title}`,
            done: `Took off what ${id} ${verbOf(gone.kind)}: ${nameOf(gone.target)}`,
          });
          const at = answeredAt();
          setTakenOff((old) => [...old, { target: gone.target, at }]);
        }}
        onFits={(shown) => {
          // They fit as one saw them, whatever is newer by now: in the open
          // comparison, or as the page has read them.
          const seen = shown || detail.revision;
          return change((item) => ({ ...item, linkReviewRevision: seen }), {
            label: `Its connections still fit: ${own.title}`,
            done: `Said that what ${id} is connected with still fits`,
          });
        }}
        editable={!notNow}
        nameOf={nameOf}
        link={link}
        few={(label, rows) => <Few label={label}>{rows}</Few>}
      />
      {canChange && asked.needs && (
        <AddConnection
          item={planEdit(detail).item}
          revision={revision}
          waits={savingWaits ?? notNow}
          onClose={() => setAsked((now) => ({ ...now, needs: false }))}
          onKeep={(link, name, selection) =>
            change((item) => withLink(item, link, selection), {
              label: `Connect: ${own.title}`,
              done: `Now ${id} ${verbOf(link.kind)} “${name}”`,
            })
          }
        />
      )}
      {parts.length > 0 && (
        <Few label="Parts">
          {parts.map((part) => (
            <li key={part}>{link(part)}</li>
          ))}
        </Few>
      )}
      {(parts.length > 0 || requiresParts) && canChange && (
        <label className="needs-parts" data-field="requires">
          <input
            type="checkbox"
            checked={requiresParts}
            disabled={!!(savingWaits ?? notNow)}
            onChange={({ target }) =>
              keep(
                "requires",
                target.checked ? "parts" : "",
                requiresParts ? "parts" : "",
              )
            }
          />{" "}
          Built only when all its parts are
        </label>
      )}
      {(evidence || written.evidence) && (
        <section data-field="evidence">
          <h3>Evidence</h3>
          <InPlace
            label="its evidence"
            long
            most={planTextLimit}
            {...field("evidence")}
          />
          {evidence && (
            <EvidenceAbout
              value={valueOf("evidenceRevision", own.evidenceRevision)}
              revisions={revisions}
              waits={canChange ? (savingWaits ?? notNow) : "Read only"}
              onKeep={(next, was) => keep("evidenceRevision", next, was)}
            />
          )}
        </section>
      )}
      {(incoming.length > 0 || question) && (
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
        <details
          key={`further ${entity.id}`}
          className="inspector-links needed-further"
          onToggle={(event) =>
            setFurtherOf(event.currentTarget.open ? entity.id : null)
          }
        >
          <summary>
            Needed further on <small>{far.length.toLocaleString("en")}</small>
          </summary>
          {further.error && (
            <p role="alert">
              How they stand could not be read. {further.error}
            </p>
          )}
          <FewLines count={far.length}>
            {far.map((other) => (
              <li key={other}>
                {link(other, undefined, further.value?.around)}
              </li>
            ))}
          </FewLines>
        </details>
      )}
      {(tickets || written.tickets) && (
        <section
          className="inspector-links"
          aria-label="Tickets"
          data-field="tickets"
        >
          <h3>Tickets</h3>
          <InPlace
            label="tickets"
            most={mostTickets * 101}
            hint="A space between two. The names are kept with the plan."
            {...field("tickets")}
          >
            {tickets && (
              <Tickets names={tickets} patterns={stands?.ticketPatterns} />
            )}
          </InPlace>
        </section>
      )}
      {canChange && (
        <AddToRecord
          waits={savingWaits ?? notNow}
          items={[
            !owner && {
              label: "Who does it",
              onSelect: () => begin("owner"),
            },
            !!place &&
              !valueOf("group", own.group) && {
                label: "Its group",
                onSelect: () => begin("group"),
              },
            {
              label: "What it needs",
              onSelect: () => setAsked((now) => ({ ...now, needs: true })),
            },
            // Else that stands on the page, as something to say.
            question &&
              !acceptance && {
                label: "When it is done",
                onSelect: () => begin("acceptance"),
              },
            !parent && {
              label: "What it is part of",
              onSelect: () => beginEdit(parentOf, ""),
            },
            !question &&
              !statusSettled.has(entity.kind) &&
              !isPlaced && {
                label: "Where its code will be",
                onSelect: () => begin("path"),
              },
            !question &&
              !statusSettled.has(entity.kind) && {
                label: "Its code",
                onSelect: toCode,
              },
            !question && {
              label: "Why it is so",
              onSelect: () => setAsked((now) => ({ ...now, why: now.why + 1 })),
            },
            isFunctionKind(kind) &&
              canHaveDesign &&
              !hasDesign && {
                label: "How it works",
                onSelect: () => begin("inputs"),
              },
            !evidence && {
              label: "Evidence",
              onSelect: () => begin("evidence"),
            },
            !tickets && {
              label: "A ticket",
              onSelect: () => begin("tickets"),
            },
          ]}
        />
      )}
      <div className="record-folds">
        <RecordHistoryFold
          key={`history ${entity.id} ${past ? revision : ""}`}
          item={id}
          kind={entity.kind}
          changes={changes}
          version={revision}
          past={past}
          you={you}
        />
        <details>
          <summary>More about this record</summary>
          {canChange && (
            <div data-field="id">
              <span>Its ID</span>
              <InPlace
                label="its ID"
                needed
                most={120}
                hint="It can be another while nothing is connected with it."
                {...field("id")}
              >
                <code>{own.id}</code>
              </InPlace>
            </div>
          )}
          {typeof data.originRevision === "string" && (
            <p>
              Proposed when the plan was at{" "}
              <code>{data.originRevision.slice(0, 12)}</code>. The design it
              changes stays as it is.
            </p>
          )}
          <p>
            <button
              type="button"
              className="text-link"
              onClick={() => void openDocument(entity.document)}
            >
              Open its document
            </button>
          </p>
          {native && entity.conflictOf ? (
            // Delete works by ID, which names every duplicate definition.
            <p className="muted">
              This ID has more than one definition. Edit one of them to a new ID
              to resolve the duplicate; then either can be deleted.
            </p>
          ) : native && !past ? (
            <RemovePlanRecord
              key={`remove ${entity.id}`}
              id={planItemSchema.parse(detail.data).id}
              contentHash={entity.contentHash}
              disabled={blocked}
              onRemoved={onRemoved}
            />
          ) : null}
          {others.length > 0 && (
            <dl aria-label="Also written in it">
              {others.map(({ at, name, value }) => (
                <div key={at.join()}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </details>
      </div>
    </>
  );
}

/** Whether its choices are open: a key pressed then opens nothing anew. */
function isChoosing(select: HTMLSelectElement) {
  try {
    return select.matches(":open");
  } catch {
    return false; // a browser that cannot say
  }
}

type Link = PlanItem["links"][number];
const isLink =
  ({ kind, target }: Link) =>
  (other: Link) =>
    other.kind === kind && other.target === target;
/** Against the record as it is now: someone else may have changed it since. */
function withLink(item: PlanItem, link: Link, selection?: SourceSelection) {
  if (item.links.some(isLink(link)))
    throw Error("It was connected with it elsewhere since.");
  return {
    ...item,
    links: [...item.links, link],
    ...(selection && {
      sourceSelections: { ...item.sourceSelections, [link.target]: selection },
    }),
  };
}
/** With another part of a design in the place of one that is gone. */
function withOther(
  item: PlanItem,
  old: string,
  next: string,
  seen: SourceSelection,
) {
  if (!item.links.some(({ target }) => target === old))
    throw Error("It was taken off elsewhere since.");
  const links = item.links.map((link) =>
    link.target === old ? { ...link, target: next } : link,
  );
  return {
    ...item,
    // Connected with both, it is so once.
    links: links.filter((link, i) => links.findIndex(isLink(link)) === i),
    sourceSelections: { ...item.sourceSelections, [next]: seen },
  };
}
/** Without a connection, and what was kept of a part of a design with it. */
function withoutLink(item: PlanItem, gone: Link) {
  if (!item.links.some(isLink(gone)))
    throw Error("It was taken off elsewhere since.");
  const links = item.links.filter((link) => !isLink(gone)(link));
  const { [gone.target]: selection, ...sourceSelections } =
    item.sourceSelections ?? {};
  return selection && !links.some(({ target }) => target === gone.target)
    ? { ...item, links, sourceSelections }
    : { ...item, links };
}

/** Where its code stands on the page. */
const codeHeading = "#record-code-links";

const textOf = (data: Record<string, unknown>, field: string) =>
  typeof data[field] === "string" ? data[field] : "";

/** Said of what was chosen and refused. */
const notKept = (
  { field, value }: { field: ChosenField; value: string },
  kind: string,
) =>
  field === "status"
    ? `“${shownItemState(value, kind).word}” was not kept.`
    : field === "kind"
      ? `“${value.replaceAll("-", " ")}” was not kept.`
      : field === "parent"
        ? "What it is part of was not changed."
        : field === "evidenceRevision"
          ? "What its evidence is about was not changed."
          : "How its parts count was not changed.";

const Marked = ({ state }: { state: ShownState }) => (
  <StateMark state={state}>
    <span className="sr-only">{state.word}</span>
  </StateMark>
);

/** Nothing says why but that question. */
const isAllTold = (
  { value }: ReturnType<typeof useWhy>,
  question: string | undefined,
) =>
  !!question &&
  value?.reasons.length === 0 &&
  value.undecided.every(({ id }) => id === question);
