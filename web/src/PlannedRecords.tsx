// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef } from "react";
import type { IsYours } from "./plan/slates";
import { Menu } from "./ui/Menu";
import { shownRecordId } from "./display";
import {
  useVersionItems,
  type VersionItem,
  type VersionPage,
} from "./useVersionItems";
import { Button } from "./ui/Button";
import { StateMark } from "./ui/StateMark";
import { howItStands, shownItemState, shownLinkState } from "./ui/state";
import { tellDone } from "./ui/undo";
import { menuReason, SaveButton, useSavingWaits } from "./SaveButton";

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
  isYours,
  busy,
  change,
  takeBack,
  draft,
  setDraft,
}: {
  first: VersionPage;
  revision: string;
  toBuildOnly: boolean;
  refresh: () => void;
  onOpenRecord: (item: string) => void;
  isYours: IsYours;
  busy: boolean;
  change: ChangeVersion;
  /** Sends the reverse of a change; it fails when that is refused. */
  takeBack: ChangeVersion;
  draft: ScopeDraft | null;
  setDraft: (draft: ScopeDraft | null) => void;
}) {
  const open = first.status === "open";
  const records = useVersionItems(first, toBuildOnly, revision);
  const { page, offset } = records;
  const waits = useSavingWaits();
  const table = useRef<HTMLTableElement>(null);
  /** The record that was opened from here: the focus comes back to it. */
  const returning = useRef<string | null>(null);
  /** The record to go on with after a change. */
  const goingOn = useRef<string | null>(null);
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
    if (!page) return;
    const next = goingOn.current;
    goingOn.current = null;
    const active = document.activeElement;
    // Only for someone who still waits here.
    if (
      next &&
      (!active || active === document.body || table.current?.contains(active))
    )
      focusRecord(next);
    if (returning.current) focusRecord(returning.current);
    returning.current = null;
  }, [page]);

  /** The row to go on with once this one is done: the next, at the end the
   * one before. */
  function neighbour(item: string) {
    const items = page?.items ?? [];
    const at = items.findIndex((i) => i.item === item);
    return (items[at + 1] ?? items[at - 1])?.item ?? item;
  }
  /** Changes a record's place in the version, and offers the way back: the
   * place it had, with its reason. The undo names the entry this change
   * saved, so that a later change made elsewhere is refused, not lost. */
  function changeScope(
    { item, entry, state, reason: before }: VersionItem,
    action: "drop" | "carry" | "disable" | "select" | "replan",
    said: string,
    reason = "",
    after = () => {},
  ) {
    const back =
      state === "dropped"
        ? "drop"
        : state === "carried"
          ? "carry"
          : state === "disabled"
            ? "disable"
            : "replan";
    const next = neighbour(item);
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
        // The row may go, or its button: the list is read again.
        goingOn.current = next;
        focusRecord(next);
        const { version, savedEntry } = answer as {
          version: { id: string };
          savedEntry: { outcome: { entry: string } };
        };
        tellDone({
          text: `${said} ${shownRecordId(item)}`,
          undo: () =>
            takeBack({
              item,
              action: back,
              expectedVersion: version.id,
              expectedEntry: savedEntry.outcome.entry,
              ...(before ? { reason: before } : {}),
            }),
          here: () => !!table.current?.getClientRects().length,
          focus: () => focusRecord(item),
        });
      },
    );
  }

  function actions(record: VersionItem) {
    const { item, state } = record;
    const disable = () => changeScope(record, "disable", "Left out");
    if (state === "disabled")
      return (
        <SaveButton
          disabled={busy}
          onClick={() => changeScope(record, "select", "Selected")}
        >
          Select
        </SaveButton>
      );
    if (state === "dropped" || state === "carried")
      return (
        <SaveButton
          disabled={busy}
          onClick={() => changeScope(record, "replan", "Planned again:")}
        >
          Plan again
        </SaveButton>
      );

    if (draft?.item !== item)
      return (
        <Menu
          label="Actions"
          ariaLabel={`Actions for ${item}`}
          className="text-link"
          disabled={busy}
          items={[
            ...(state === "built" || state === "accepted"
              ? []
              : (["Carry", "Drop"] as const).map((label) => ({
                  label,
                  onSelect: () =>
                    setDraft({
                      item,
                      action: label === "Carry" ? "carry" : "drop",
                      reason: "",
                    }),
                }))),
            {
              label: "Disable (optional)",
              onSelect: disable,
              reason: waits && menuReason,
            },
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
            record,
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
        <SaveButton type="submit" disabled={busy}>
          {label}
        </SaveButton>{" "}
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
      {/* Its line stays once all is known: nothing below it moves. */}
      {page?.isStateToCome && (
        <p role="status" className="muted stands-to-come">
          {records.standsError ? (
            <>
              How they stand could not be read.{" "}
              <button
                type="button"
                className="text-link"
                title={records.standsError}
                onClick={() => {
                  // The button goes with the press.
                  table.current?.focus();
                  records.readStands();
                }}
              >
                Try again
              </button>
            </>
          ) : (
            records.isToCome && "How they stand is still being read."
          )}
        </p>
      )}
      <table
        ref={table}
        tabIndex={-1}
        className="data-table planned-records"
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
                {i.group && <small> {i.group}</small>}
              </td>
              <td>
                <StateMark
                  state={howItStands(
                    { ...i, state: i.status ?? i.state },
                    isYours,
                  )}
                />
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
                          `${shownRecordId(p.item)} ${p.title} (${shownItemState(p.state, p.kind).word})`,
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
                        <code>{l.identity}</code> in {l.path}{" "}
                        <StateMark state={shownLinkState(l.state)} />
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
                    : i.kind === "question" && "no answer yet"}
              </td>
              {open && <td>{actions(i)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
