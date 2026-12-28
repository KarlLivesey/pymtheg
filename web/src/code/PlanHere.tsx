// SPDX-License-Identifier: MIT
// To plan something where one is in the code, in one line: what it is called,
// and Enter. What it is for, when it is done and what it goes with is said on
// the record itself, which opens beside the code then.
import { useId, useRef, useState } from "react";
import type { PlanItem } from "../../../src/architecture/schema";
import { api, ApiError } from "../api";
import { draftsIn } from "../drafts";
import { useOneAction } from "../OneAction";
import {
  asAnother,
  leftOf,
  wasAddedAlready,
  type SentDraft,
} from "../plan/sent-draft";
import { SaveButton } from "../SaveButton";
import { isComposing } from "../search-keys";

/** What can be planned in a place of the code: what will be code there. All
 * else is added in Plan, and would be seen nowhere here. */
const kinds: readonly (readonly [PlanItem["kind"], string])[] = [
  ["component", "A part of the system"],
  ["module", "A module"],
  ["function", "A function"],
  ["method", "A method"],
  ["type", "A type"],
  ["interface", "An interface"],
  ["field", "A field"],
  ["constant", "A constant"],
];
interface Draft extends SentDraft {
  kind: PlanItem["kind"];
}
/** By the place it is planned in. */
const drafts = draftsIn<Draft>("plan-here");

export function PlanHere({
  group,
  isFile,
  parent,
  onPlanned,
}: {
  /** Where it is planned: the folder or file one looks at. */
  group: string;
  /** It is a file: a function is meant more often than a part. */
  isFile: boolean;
  /** The planned record whose parts are shown, when planning inside one. */
  parent?: { item: string; title: string } | undefined;
  /** It was added; `isLast` where nothing else is being written here. */
  onPlanned: (item: string, isLast: boolean) => void;
}) {
  const action = useOneAction();
  const place = parent ? `plan:${parent.item}` : group;
  const draft = drafts.useDraft(place);
  // A new one until it has words.
  const [blank, setBlank] = useState(() =>
    newDraft(isFile || parent ? "function" : "component"),
  );
  const now = draft ?? blank;
  const [isSaving, setSaving] = useState(false),
    [trouble, setTrouble] = useState("");
  const id = useId();
  const opener = useRef<HTMLElement>(null),
    field = useRef<HTMLInputElement>(null);
  const title = now.words.trim();
  const write = (change: Partial<Draft>) => {
    setTrouble("");
    const next = { ...now, ...change };
    // Without words nothing is kept: what was chosen holds all the same.
    setBlank({ ...next, words: "" });
    drafts.keep(place, next);
  };
  async function add() {
    if (!title || isSaving) return;
    setSaving(true);
    setTrouble("");
    // Kept as sent before it is: whatever becomes of this page, the next try
    // asks what became of it.
    drafts.keep(place, { ...now, wasSent: true });
    try {
      const answer = (await api("code-graph/plan-here", {
        title,
        kind: now.kind,
        group,
        ...(group ? { path: group } : {}),
        ...(parent ? { parent: parent.item } : {}),
        once: { key: now.key, again: !!now.wasSent },
      })) as { item: string; title: string } | { notKnown: true };
      if ("notKnown" in answer) {
        drafts.keep(place, asAnother(now));
        setTrouble(
          "It was sent before, and Studio does not know whether it was added. Look for it above; Enter adds it now.",
        );
        return;
      }
      const { item, title: added } = answer;
      const draft = drafts.now(place),
        isOurs = draft?.key === now.key,
        left = isOurs ? leftOf(draft, added) : draft;
      if (isOurs && left) {
        drafts.keep(place, left);
        setTrouble(wasAddedAlready(added, item));
      } else if (isOurs) {
        drafts.drop(place, draft);
        setBlank(newDraft(now.kind));
      }
      onPlanned(item, !left);
    } catch (error) {
      const isRefused = error instanceof ApiError && error.status < 500;
      // Then there is nothing to ask about, unless an earlier try is open.
      if (isRefused && !now.wasSent) drafts.keep(place, now);
      const reason = error instanceof Error ? error.message : String(error);
      setTrouble(
        isRefused
          ? `Not added: ${reason}`
          : `Not known whether it was added: ${reason} Enter asks again, and does not add it twice.`,
      );
    } finally {
      setSaving(false);
      // The button that was pressed was off while it was saved.
      if (document.activeElement === document.body) field.current?.focus();
    }
  }
  return (
    <details
      className="code-graph-plan-form"
      onToggle={(event) =>
        event.currentTarget.open ? action.claim() : action.release()
      }
      onKeyDown={(event) => {
        if (event.key !== "Escape" || isComposing(event)) return;
        const form = event.currentTarget;
        if (!form.open) return;
        // What was written stays for when it is opened again.
        event.preventDefault();
        event.stopPropagation();
        form.open = false;
        opener.current?.focus();
      }}
    >
      <summary ref={opener}>Plan something here</summary>
      <form
        className="plan-here"
        aria-describedby={id}
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <input
          ref={field}
          aria-label="Name"
          placeholder="What is missing here?"
          maxLength={240}
          readOnly={isSaving}
          value={now.words}
          onChange={({ target }) => write({ words: target.value })}
        />
        <select
          aria-label="Kind"
          disabled={isSaving}
          value={now.kind}
          onChange={({ target }) =>
            write({ kind: target.value as PlanItem["kind"] })
          }
        >
          {kinds.map(([kind, words]) => (
            <option key={kind} value={kind}>
              {words}
            </option>
          ))}
        </select>
        <SaveButton
          type="submit"
          look={action.primary ? "primary" : "secondary"}
          disabled={isSaving || !title}
        >
          {isSaving ? "Adding…" : "Add to the plan"}
        </SaveButton>
        <p id={id} className="muted">
          {parent
            ? `It becomes a part of ${parent.title}`
            : `It goes into ${group || "the project"}`}
          , in the open version. What it is for is said next.
        </p>
        {trouble && <p role="alert">{trouble}</p>}
      </form>
    </details>
  );
}
const newDraft = (kind: Draft["kind"]): Draft => ({
  words: "",
  kind,
  key: crypto.randomUUID(),
});
