// SPDX-License-Identifier: MIT
import type { ListedDocument } from "./documents-of";
import "./document-rows.css";

export interface DocumentRow extends ListedDocument {
  /** Where its text has the words that were looked for. */
  snippet?: string;
}

/** Documents by their titles: under the names of their folders, or, as found,
 * each with its whole path. */
export function DocumentRows({
  rows,
  isFound,
  counts,
  selected,
  local,
  onOpen,
}: {
  rows: readonly DocumentRow[];
  isFound: boolean;
  /** How many each folder has, also of those that are not shown yet. */
  counts: ReadonlyMap<string, number>;
  selected: string | undefined;
  /** Documents of private sources: kept on this machine, never committed. */
  local: ReadonlySet<string>;
  onOpen: (path: string, row: HTMLButtonElement) => void;
}) {
  return rows.map(({ path, title, folder, file, snippet }, i) => (
    <li key={path}>
      {!isFound && folder !== rows[i - 1]?.folder && (
        <h2 className="document-folder">
          {folder || "The project’s folder"} <small>{counts.get(folder)}</small>
        </h2>
      )}
      <button
        className="architecture-row document-row"
        aria-current={selected === path ? "true" : undefined}
        title={path}
        onClick={(event) => onOpen(path, event.currentTarget)}
      >
        <strong>{title}</strong>
        {/* Heard whole, wherever it stands. */}
        {path !== title && <span className="sr-only">{path}</span>}
        {(isFound ? path : file) !== title && (
          <code aria-hidden="true">{isFound ? path : file}</code>
        )}
        {local.has(path) && (
          <span
            className="badge local-marker"
            title="From a private source: kept on this machine, never committed or exported"
          >
            local
          </span>
        )}
        {snippet && <span className="document-snippet">{snippet}</span>}
      </button>
    </li>
  ));
}
