// SPDX-License-Identifier: MIT
// Who uses a declaration, or what it uses, in a few rows: each with its line.
// The list of all of them is one press away.
import type { Use, Uses } from "../../../src/graph/uses";
import { basename } from "../app-helpers";
import { writeAddress } from "../address";
import { codeAddress } from "../code-graph-history";
import type { Level } from "../code-graph-draw";
import { GraphReadError } from "../GraphReadError";
import { follow } from "../Rail";
import { usePanelRead } from "../usePanelRead";
import { counted } from "./tie-words";

const LISTED = 5;

export function UsesShort({
  id,
  file,
  direction,
  codeChanges,
  onGo,
  onAll,
}: {
  id: string;
  /** Where it is declared: what is in there needs no path. */
  file: string;
  direction: "in" | "out";
  codeChanges: number;
  onGo: (level: Level, selected: string | null) => void;
  /** To the list of all. */
  onAll: () => void;
}) {
  const isIn = direction === "in";
  const { last, error, retry } = usePanelRead<Uses>(
    `code-graph/uses?id=${encodeURIComponent(id)}&direction=${direction}&limit=${LISTED}`,
    codeChanges,
  );
  if (error)
    return (
      <GraphReadError
        error={error}
        label={isIn ? "Read who uses it again" : "Read what it uses again"}
        retry={retry}
      />
    );
  if (!last?.uses.length)
    return last && isIn ? (
      <section aria-label="Used by">
        <h3>Used by</h3>
        <p className="muted">Nothing uses it for certain.</p>
      </section>
    ) : null;
  const { uses, users, tests } = last,
    isWhole = users + (isIn ? tests : 0) <= uses.length,
    // Each with its line of code already.
    isAll = isIn && isWhole && uses.every(({ count }) => count === 1);
  const row = (use: Use) => {
    // Who uses it is seen at the line where; what it uses, where that is.
    const [site] = use.sites,
      line = isIn ? site?.line : undefined,
      level: Level = {
        type: "file",
        path: use.file,
        ...(use.id ? { anchor: use.id } : {}),
        ...(line ? { line } : {}),
      };
    const place = use.file === file ? "in this file" : basename(use.file);
    return (
      <li key={`${use.file} ${use.id ?? ""}`}>
        <a
          href={writeAddress(codeAddress({ level, selected: use.id }))}
          title={use.file}
          onClick={(event) => follow(event, () => onGo(level, use.id))}
        >
          {isIn && use.file !== file ? place : use.name || place}
        </a>
        <span>
          {isIn && use.file !== file ? "" : ` ${place}`}
          {line !== undefined && `, line ${line.toLocaleString("en")}`}
          {use.count > 1 &&
            isIn &&
            ` and ${counted(use.count - 1, "more time")}`}
        </span>
        {isIn && site && <code title={site.text}>{site.text.trim()}</code>}
      </li>
    );
  };
  return (
    <section aria-label={isIn ? "Used by" : "It uses"}>
      <h3>{isIn ? "Used by" : "It uses"}</h3>
      <ul role="list" className="uses-short">
        {uses.map(row)}
      </ul>
      {isIn && tests > 0 && users > 0 && (
        <p className="muted">and {counted(tests, "use")} in tests</p>
      )}
      {!isAll && (
        <button type="button" className="text-link" onClick={onAll}>
          {isWhole
            ? "Show the lines of code"
            : `Show all ${users.toLocaleString("en")}`}
          <span className="sr-only">
            {isIn ? " that use it" : " of what it uses"}
          </span>
        </button>
      )}
    </section>
  );
}
