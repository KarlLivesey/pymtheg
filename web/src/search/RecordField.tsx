// SPDX-License-Identifier: MIT
// A field to find one record of the plan in, where it is needed: with the lines
// and the keys of the search over everything. Before anything is typed it shows
// those that are likely.
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { maxSearchLength } from "../../../src/shared/search-match";
import { isComposing, pageStep } from "../search-keys";
import { IconButton } from "../ui/IconButton";
import { FoundLine } from "./FoundLine";
import { commandRow, type FoundRow } from "./found-rows";
import { useFoundList } from "./useFoundList";
import "./record-field.css";

const retry = "Try again";

export function RecordField({
  label,
  likely,
  without,
  round,
  onPick,
  onLeave,
}: {
  /** What it is looked for, for who does not see where the field stands. */
  label: string;
  /** Those to begin with, under what they have in common. */
  likely: readonly (readonly [title: string, rows: readonly FoundRow[]])[];
  /** The records that are not to be chosen, by their IDs. */
  without: readonly string[];
  /** Another number whenever the plan may be another: what was found is asked
   * for again. */
  round: string;
  onPick: (id: string) => void;
  onLeave: () => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null),
    chosenRow = useRef<HTMLDivElement>(null);
  const { typed, list, failed, slow, type, again } = useFoundList({
    here: "",
    kind: "records",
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
  /** The line somebody went to since they typed. While there is none the best
   * one found is chosen, once the answer to what stands in the field is there:
   * the lines of the one before stay meanwhile, and none of them is meant. Of
   * those that are only likely none is chosen either. */
  const [wanted, setWanted] = useState<string>();
  const isAnswered = words.length > 0 && !waiting.length,
    best = rows.find(({ key }) => key === list.chosen) ?? rows[0],
    key = wanted ?? (isAnswered ? best?.key : undefined),
    at = rows.findIndex((row) => row.key === key),
    chosen = rows[at];
  const goTo = (row: FoundRow | undefined) => row && setWanted(row.key);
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
    else if (row) onPick(row.key.slice("record ".length));
  };
  const askAgain = useEffectEvent(() => {
    if (words.length) again();
  });
  useEffect(() => askAgain(), [round]);
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), []);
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
      chosen={row === chosen}
      line={row === chosen ? chosenRow : undefined}
      onPoint={() => {
        if (row !== chosen) goTo(row);
      }}
      onPick={() => take(row)}
    />
  );
  const said =
    words.length && !waiting.length
      ? failed.length
        ? "The plan did not answer."
        : rows.length
          ? ""
          : `No record is called “${typed.query.trim()}”.`
      : slow && waiting.length
        ? "Still looking…"
        : "";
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
          onChange={(event) => {
            setWanted(undefined);
            type({ query: event.target.value, only: "records" });
          }}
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
