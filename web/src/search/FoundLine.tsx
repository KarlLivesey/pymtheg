// SPDX-License-Identifier: MIT
// A line of what a search found: its mark, what it is called, where it is and
// what it is, with the letters that were typed made stronger. Its styles are in
// search.css, which the search in the first row brings.
import { Fragment, type RefObject } from "react";
import { matchedLetters, matchPassage } from "../../../src/shared/search-match";
import { QuestionSign } from "../questions/QuestionSign";
import { signs } from "../Rail";
import type { IsYours } from "../plan/slates";
import { StateMark } from "../ui/StateMark";
import { howItStands } from "../ui/state";
import type { FoundRow } from "./found-rows";

const doing = (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path d="m6 4 4 4-4 4" />
  </svg>
);

/** One thing that was found. */
export function FoundLine({
  id,
  row,
  words,
  isYours,
  chosen,
  line,
  onPoint,
  onPick,
}: {
  id: string;
  row: FoundRow;
  words: readonly string[];
  /** Whether a question is one that whoever looks is to answer. */
  isYours?: IsYours | undefined;
  chosen: boolean;
  line: RefObject<HTMLDivElement | null> | undefined;
  onPoint: () => void;
  onPick: () => void;
}) {
  const { kind, stands, text, keys, word } = row,
    state = stands ? howItStands(stands, isYours) : row.state,
    path = row.where ?? row.path ?? "";
  // Of a long name the part that matches is shown.
  const name =
    row.name.length > 60 ? matchPassage(row.name, words, 200) : row.name;
  const where =
    state?.word ??
    (kind === "code" && !("id" in row) && path.endsWith("/" + row.name)
      ? path.slice(0, -row.name.length - 1)
      : path === row.name
        ? ""
        : path);
  return (
    <div
      id={id}
      ref={line}
      role="option"
      aria-selected={chosen}
      className="search-row"
      data-leads={row.leads}
      // Only a pointer that moves chooses, not a list that moves under it.
      onPointerMove={onPoint}
      onClick={onPick}
    >
      <span className="search-mark">
        {state ? (
          <StateMark state={state}>{""}</StateMark>
        ) : row.key === "why" ? (
          <QuestionSign look="answered" />
        ) : kind === "commands" ? (
          doing
        ) : (
          signs[kind === "records" ? "plan" : kind]
        )}
      </span>
      <span className="search-name">
        {row.id && (
          <code>
            <Marked text={row.id} words={words} />
          </code>
        )}
        <span title={name === row.name ? undefined : row.name}>
          <Marked text={name} words={words} />
          {text && (
            <small>
              <Marked text={text} words={words} />
            </small>
          )}
        </span>
      </span>
      <span className="search-where">
        {keys ? (
          <kbd>{keys}</kbd>
        ) : (
          <bdi>
            <Marked text={where} words={state ? [] : words} />
          </bdi>
        )}
      </span>
      <span className="search-word">{word}</span>
    </div>
  );
}

/** `text` with what was typed made stronger. */
function Marked({ text, words }: { text: string; words: readonly string[] }) {
  if (!words.length || !text) return text;
  const on = matchedLetters(text, words);
  const pieces: { text: string; on: number }[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = pieces.at(-1);
    if (last && last.on === on[i]) last.text += text[i];
    else pieces.push({ text: text[i]!, on: on[i]! });
  }
  return pieces.map((piece, i) =>
    piece.on ? (
      <mark key={i}>{piece.text}</mark>
    ) : (
      <Fragment key={i}>{piece.text}</Fragment>
    ),
  );
}
