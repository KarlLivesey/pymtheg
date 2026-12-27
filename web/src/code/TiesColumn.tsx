// SPDX-License-Identifier: MIT
// One of the two columns beside a file: the other files, each with the names
// in it that are joined with this one, and how.
import { useState, type ComponentProps, type ReactNode } from "react";
import type { Column, TiedFile, TiedName } from "../../../src/shared/code-ties";
import { goesWith } from "./tie-words";

/** Names of a file that are shown at first. */
const NAMES = 3;
type Link = Pick<ComponentProps<"a">, "href" | "onClick">;

export function TiesColumn({
  label,
  column,
  none,
  say,
  chosen,
  link,
  folded,
  children,
}: {
  label: string;
  /** On a phone it is folded, and this says what is in it. */
  folded: string | null;
  column: Column | undefined;
  /** Said where there is no file. */
  none: string | null;
  /** What joins a name with this file. */
  say: (name: TiedName) => string;
  /** The chosen one in the file. */
  chosen: string | null;
  link: (path: string, id?: string | null) => Link;
  /** What stands below the files. */
  children: ReactNode;
}) {
  // Of many files those come first in which the chosen one is used.
  const isNear = ({ names }: TiedFile) =>
    chosen !== null && names.some((name) => goesWith(name, chosen));
  const files = (column?.files ?? []).toSorted(
    (a, b) => Number(isNear(b)) - Number(isNear(a)),
  );
  const more = column ? column.total - column.files.length : 0;
  const all = (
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
      {more > 0 && (
        <p className="muted">
          and {more.toLocaleString("en")} more {more === 1 ? "file" : "files"}
        </p>
      )}
      {children}
      {column && !column.total && none && <p className="muted">{none}</p>}
    </>
  );
  return (
    <section className="file-ties" aria-label={label}>
      {folded === null ? (
        <>
          <h3>{label}</h3>
          {all}
        </>
      ) : (
        <details>
          <summary>
            <h3>{folded}</h3>
          </summary>
          {all}
        </details>
      )}
    </section>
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
  link: (path: string, id?: string | null) => Link;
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

const said = (goes: boolean | undefined) =>
  goes === undefined ? undefined : String(goes);
