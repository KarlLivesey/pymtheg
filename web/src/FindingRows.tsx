// SPDX-License-Identifier: MIT
// The rows of a list of findings: what and where in two lines, one of them
// open in its place. The keys are its caller's (ui/useRowKeys.ts).
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  firstOf,
  type FindingGroup,
  type FindingPlace,
} from "../../src/reporting/finding-list";
import { basename } from "./app-helpers";

const firstGroups = 5,
  firstPlaces = 4,
  furtherOnes = 50;

const said = (isFault: boolean) => (isFault ? "Fault" : "Worth a look");
const count = (groups: readonly FindingGroup[]) =>
  groups.reduce((sum, { places }) => sum + places.length, 0);

export function FindingRows({
  label,
  groups,
  open,
  isOlder,
  file,
  onOpen,
  detail,
}: {
  label: string;
  groups: readonly FindingGroup[];
  /** The name of the open place. */
  open: string | null;
  isOlder: boolean;
  /** The one in the editor, which no row has to name. */
  file: string;
  onOpen: (name: string | null) => void;
  detail: (place: FindingPlace) => ReactNode;
}) {
  // How many of a part or a group are shown, once more were asked for.
  const [shown, setShown] = useState<Readonly<Record<string, number>>>({});
  const list = useRef<HTMLUListElement>(null);
  /** The first of those just asked for: the focus goes there, as the line that
   * was pressed may be gone. */
  const next = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (next.current === undefined) return;
    [...(list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])]
      .find((row) => row.dataset.row === next.current)
      ?.focus();
    next.current = undefined;
  }, [shown]);
  const isOpen = ({ name }: FindingPlace) => name === open;
  const more = (
    key: string,
    now: number,
    hidden: FindingPlace | undefined,
    words: string,
  ) => (
    <button
      type="button"
      className="finding-more"
      data-row=""
      onClick={() => {
        next.current = hidden?.name;
        setShown({ ...shown, [key]: now + furtherOnes });
      }}
    >
      {words}
    </button>
  );
  const where = (place: FindingPlace, spoken = false) => {
    const { line, column, isShared, finding } = place;
    const at =
      line === null
        ? "source not kept"
        : isShared
          ? spoken
            ? `line ${line}, column ${column}`
            : `line ${line}:${column}`
          : `line ${line}`;
    return finding.span.file === file
      ? at
      : `${basename(finding.span.file)}, ${at}`;
  };
  const pressed = (place: FindingPlace) => ({
    type: "button" as const,
    "data-row": place.name,
    "data-code": place.finding.code,
    "aria-expanded": isOpen(place),
    onClick: () => onOpen(isOpen(place) ? null : place.name),
  });
  const group = ({ isFault, title, places }: FindingGroup) => {
    const key = `${isFault} ${title}`;
    const sign = (
      <i
        className={`fault-sign ${isFault ? "fault" : "look"} ${isOlder ? "old" : ""}`}
        aria-hidden="true"
      />
    );
    const [only] = places;
    if (only && places.length === 1)
      return (
        <li
          key={key}
          className={`finding-group ${isOpen(only) ? "is-open" : ""}`}
        >
          <button className="finding-row" {...pressed(only)}>
            {sign}
            <strong>
              <span className="sr-only">{said(isFault)}: </span>
              {title}
            </strong>
            <span className="finding-where">
              {where(only)} · {only.words}
            </span>
          </button>
          {isOpen(only) && detail(only)}
        </li>
      );
    const most = shown[key] ?? firstPlaces;
    const first = firstOf(places, most, isOpen);
    const left = places.length - first.length;
    return (
      <li key={key} className="finding-group">
        <p className="finding-row">
          {sign}
          <strong>
            <span className="sr-only">{said(isFault)}: </span>
            {title}
          </strong>
        </p>
        <ul role="list">
          {first.map((place) => (
            <li key={place.name} className={isOpen(place) ? "is-open" : ""}>
              <button
                className="finding-place"
                aria-label={`${said(isFault)}: ${title}, ${where(place, true)}, ${place.words}`}
                {...pressed(place)}
              >
                <span>{where(place)}</span>
                <span className="finding-words">{place.words}</span>
              </button>
              {isOpen(place) && detail(place)}
            </li>
          ))}
        </ul>
        {left > 0 &&
          more(
            key,
            most,
            places.find((place) => !first.includes(place)),
            `${left.toLocaleString("en")} more`,
          )}
      </li>
    );
  };
  const part = (isFault: boolean) => {
    const own = groups.filter((one) => one.isFault === isFault);
    const key = String(isFault),
      most = shown[key] ?? firstGroups;
    const first = firstOf(own, most, ({ places }) => places.some(isOpen));
    const left = count(own) - count(first);
    return (
      <>
        {first.map(group)}
        {left > 0 && (
          <li>
            {more(
              key,
              most,
              own.find((one) => !first.includes(one))?.places[0],
              `${left.toLocaleString("en")} more ${isFault ? (left === 1 ? "fault" : "faults") : "worth a look"}`,
            )}
          </li>
        )}
      </>
    );
  };
  return (
    <ul
      ref={list}
      role="list"
      className={`finding-rows ${isOlder ? "is-older" : ""}`}
      aria-label={label}
    >
      {part(true)}
      {part(false)}
    </ul>
  );
}
