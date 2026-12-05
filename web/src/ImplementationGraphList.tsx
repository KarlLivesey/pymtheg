// SPDX-License-Identifier: MIT
import type { RefObject } from "react";
import type { GraphPage } from "../../src/implementation/protocol";
import { statusText } from "./ImplementationGraphStatus";

/** One page of system records, with paging. */
export function ImplementationGraphList({
  page,
  offset,
  selected,
  disabled,
  listRef,
  onChoose,
  onOffset,
}: {
  page: GraphPage;
  offset: number;
  selected: string;
  disabled: boolean;
  listRef: RefObject<HTMLDivElement | null>;
  onChoose: (id: string) => void;
  onOffset: (offset: number) => void;
}) {
  return (
    <>
      <div
        className="implementation-list"
        ref={listRef}
        role="list"
        aria-label="System records"
      >
        {page.items.map((n) => (
          <div role="listitem" key={n.id}>
            <button
              disabled={disabled}
              className={selected === n.id ? "selected" : ""}
              data-record-id={n.id}
              onClick={() => onChoose(n.id)}
            >
              <strong>{n.name}</strong>
              <span>
                {statusText(n)}
                {!!n.linkCount &&
                  ` · ${n.linkCount} link${n.linkCount === 1 ? "" : "s"}`}
              </span>
              <small>{n.id}</small>
            </button>
          </div>
        ))}
      </div>
      {!page.items.length && (
        <p>No matching records in this version and scope.</p>
      )}
      <div className="implementation-pagination">
        <button
          className="button secondary"
          disabled={offset === 0}
          onClick={() => onOffset(Math.max(0, offset - 20))}
        >
          Previous
        </button>
        <span>
          {page.total ? `${offset + 1}–${offset + page.items.length}` : "0"} of{" "}
          {page.total}
        </span>
        <button
          className="button secondary"
          disabled={page.nextOffset === null}
          onClick={() => onOffset(page.nextOffset!)}
        >
          Next
        </button>
      </div>
    </>
  );
}
