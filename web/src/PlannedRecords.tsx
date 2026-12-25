// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef } from "react";
import { Menu } from "./ui/Menu";
import { shownRecordId } from "./display";
import {
  useVersionItems,
  type VersionItem,
  type VersionPage,
} from "./useVersionItems";
import { Button } from "./ui/Button";
import { StateMark } from "./ui/StateMark";
import { shownItemState, shownState } from "./ui/state";
import type { Done } from "./ui/Toast";

/** Sends a change to the plan's versions; `done` gets the server's answer. */
export type ChangeVersion = (
  data: Record<string, unknown>,
  done?: (answer: unknown) => void,
) => Promise<void>;

export interface ScopeDraft {
  item: string;
  action: "drop" | "carry";
  reason: string;
}

/** Finished versions can describe an older record with the same ID. Only
 * the open version links to the current design and offers scope changes. */
export function PlannedRecords({
  first,
  revision,
  toBuildOnly,
  refresh,
  onOpenRecord,
  busy,
  change,
  onDone,
  draft,
  setDraft,
}: {
  first: VersionPage;
  revision: string;
  toBuildOnly: boolean;
  refresh: () => void;
  onOpenRecord: (item: string) => void;
  busy: boolean;
  change: ChangeVersion;
  /** Told what was just done, with the way back. */
  onDone: (done: Done) => void;
  draft: ScopeDraft | null;
  setDraft: (draft: ScopeDraft | null) => void;
}) {
  const open = first.status === "open";
  const records = useVersionItems(first, toBuildOnly, revision);
  const { page, offset } = records;
  const table = useRef<HTMLTableElement>(null);
  const returning = useRef<string | null>(null);
  function browse(start: number) {
    // The page button can become disabled. Focus the table now, so a later
    // response never pulls focus back from somewhere else.
    table.current?.focus();
    records.browse(start);
  }
  function focusRecord(item: string) {
    const link = table.current?.querySelector<HTMLButtonElement>(
      `button[data-record="${CSS.escape(item)}"]`,
    );
    (link ?? table.current)?.focus();
  }
  useLayoutEffect(() => {
    if (page && returning.current) {
      focusRecord(returning.current);
      returning.current = null;
    }
  }, [page]);

  /** Changes a record's place in the version, and offers the way back. The
   * undo names the entry this change saved, so that a later change made
   * elsewhere is refused, not overwritten. */
  function changeScope(
    { item, entry }: { item: string; entry: string | undefined },
    action: "drop" | "carry" | "disable" | "select",
    said: string,
    reason = "",
    after = () => {},
  ) {
    const back =
      action === "select"
        ? "disable"
        : action === "disable"
          ? "select"
          : "replan";
    void change(
      {
        item,
        expectedEntry: entry,
        action,
        includeSavedEntry: true,
        ...(reason ? { reason } : {}),
      },
      (answer) => {
        after();
        const saved = (answer as { savedEntry: { outcome: { entry: string } } })
          .savedEntry.outcome;
        onDone({
          text: `${said} ${shownRecordId(item)}`,
          undo: () =>
            void change({ item, action: back, expectedEntry: saved.entry }),
        });
      },
    );
  }

  function actions({ item, entry, state }: VersionItem) {
    const target = { item, expectedEntry: entry };
    const disable = () => changeScope({ item, entry }, "disable", "Left out");
    if (state === "disabled")
      return (
        <Button
          disabled={busy}
          onClick={() => changeScope({ item, entry }, "select", "Selected")}
        >
          Select
        </Button>
      );
    if (state === "dropped" || state === "carried")
      return (
        <Button
          disabled={busy}
          onClick={() => void change({ ...target, action: "replan" })}
        >
          Plan again
        </Button>
      );
    if (state === "built" || state === "accepted")
      return (
        <Button disabled={busy} onClick={disable}>
          Disable (optional)
        </Button>
      );

    if (draft?.item !== item)
      return (
        <Menu
          label="Actions"
          ariaLabel={`Actions for ${item}`}
          className="text-link"
          disabled={busy}
          items={[
            {
              label: "Carry",
              onSelect: () => setDraft({ item, action: "carry", reason: "" }),
            },
            {
              label: "Drop",
              onSelect: () => setDraft({ item, action: "drop", reason: "" }),
            },
            { label: "Disable (optional)", onSelect: disable },
          ]}
        />
      );
    const label = draft.action === "drop" ? "Drop" : "Carry";
    return (
      <form
        aria-label={`${label} ${item}`}
        onSubmit={(event) => {
          event.preventDefault();
          changeScope(
            { item, entry },
            draft.action,
            draft.action === "drop" ? "Dropped" : "Carried to next:",
            draft.reason.trim(),
            () => setDraft(null),
          );
        }}
      >
        <label>
          Reason{" "}
          <input
            value={draft.reason}
            maxLength={4000}
            autoFocus
            onChange={(event) =>
              setDraft({ ...draft, reason: event.target.value })
            }
          />
        </label>{" "}
        <Button type="submit" disabled={busy}>
          {label}
        </Button>{" "}
        <Button
          type="button"
          onClick={() => {
            setDraft(null);
            focusRecord(item);
          }}
        >
          Cancel
        </Button>
      </form>
    );
  }

  return (
    <>
      {first.nextOffset !== null && (
        <div className="code-graph-actions">
          <Button disabled={!offset} onClick={() => browse(records.previous)}>
            Previous records
          </Button>
          <Button
            disabled={page?.nextOffset == null}
            onClick={() => page?.nextOffset != null && browse(page.nextOffset)}
          >
            Next records
          </Button>
          <span role="status">
            {page
              ? `${offset + 1}–${offset + page.items.length} of ${first.itemsTotal} records`
              : !records.changed && !records.error
                ? "Reading records…"
                : ""}
          </span>
        </div>
      )}
      {(records.changed || records.error) && (
        <p role="alert">
          {records.changed ? "Plan changed." : records.error}{" "}
          <button
            className="text-link"
            onClick={records.changed ? refresh : records.retry}
          >
            {records.changed ? "Refresh records" : "Retry records"}
          </button>
        </p>
      )}
      <table
        ref={table}
        tabIndex={-1}
        className="data-table"
        aria-label="Planned records"
      >
        <thead>
          <tr>
            <th>Record</th>
            <th>State</th>
            <th>Code</th>
            {open ? <th>Actions</th> : null}
          </tr>
        </thead>
        <tbody>
          {page?.items.map((i) => (
            <tr key={i.item}>
              <td>
                {open && i.title ? (
                  <button
                    type="button"
                    className="text-link"
                    data-record={i.item}
                    title={i.item}
                    onClick={() => {
                      returning.current = i.item;
                      onOpenRecord(i.item);
                    }}
                  >
                    {shownRecordId(i.item)} {i.title}
                  </button>
                ) : (
                  <>
                    {shownRecordId(i.item)} {i.title}
                  </>
                )}
                {i.group ? ` [${i.group}]` : ""}
              </td>
              <td>
                <StateMark state={shownItemState(i.state, i.kind)} />
                {i.reason ? ` (${i.reason})` : ""}
                {i.unchangedSincePlanned && (
                  <div className="muted">
                    Its linked code is unchanged since it was planned; it counts
                    as built once that code changes.
                  </div>
                )}
                {i.missingParts?.length ? (
                  <div className="muted">
                    Waits on parts:{" "}
                    {i.missingParts
                      .map(
                        (p) =>
                          `${shownRecordId(p.item)} ${p.title} (${shownState(p.state).word})`,
                      )
                      .join(", ")}
                    {(i.missingPartsTotal ?? 0) > i.missingParts.length
                      ? `, … (${i.missingPartsTotal})`
                      : ""}
                  </div>
                ) : i.requires && i.state === "planned" ? (
                  <div className="muted">
                    Built only by its parts, and it has no live part
                  </div>
                ) : null}
              </td>
              <td>
                {i.links.length
                  ? i.links.map((l) => (
                      <div key={l.id}>
                        <code>{l.identity}</code> in {l.path} ({l.state})
                      </div>
                    ))
                  : i.builtThrough?.length
                    ? i.builtThrough.map((t) => (
                        <div key={t.item}>
                          {i.kind === "question"
                            ? "Answered by"
                            : "Built through"}{" "}
                          {shownRecordId(t.item)} {t.title}
                          {t.links.map((l) => (
                            <span key={l.identity + l.path}>
                              {": "}
                              <code>{l.identity}</code> in {l.path}
                            </span>
                          ))}
                        </div>
                      ))
                    : i.kind === "question"
                      ? "No answer yet"
                      : "No linked code"}
              </td>
              {open && <td>{actions(i)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
