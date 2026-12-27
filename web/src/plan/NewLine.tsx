// SPDX-License-Identifier: MIT
// A new record in one line: what it is called, and Enter. All else is said on
// its own page, or by an agent that asks. The line stays for the next one.
import { useEffect, useId, useRef, useState } from "react";
import { newPlanItem } from "../../../src/architecture/planning";
import {
  planItemSchema,
  type PlanItem,
} from "../../../src/architecture/schema";
import type { PlanList, RecordInVersion } from "../../../src/shared/plan-list";
import { versionName } from "../../../src/shared/project-sentence";
import { api, ApiError } from "../api";
import { recordId, shownRecordId } from "../display";
import { useRead } from "../home/useRead";
import { useSavingWaits } from "../SaveButton";
import { isComposing } from "../search-keys";
import { Button } from "../ui/Button";
import { StateMark } from "../ui/StateMark";
import { shownItemState } from "../ui/state";
import { tellDone } from "../ui/undo";
import {
  dropNewDraft,
  keepNewDraft,
  newKinds,
  useNewDraft,
  type NewDraft,
} from "./new-draft";
import { useLooksLike } from "./useLooksLike";
import "./new-line.css";

const most = 240;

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
  const plan = useRead<PlanList>(
    revision ? "architecture/plan-list?view=next&offset=0&limit=1" : null,
    round,
  ).value;
  const place = useRead<RecordInVersion>(
    beside
      ? `architecture/record-in-version?id=${encodeURIComponent(beside)}`
      : null,
    0,
    beside,
  ).value?.place;
  const draft = useNewDraft();
  const [last, setLast] = useState<Omit<NewDraft, "words">>();
  const now: NewDraft = draft ?? {
    words: "",
    kind: "requirement",
    isPlanned: true,
    ...last,
    group: last?.group ?? place?.group ?? "",
  };
  const version = plan?.version?.open ? plan.version : undefined;
  const groups = plan?.groups.map(([name]) => name).filter(Boolean) ?? [];
  const [isSaving, setSaving] = useState(false),
    [trouble, setTrouble] = useState("");
  const waits = useSavingWaits();
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);
  const id = useId();
  const alike = useLooksLike(now.words);
  const title = now.words.trim();
  const write = (change: Partial<NewDraft>) => {
    setTrouble("");
    // Without words there is no draft: what was chosen holds all the same.
    const next = { ...now, ...change };
    setLast({
      kind: next.kind,
      group: next.group,
      isPlanned: next.isPlanned,
    });
    keepNewDraft(next);
  };
  async function add() {
    if (!title || isSaving || waits) return;
    setSaving(true);
    setTrouble("");
    try {
      // The server gives it one.
      const { id: noId, ...blank } = newPlanItem("");
      const { record } = (await api("architecture/plan", {
        revision,
        item: {
          id: noId,
          ...planItemSchema
            .omit({ id: true })
            .parse({ ...blank, kind: now.kind, title }),
        },
        label: `Add: ${title}`.slice(0, 150),
        ...(version && now.isPlanned
          ? { into: { version: version.id, group: now.group.trim() } }
          : {}),
        answer: "saved",
      })) as { record: string };
      dropNewDraft(draft);
      const at = field.current;
      tellDone({
        text: `Added ${shownRecordId(record)} ${title}`,
        undo: async () => {
          await api("plan-versions/remove-record", {
            item: recordId(record),
          });
        },
        here: () => !!at?.getClientRects().length,
        focus: () => at?.focus(),
      });
      onAdded(record.startsWith("plan:") ? record : `plan:${record}`);
    } catch (error) {
      setTrouble(
        error instanceof ApiError || error instanceof Error
          ? error.message
          : String(error),
      );
    } finally {
      setSaving(false);
      field.current?.focus();
    }
  }
  return (
    <section
      className="new-line"
      aria-label="New record"
      aria-busy={isSaving}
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
            void add();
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
                placeholder="no group"
                maxLength={120}
                value={now.group}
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
              dropNewDraft(draft);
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
        {trouble && <p role="alert">Not added: {trouble}</p>}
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
            isSaving
              ? "Adding…"
              : (waits ?? (title ? undefined : "Say what it is called"))
          }
          title="Enter"
          onClick={() => void add()}
        >
          Add
        </Button>
        <Button onClick={onClose}>Close</Button>
      </div>
    </section>
  );
}
