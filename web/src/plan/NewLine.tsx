// SPDX-License-Identifier: MIT
// A new record in one line: what it is called, and Enter. All else is said on
// its own page, or by an agent that asks. The line stays for the next one.
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { newPlanItem } from "../../../src/architecture/planning";
import {
  planItemSchema,
  type PlanItem,
} from "../../../src/architecture/schema";
import { versionName } from "../../../src/shared/project-sentence";
import { api, ApiError } from "../api";
import { recordId, shownRecordId } from "../display";
import { useSavingWaits } from "../SaveButton";
import { isComposing } from "../search-keys";
import { Button } from "../ui/Button";
import { StateMark } from "../ui/StateMark";
import { shownItemState } from "../ui/state";
import { tellDone } from "../ui/undo";
import {
  endNewDraft,
  keepNewDraft,
  newKinds,
  refusedNewDraft,
  renewNewDraft,
  settleNewDraft,
  turnNewDrafts,
  useNewDraft,
  type NewDraft,
} from "./new-draft";
import { useLooksLike } from "./useLooksLike";
import { useWhereNew } from "./useWhereNew";
import "./new-line.css";

const most = 240;

/** What the server says of a record that was added. */
interface Added {
  record: string;
  title: string;
  contentHash: string;
}
/** The records told of: two answers can come for one, where it was sent again
 * while it was being saved. */
const toldOf = new Set<string>();
const isFirstToTell = (key: string) => !toldOf.has(key) && !!toldOf.add(key);

export function NewLine({
  revision,
  beside,
  round,
  onAdded,
  onOpen,
  onForm,
  onClose,
}: {
  /** What the plan is now; none before the first save. */
  revision: string;
  /** The record that was open as it was begun: it goes to its group. */
  beside: string | undefined;
  round: number;
  onAdded: (id: string) => void;
  onOpen: (id: string) => void;
  /** All that can be said of it, in the form. */
  onForm: (item: PlanItem) => void;
  onClose: () => void;
}) {
  const where = useWhereNew(revision, beside, round);
  const { version, groups } = where;
  const draft = useNewDraft();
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
  const group = now.group ?? where.group;
  const [isSaving, setSaving] = useState(false),
    [isWaiting, setWaiting] = useState(false),
    [trouble, setTrouble] = useState("");
  const waits = useSavingWaits();
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);
  const id = useId();
  const alike = useLooksLike(now.words);
  const title = now.words.trim();
  const write = (change: Partial<NewDraft>) => {
    setTrouble("");
    setWaiting(false);
    // Without words there is no draft: what was chosen holds all the same.
    const next = { ...now, ...change };
    setLast({
      kind: next.kind,
      group: next.group,
      isPlanned: next.isPlanned,
    });
    keepNewDraft(next);
  };
  const isPlaceKnown =
    !now.isPlanned ||
    version === null ||
    (version !== undefined && group !== undefined);
  /** Adds it, once it is known where it goes. */
  function add() {
    if (!title || isSaving || waits) return;
    setTrouble("");
    if (!isPlaceKnown && where.error) where.retry();
    setWaiting(true);
  }
  const placeError = isPlaceKnown ? "" : where.error;
  const isDue = isWaiting && isPlaceKnown && !isSaving;
  async function save() {
    setWaiting(false);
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
          ...planItemSchema
            .omit({ id: true })
            .parse({ ...blank, kind: now.kind, title }),
        },
        label: `Add: ${title}`.slice(0, 150),
        ...(now.isPlanned
          ? { into: { version: version?.id ?? null, group: group?.trim() } }
          : {}),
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
      const { record, title: added, contentHash: expectedHash } = answer;
      const isOther = settleNewDraft(now.key, added);
      if (isOther)
        setTrouble(
          `“${added}” was added already, as ${shownRecordId(record)}. Enter adds this one, too.`,
        );
      if (!isFirstToTell(now.key)) return;
      const at = field.current;
      tellDone({
        text: `Added ${shownRecordId(record)} ${added}`,
        undo: async () => {
          await api("plan-versions/remove-record", {
            item: recordId(record),
            expectedHash,
          });
        },
        here: () => !!at?.getClientRects().length,
        focus: () => at?.focus(),
      });
      onAdded(record.startsWith("plan:") ? record : `plan:${record}`);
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
        onClose();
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
          {version && now.isPlanned && (
            <label>
              in{" "}
              <input
                aria-label="Group"
                list={`${id}-groups`}
                placeholder={group === undefined ? "…" : "no group"}
                maxLength={120}
                value={group ?? ""}
                onChange={({ target }) => write({ group: target.value })}
              />
            </label>
          )}
          {version && (
            <select
              aria-label="Version"
              value={now.isPlanned ? "open" : ""}
              onChange={({ target }) => write({ isPlanned: !!target.value })}
            >
              <option value="open">{versionName(version)}</option>
              <option value="">No version yet</option>
            </select>
          )}
          <button
            type="button"
            className="text-link"
            onClick={() => {
              // They go along, and are the form's from there.
              endNewDraft(now.key);
              onForm({
                ...newPlanItem(""),
                kind: now.kind,
                title: now.words,
              });
            }}
          >
            All fields
          </button>
        </div>
        <datalist id={`${id}-groups`}>
          {groups.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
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
                setWaiting(false);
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
          onClick={add}
        >
          {isAdding ? "Adding…" : "Add"}
        </Button>
        <Button onClick={onClose}>Close</Button>
      </div>
    </section>
  );
}
