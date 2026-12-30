// SPDX-License-Identifier: MIT
// A field to find one record of the plan in, where it is needed: with the lines
// and the keys of the search over everything. Before anything is typed it shows
// those that are likely.
import {
  useEffect,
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
  onPick,
  onLeave,
}: {
  /** What it is looked for, for who does not see where the field stands. */
  label: string;
  /** Those to begin with, under what they have in common. */
  likely: readonly (readonly [title: string, rows: readonly FoundRow[]])[];
  /** The records that are not to be chosen, by their IDs. */
  without: readonly string[];
  onPick: (id: string, name: string) => void;
  onLeave: () => void;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null),
    chosenRow = useRef<HTMLDivElement>(null);
  const known = likely.map(
    ([title, rows]) =>
      [title, rows.filter(({ key }) => !isWithout(key))] as const,
  );
  function isWithout(key: string) {
    return without.some((one) => key === `record ${one}`);
  }
  const { typed, list, failed, slow, type, again, move, choose, enter } =
    useFoundList({
      here: "",
      kind: "records",
      // Those of a design are no records of the plan.
      leavesOut: ({ key }) => !key.startsWith("record plan:") || isWithout(key),
      own: [],
      start: () => known.flatMap(([, rows]) => rows),
      lead: (_, __, ___, silent) =>
        silent.length ? [commandRow(retry, () => {})] : [],
      onOpen: (row) =>
        row.leads ? again() : onPick(row.key.slice("record ".length), row.name),
    });
  const { rows, words, waiting } = list;
  // Of those that are only likely none is chosen until somebody goes to it: the
  // Enter that opened the field links nothing.
  const [isAmongLikely, setAmongLikely] = useState(false);
  const chosen = words.length || isAmongLikely ? list.chosen : null,
    at = rows.findIndex(({ key }) => key === chosen);
  const goBy = (steps: number, round?: boolean) => {
    if (chosen !== null) return move(steps, round);
    const first = steps > 0 ? rows[0] : rows.at(-1);
    if (!first) return;
    setAmongLikely(true);
    choose(first.key);
  };
  useLayoutEffect(() => input.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    chosenRow.current?.scrollIntoView({ block: "nearest" });
  }, [chosen]);
  function key(event: KeyboardEvent) {
    if (isComposing(event) || event.altKey || event.ctrlKey || event.metaKey)
      return;
    const does: Record<string, () => void> = {
      ArrowDown: () => goBy(1, true),
      ArrowUp: () => goBy(-1, true),
      PageDown: () => goBy(pageStep),
      PageUp: () => goBy(-pageStep),
      Enter: () => {
        if (!event.repeat && (words.length || chosen !== null)) enter();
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
      chosen={row.key === chosen}
      line={row.key === chosen ? chosenRow : undefined}
      onPoint={() => {
        if (row.key === chosen && list.still) return;
        setAmongLikely(true);
        choose(row.key);
      }}
      onPick={() => {
        choose(row.key);
        enter();
      }}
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
            setAmongLikely(false);
            type({ query: event.target.value, only: "records" });
          }}
          onKeyDown={key}
        />
        <IconButton label="Leave it as it is" onClick={onLeave}>
          ×
        </IconButton>
      </div>
      {rows.length > 0 && (
        <div id={id} role="listbox" aria-label="Found">
          {words.length
            ? rows.map(line)
            : known.map(
                ([title, some]) =>
                  some.length > 0 && (
                    <div key={title} role="group" aria-label={title}>
                      <div className="search-group" aria-hidden="true">
                        {title}
                      </div>
                      {rows.filter((row) => some.includes(row)).map(line)}
                    </div>
                  ),
              )}
        </div>
      )}
      <p role="status" className="muted">
        {said}
      </p>
    </div>
  );
}
