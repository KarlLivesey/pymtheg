// SPDX-License-Identifier: MIT
// The document that leads to the others: its title, and what it says first.
import { openingOf } from "../markdown-words";
import type { ReactNode } from "react";
import { LocalMark } from "./LocalMark";
import type { ListedDocument } from "./documents-of";

export function BeginHere({
  document: { path, title },
  beginning,
  isLocal,
  onOpen,
  children,
}: {
  document: ListedDocument;
  beginning: string;
  /** Of a private source. */
  isLocal: boolean;
  onOpen: (row: HTMLButtonElement) => void;
  /** What rests on it. */
  children: ReactNode;
}) {
  const says = openingOf(beginning);
  return (
    <section className="begin-here" aria-labelledby="begin-here">
      <p id="begin-here">Begin here</p>
      <h2>
        <button
          type="button"
          data-row={path}
          title={path}
          onClick={(event) => onOpen(event.currentTarget)}
        >
          {title}
        </button>
        {isLocal && <LocalMark />}
      </h2>
      {says && <p className="begin-says">{says}</p>}
      {children}
    </section>
  );
}
