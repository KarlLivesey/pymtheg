// SPDX-License-Identifier: MIT
// What is thought over under a question and stays on this machine: a person's
// notes and an agent's, with a field of their own. Nothing is shared from
// here: "Make public" puts the words into the field that all read.
import { useId, useRef, useState } from "react";
import type { QuestionPage } from "../../../src/studio/questions-protocol";
import { moment } from "../home/moment";
import { Button } from "../ui/Button";
import { withMod } from "../ui/keys";
import {
  dropAnswerDraft,
  keepAnswerDraft,
  useAnswerDraft,
} from "./answer-drafts";
import { useStaysInSight } from "./in-sight";
import { QuestionSign } from "./QuestionSign";
import { SaveTrouble } from "./SaveTrouble";
import { useQuestionSave } from "./useQuestionSave";
import "./only-here.css";

export type Note = NonNullable<QuestionPage["onlyHere"]>[number];

/** What is written in the notes' own field, kept apart from the answer's. */
const fieldOf = (question: string) => `only here ${question}`;

export function OnlyHere({
  detail,
  you,
  by,
  used,
  onChanged,
  onEarlier,
  onMakePublic,
}: {
  detail: QuestionPage;
  you: string | null;
  /** Who writes, where Git does not say; none before that is known: then there
   * is only to read. */
  by: { by?: string } | undefined;
  /** The notes whose words stand in the public field. */
  used: readonly string[];
  onChanged: () => void;
  onEarlier: () => void;
  /** None where nothing more is said to the question. */
  onMakePublic: ((note: Note) => void) | undefined;
}) {
  const { question, onlyHere = [], onlyHereTotal = 0 } = detail;
  const id = useId();
  const draft = useAnswerDraft(fieldOf(question)),
    words = draft?.words ?? "";
  const [isOpen, setOpen] = useState(false),
    [said, setSaid] = useState("");
  const heading = useRef<HTMLHeadingElement>(null),
    field = useRef<HTMLTextAreaElement>(null);
  const staysInSight = useStaysInSight(field, words);
  const { isSaving, trouble, send } = useQuestionSave(detail, draft, onChanged);
  const saving = isSaving ? "Saving…" : undefined;
  if (!onlyHere.length && !(isOpen || words) && !said)
    return by && onMakePublic ? (
      <button
        type="button"
        className="text-link think-over"
        onClick={() => setOpen(true)}
      >
        <QuestionSign look="here" />
        Think it over, only here
      </button>
    ) : null;
  const keep = (next: string, then: () => void) =>
    void send("draft", { question, words: next, ...by }, () => {
      then();
      onChanged();
    });
  const throwAway = (note: Note, words: string) =>
    void send<{ stillThere: string[] }>(
      "discard",
      { question, drafts: [note.id], ...by },
      ({ stillThere }) => {
        setSaid(
          stillThere.length
            ? "It could not be removed: its folder cannot be written."
            : words,
        );
        heading.current?.focus();
        onChanged();
      },
    );
  const write = () => {
    if (words.trim())
      keep(words.trim(), () => {
        dropAnswerDraft(fieldOf(question), draft);
        setSaid("Kept, only here.");
      });
  };
  const earlier = onlyHereTotal - onlyHere.length;
  return (
    <section className="only-here" aria-labelledby={id}>
      <h3 id={id} ref={heading} tabIndex={-1}>
        <QuestionSign look="here" />
        Only here{" "}
        <small>stays on this machine; agents that work here read it</small>
      </h3>
      {earlier > 0 && (
        <button type="button" className="text-link" onClick={onEarlier}>
          {earlier} earlier
        </button>
      )}
      {onlyHere.length > 0 && (
        <ol>
          {onlyHere.toReversed().map((note) => (
            <li key={note.id} data-stopped={note.wasBeingShared}>
              <p className="question-meta">
                <strong>{note.by.name === you ? "You" : note.by.name}</strong> ·{" "}
                <time dateTime={note.at}>{moment(note.at)}</time>
                {note.worktree &&
                  ` · only in worktree ${note.worktree}, and gone with it`}
              </p>
              {note.wasBeingShared && (
                <p>
                  <strong>This was being shared when it was stopped.</strong>{" "}
                  Look above whether it was said.
                </p>
              )}
              <p className="question-text">{note.words}</p>
              {by && (
                <div className="note-actions">
                  {note.wasBeingShared ? (
                    <>
                      <Button
                        bar
                        reason={saving}
                        onClick={() => throwAway(note, "Thrown away.")}
                      >
                        It was said: throw this away
                      </Button>
                      <Button
                        bar
                        reason={saving}
                        onClick={() =>
                          keep(note.words, () =>
                            throwAway(note, "It is a note again."),
                          )
                        }
                      >
                        It was not: make it a note again
                      </Button>
                    </>
                  ) : used.includes(note.id) ? (
                    <span>Its words stand in the field above.</span>
                  ) : (
                    <>
                      {onMakePublic && (
                        <button
                          type="button"
                          className="text-link"
                          onClick={() => onMakePublic(note)}
                        >
                          Make public…
                        </button>
                      )}
                      <button
                        type="button"
                        className="text-link"
                        disabled={isSaving}
                        onClick={() => throwAway(note, "Thrown away.")}
                      >
                        Throw away
                      </button>
                    </>
                  )}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
      <p role="status">{said}</p>
      <SaveTrouble trouble={trouble} />
      {by && (
        <>
          <textarea
            className="text-input"
            rows={2}
            maxLength={4000}
            aria-label="A note, only here"
            placeholder="Think it over…"
            autoFocus={isOpen && !words}
            value={words}
            readOnly={isSaving}
            ref={field}
            onFocus={staysInSight}
            onChange={(event) => {
              setSaid("");
              keepAnswerDraft(fieldOf(question), {
                as: "remark",
                seen: detail.turnsTotal,
                words: event.target.value,
              });
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey))
                return;
              event.preventDefault();
              write();
            }}
          />
          <div className="answer-actions">
            <span>It answers nothing: whose turn it is stays as it is.</span>
            <Button
              reason={saving ?? (words.trim() ? undefined : "Write first")}
              title={withMod("Enter")}
              onClick={write}
            >
              Keep here
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
