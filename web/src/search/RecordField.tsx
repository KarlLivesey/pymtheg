// SPDX-License-Identifier: MIT
// A field to find one record of the plan in, where it is needed: with the lines
// and the keys of the search over everything. Before anything is typed it shows
// those that are likely.
import {
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
} from "react";
import { maxSearchLength } from "../../../src/shared/search-match";
import { IsYoursHere } from "../plan/is-yours";
import { isComposing, pageStep } from "../search-keys";
import { IconButton } from "../ui/IconButton";
import { FoundLine } from "./FoundLine";
import { commandRow, type FoundRow } from "./found-rows";
import { useFoundList } from "./useFoundList";
import "./record-field.css";

const retry = "Try again";
/** Records to begin with, under what they have in common. */
export type Likely = readonly (readonly [
  title: string,
  rows: readonly FoundRow[],
])[];

export function RecordField({
  label,
  likely,
  hint = "",
  without,
  notInVersion,
  round,
  onPick,
  onLeave,
}: {
  /** What it is looked for, for who does not see where the field stands. */
  label: string;
  likely: Likely;
  /** Said below them, before anything is typed. */
  hint?: string;
  /** The records that are not to be chosen, by their IDs. */
  without: readonly string[];
  /** Nor are those that this version of the plan has already. */
  notInVersion?: string;
  /** Another number whenever the plan may be another: what was found is asked
   * for again. */
  round: string;
  onPick: (id: string, name: string) => void;
  onLeave: () => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null),
    chosenRow = useRef<HTMLDivElement>(null);
  const isYours = useContext(IsYoursHere);
  const { typed, list, failed, slow, standsSaid, type, again, choose } =
    useFoundList({
      here: "",
      kind: "records",
      notInVersion,
      own: [],
      start: () => [],
      lead: (_, __, ___, silent) =>
        silent.length ? [commandRow(retry, () => {})] : [],
      // Enter takes only what stands here chosen, never what is still to come.
      onOpen: () => {},
    });
  const { words, waiting } = list;
  // Those of a design are no records of the plan.
  const canBe = ({ key, leads }: FoundRow) =>
    leads ||
    (key.startsWith("record plan:") &&
      !without.some((one) => key === `record ${one}`));
  // One list, for the eye and for the keys, worked out from what is so now.
  const groups = (words.length ? [["", list.rows] as const] : likely).map(
    ([title, rows]) => [title, rows.filter(canBe)] as const,
  );
  const rows = groups.flatMap(([, some]) => some);
  // The best that was found may be none to choose here: then the next is.
  const isChosen = ({ key }: FoundRow) => key === list.chosen;
  const chosen =
      rows.find(isChosen) ??
      (list.chosen !== null && !list.isOwn ? rows[0] : undefined),
    at = chosen ? rows.indexOf(chosen) : -1;
  const goTo = (row: FoundRow | undefined) => row && choose(row.key);
  const goBy = (steps: number, round = false) => {
    const last = rows.length - 1,
      to = at < 0 ? (steps > 0 ? 0 : last) : at + steps;
    goTo(
      rows[
        round && at >= 0
          ? (to + rows.length) % rows.length
          : Math.min(last, Math.max(0, to))
      ],
    );
  };
  const take = (row: FoundRow | undefined) => {
    if (row?.leads) again();
    else if (row) onPick(row.key.slice("record ".length), row.name);
  };
  const askAgain = useEffectEvent(() => {
    if (words.length) again();
  });
  useEffect(() => askAgain(), [round]);
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    // It can open below the edge; in sight already, nothing moves.
    input.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const chosenKey = chosen?.key;
  useEffect(() => {
    chosenRow.current?.scrollIntoView({ block: "nearest" });
  }, [chosenKey]);
  function press(event: KeyboardEvent) {
    if (isComposing(event) || event.altKey || event.ctrlKey || event.metaKey)
      return;
    const does: Record<string, () => void> = {
      ArrowDown: () => goBy(1, true),
      ArrowUp: () => goBy(-1, true),
      PageDown: () => goBy(pageStep),
      PageUp: () => goBy(-pageStep),
      Enter: () => {
        if (!event.repeat) take(chosen);
      },
      Escape: onLeave,
    };
    if (!does[event.key]) return;
    does[event.key]!();
    event.preventDefault();
    event.stopPropagation();
  }
  const line = (row: FoundRow) => (
    <FoundLine
      key={row.key}
      id={`${id}-${rows.indexOf(row)}`}
      row={row}
      words={words}
      isYours={isYours}
      chosen={row === chosen}
      line={row === chosen ? chosenRow : undefined}
      onPoint={() => {
        if (row !== chosen) goTo(row);
      }}
      onPick={() => take(row)}
    />
  );
  const said = !words.length
    ? hint
    : waiting.length
      ? slow
        ? "Still looking…"
        : ""
      : failed.length
        ? "The plan did not answer."
        : rows.length
          ? standsSaid
          : `No record ${notInVersion === undefined ? "" : `outside ${notInVersion} `}is called “${typed.query.trim()}”.`;
  return (
    <div
      className="record-field"
      onMouseDown={(event) => {
        // The focus stays in the field.
        if (event.target !== input.current) event.preventDefault();
      }}
    >
      <div>
        <input
          ref={input}
          className="text-input"
          role="combobox"
          aria-label={label}
          aria-autocomplete="list"
          aria-expanded={rows.length > 0}
          aria-controls={rows.length ? id : undefined}
          aria-activedescendant={at < 0 ? undefined : `${id}-${at}`}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="go"
          maxLength={maxSearchLength}
          placeholder="Name or ID of a record"
          value={typed.query}
          onChange={(event) =>
            type({ query: event.target.value, only: "records" })
          }
          onKeyDown={press}
        />
        <IconButton label="Leave it as it is" onClick={onLeave}>
          ×
        </IconButton>
      </div>
      {rows.length > 0 && (
        <div id={id} role="listbox" aria-label="Found">
          {groups.map(([title, some]) =>
            !title ? (
              some.map(line)
            ) : some.length ? (
              <div key={title} role="group" aria-label={title}>
                <div className="search-group" aria-hidden="true">
                  {title}
                </div>
                {some.map(line)}
              </div>
            ) : null,
          )}
        </div>
      )}
      <p role="status" className="muted">
        {said}
      </p>
    </div>
  );
}
