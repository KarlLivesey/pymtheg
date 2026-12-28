// SPDX-License-Identifier: MIT
// What stands in a column beside a file: the other files, each with the names
// in it that are joined with this one, and how.
import { useState, type ComponentProps } from "react";
import type {
  Column,
  FileTies,
  TiedFile,
  TiedName,
} from "../../../src/shared/code-ties";
import { Beside } from "./Columns";
import { counted, goesWith } from "./tie-words";

/** Names of a file that are shown at first. */
const NAMES = 3;
/** To a file, or to a declaration in it. */
export type Link = (
  path: string,
  id?: string | null,
) => Pick<ComponentProps<"a">, "href" | "onClick">;

/** The other files, each with its names. */
export function TiedFiles({
  column,
  say,
  chosen,
  link,
}: {
  column: Column;
  /** What joins a name with this file. */
  say: (name: TiedName) => string;
  /** The chosen one in the file. */
  chosen: string | null;
  link: Link;
}) {
  // Of many files those come first in which the chosen one is used.
  const isNear = ({ names }: TiedFile) =>
    chosen !== null && names.some((name) => goesWith(name, chosen));
  const files = column.files.toSorted(
    (a, b) => Number(isNear(b)) - Number(isNear(a)),
  );
  return (
    <>
      {files.map((file) => (
        <File
          key={file.path}
          file={file}
          say={say}
          chosen={chosen}
          link={link}
        />
      ))}
      <More of={column} shown={column.files.length} one="file" />
    </>
  );
}

/** How many there are beside those that are listed. */
export function More({
  of: { total },
  shown,
  one,
}: {
  of: { total: number };
  shown: number;
  one: string;
}) {
  return total > shown ? (
    <p className="muted">and {counted(total - shown, `more ${one}`)}</p>
  ) : null;
}

/** The tests that use it, in one line: they are not told as other code. */
export function Tests({
  tests: { total, files },
  link,
}: {
  tests: FileTies["tests"];
  link: Link;
}) {
  if (!total) return null;
  return (
    <Beside title={`In ${counted(total, "test file")}`}>
      {files.map((path) => (
        <a key={path} className="tie-path" {...link(path)}>
          {path}
        </a>
      ))}
      {total > files.length && (
        <small>and {(total - files.length).toLocaleString("en")} more</small>
      )}
    </Beside>
  );
}

function File({
  file: { path, names, total },
  say,
  chosen,
  link,
}: {
  file: TiedFile;
  say: (name: TiedName) => string;
  chosen: string | null;
  link: Link;
}) {
  const [isWhole, setWhole] = useState(false);
  const goes = (name: TiedName) =>
    chosen === null ? undefined : goesWith(name, chosen);
  // What goes with the chosen one is not left among those that are folded.
  // One alone takes no more room than the words that it is there.
  const shown =
    isWhole || total <= NAMES + 1
      ? names
      : names.filter((name, at) => at < NAMES || goes(name));
  const cut = path.lastIndexOf("/") + 1;
  return (
    <div className="tie-file">
      <h4>
        <a className="tie-path" {...link(path)}>
          <span>{path.slice(0, cut)}</span>
          {path.slice(cut)}
        </a>
      </h4>
      <ul role="list">
        {shown.map((name) => (
          <li key={name.id ?? ""} data-goes={said(goes(name))}>
            <a {...link(path, name.id)}>{name.name || "the file itself"}</a>
            <small>
              {name.several && "perhaps: "}
              {say(name)}
            </small>
          </li>
        ))}
      </ul>
      {total > shown.length &&
        (shown.length < names.length ? (
          <button
            type="button"
            className="text-link"
            onClick={() => setWhole(true)}
          >
            and {(total - shown.length).toLocaleString("en")} more
          </button>
        ) : (
          <small>and {(total - shown.length).toLocaleString("en")} more</small>
        ))}
    </div>
  );
}

export const said = (goes: boolean | undefined) =>
  goes === undefined ? undefined : String(goes);
