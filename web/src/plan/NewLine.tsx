// SPDX-License-Identifier: MIT
// A new record in one line: what it is called, and Enter. All else is said on
// its own page, or by an agent that asks. The line stays for the next one.
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { newPlanItem } from "../../../src/architecture/planning";
import {
  planItemSchema,
  type PlanItem,
} from "../../../src/architecture/schema";
import { api, ApiError } from "../api";
import { recordId, shownRecordId } from "../display";
import { useSavingWaits } from "../SaveButton";
import { isComposing } from "../search-keys";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { StateMark } from "../ui/StateMark";
import { shownItemState } from "../ui/state";
import { tellDone } from "../ui/undo";
import {
  keepNewDraft,
  leaveNewDraft,
  newKinds,
  refusedNewDraft,
  renewNewDraft,
  settleNewDraft,
  turnNewDrafts,
  useNewDraft,
  type NewDraft,
} from "./new-draft";
import { wasAddedAlready } from "./sent-draft";
import { beginEdit, editOf } from "./edit-drafts";
import { useLooksLike } from "./useLooksLike";
import { intoOf, useWhereNew } from "./useWhereNew";
import { WhereNewGoes } from "./WhereNewGoes";
import "./new-line.css";

const most = 240;

/** What the server says of a record that was added. */
interface Added {
  record: string;
  title: string;
  contentHash: string;
  entry: string | null;
}
/** The records told of: two answers can come for one, where it was sent again
 * while it was being saved. */
const toldOf = new Set<string>();
const isFirstToTell = (key: string) => !toldOf.has(key) && !!toldOf.add(key);

export function NewLine({
  revision,
  beside: besideIt,
  asked,
  round,
  onAdd,
  onAdded,
  onOpen,
  onClose,
}: {
  /** What the plan is now; none before the first save. */
  revision: string;
  /** The record that was open as it was begun: it goes to its group. */
  beside: string | undefined;
  /** Another each time it is asked for, also while it is open. */
  asked: object;
  round: number;
  /** Someone has pressed to add it; the answer comes later. */
  onAdd: () => void;
  /** `goesOn`: one goes on writing on its own page. */
  onAdded: (id: string, goesOn: boolean) => void;
  onOpen: (id: string) => void;
  onClose: () => void;
}) {
  const draft = useNewDraft();
  const beside = draft?.isBack ? draft.beside : besideIt;
  const where = useWhereNew(revision, beside, round);
  const [last, setLast] =
    useState<Pick<NewDraft, "kind" | "group" | "isPlanned">>();
  // A new one until it has words.
  const [key, setKey] = useState(() => crypto.randomUUID() as string);
  const now: NewDraft = draft ?? {
    words: "",
    kind: "requirement",
    isPlanned: true,
    ...last,
    key,
  };
  const into = intoOf(where, now);
  const [isSaving, setSaving] = useState(false),
    [waitingFor, setWaitingFor] = useState(""),
    [trouble, setTrouble] = useState("");
  // Another draft can come into the line meanwhile: Enter was not for that one.
  const isWaiting = waitingFor === now.key;
  const waits = useSavingWaits();
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), [asked]);
  const id = useId();
  const goOn = useRef(false);
  const alike = useLooksLike(now.words);
  const title = now.words.trim();
  const write = (change: Partial<NewDraft>) => {
    setTrouble("");
    setWaitingFor("");
    // Without words there is no draft: what was chosen holds all the same.
    const next = { ...now, beside, ...change };
    setLast({
      kind: next.kind,
      group: next.group,
      isPlanned: next.isPlanned,
    });
    keepNewDraft(next);
  };
  function close() {
    leaveNewDraft();
    onClose();
  }
  const isPlaceKnown = into !== undefined;
  /** Adds it, once it is known where it goes. */
  function add(goesOn = false) {
    if (!title || isSaving || waits) return;
    goOn.current = goesOn;
    setTrouble("");
    if (!isPlaceKnown && where.error) where.retry();
    setWaitingFor(now.key);
    onAdd();
  }
  const placeError = isPlaceKnown ? "" : where.error;
  const isDue = isWaiting && isPlaceKnown && !isSaving;
  async function save() {
    setWaitingFor("");
    setSaving(true);
    // Kept as sent before it is: whatever becomes of this page, the next try
    // asks what became of it.
    keepNewDraft({ ...now, wasSent: true });
    try {
      // The server gives it one.
      const { id: noId, ...blank } = newPlanItem("");
      const answer = (await api("architecture/plan", {
        revision,
        item: {
          id: noId,
          ...planItemSchema.omit({ id: true }).parse({
            ...blank,
            kind: now.kind,
            title,
            ...(now.parent && { parent: now.parent.id }),
            ...(now.changes && {
              owner: now.changes.owner,
              originRevision: now.changes.revision,
              links: [{ kind: "depends-on", target: now.changes.id }],
            }),
          }),
        },
        label: `Add: ${title}`.slice(0, 150),
        ...into,
        once: { key: now.key, again: !!now.wasSent },
        answer: "saved",
      })) as Added | { notKnown: true };
      if ("notKnown" in answer) {
        renewNewDraft(now.key);
        setTrouble(
          "It was sent before, and Studio does not know whether it was added. Look for it in the list; Enter adds it now.",
        );
        return;
      }
      setKey(crypto.randomUUID());
      const {
        record,
        title: added,
        contentHash: expectedHash,
        entry: expectedEntry,
      } = answer;
      const isOther = settleNewDraft(now.key, added);
      if (isOther) setTrouble(wasAddedAlready(added, shownRecordId(record)));
      if (!isFirstToTell(now.key)) return;
      const at = field.current;
      tellDone({
        text: `Added ${shownRecordId(record)} ${added}`,
        undo: async () => {
          await api("plan-versions/remove-record", {
            item: recordId(record),
            expectedHash,
            expectedEntry,
          });
        },
        here: () => !!at?.getClientRects().length,
        focus: () => at?.focus(),
      });
      const plan = `plan:${recordId(record)}`;
      // Words that stay in the line come first.
      const goesOn = goOn.current && !isOther;
      if (goesOn) beginEdit(editOf(plan, "detail"), "");
      onAdded(plan, goesOn);
    } catch (error) {
      const isRefused = error instanceof ApiError && error.status < 500;
      // Then there is nothing to ask about, unless an earlier try is open.
      if (isRefused && !now.wasSent) refusedNewDraft(now.key);
      const reason = error instanceof Error ? error.message : String(error);
      setTrouble(
        isRefused
          ? `Not added: ${reason}`
          : `Not known whether it was added: ${reason} Enter asks again, and does not add it twice.`,
      );
    } finally {
      setSaving(false);
      field.current?.focus();
    }
  }
  const send = useEffectEvent(() => void save());
  useEffect(() => {
    if (!isDue) return;
    let live = true;
    void Promise.resolve().then(() => live && send());
    return () => {
      live = false;
    };
  }, [isDue]);
  const isAdding = isSaving || (isWaiting && !placeError);
  const others = now.others ?? [];
  return (
    <section
      className="new-line"
      aria-label="New record"
      aria-busy={isAdding}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || isSaving) return;
        // What was written stays for when it is opened again.
        event.stopPropagation();
        close();
      }}
    >
      <StateMark state={shownItemState("planned", now.kind)}>{""}</StateMark>
      <div className="new-line-words">
        <label htmlFor={id} className="sr-only">
          What it is called
        </label>
        <textarea
          id={id}
          ref={field}
          rows={1}
          maxLength={most}
          placeholder="What should it do?"
          value={now.words}
          readOnly={isSaving}
          onChange={({ target }) =>
            write({ words: target.value.replace(/\s*\n\s*/g, " ") })
          }
          onKeyDown={(event) => {
            if (event.key !== "Enter" || isComposing(event)) return;
            event.preventDefault();
            add();
          }}
        />
        <div className="new-line-facts">
          <select
            aria-label="Kind"
            value={now.kind}
            onChange={({ target }) =>
              write({ kind: target.value as PlanItem["kind"] })
            }
          >
            {newKinds.map(([kind, words]) => (
              <option key={kind} value={kind}>
                {words}
              </option>
            ))}
          </select>
          {now.parent && (
            <Belongs
              words="part of"
              name={now.parent.name}
              onOff={() => write({ parent: undefined })}
            />
          )}
          {now.changes && (
            <Belongs
              words="changes"
              name={now.changes.name}
              onOff={() => write({ changes: undefined })}
            />
          )}
          <WhereNewGoes where={where} place={now} onChange={write} />
        </div>
        {(trouble || (isWaiting && placeError)) && (
          <p role="alert">
            {trouble ||
              `Not added: where it goes could not be read. ${placeError} Enter tries again.`}
          </p>
        )}
        {others.length > 0 && (
          <p className="new-line-others">
            Begun before:{" "}
            <button
              type="button"
              className="text-link"
              disabled={isAdding}
              onClick={() => {
                // An Enter was for the words that stood there.
                setWaitingFor("");
                turnNewDrafts();
                field.current?.focus();
              }}
            >
              {others[0]!.words}
            </button>
            {others.length > 1 && ` and ${others.length - 1} more`}
          </p>
        )}
        {alike.length > 0 && (
          <div className="new-line-alike">
            <p id={`${id}-alike`}>Looks like</p>
            <ul aria-labelledby={`${id}-alike`}>
              {alike.map((one) => (
                <li key={one.id}>
                  <button
                    type="button"
                    className="text-link opens"
                    onClick={() => onOpen(one.id)}
                  >
                    {one.name}
                  </button>{" "}
                  <small>there already, {shownRecordId(one.id)}</small>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="new-line-actions">
        <Button
          look={title ? "primary" : "secondary"}
          reason={
            isAdding
              ? "Adding…"
              : (waits ?? (title ? undefined : "Say what it is called"))
          }
          title="Enter"
          onClick={() => add()}
        >
          {isAdding ? "Adding…" : "Add"}
        </Button>
        {/* It stays in its place while it is added: a second press of a double
            click meets it, and not what would stand there. */}
        {title && (
          <Button
            reason={isAdding ? "Adding…" : waits}
            title="Adds it and opens its page"
            onClick={() => add(true)}
          >
            Add and go on
          </Button>
        )}
        <Button
          onClick={(event) => {
            // The second press of a double click was not meant for this.
            if (event.detail < 2) close();
          }}
        >
          Close
        </Button>
      </div>
    </section>
  );
}

/** What it belongs to already, as it was asked for there. */
const Belongs = ({
  words,
  name,
  onOff,
}: {
  words: string;
  name: string;
  onOff: () => void;
}) => (
  <span className="new-line-belongs">
    {words} <strong>{name}</strong>
    <IconButton label={`Not: ${words} ${name}`} onClick={onOff}>
      ×
    </IconButton>
  </span>
);
