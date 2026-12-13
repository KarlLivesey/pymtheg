// SPDX-License-Identifier: MIT
/** Plan versions: what each version planned, what is built (from code links),
 * the open version's actions, and drift between planned and code connections. */
import { Activity, useEffect, useEffectEvent, useRef, useState } from "react";
import {
  useVersionItems,
  versionItemsPath,
  type VersionPage,
  type VersionItem,
} from "./useVersionItems";
import { VersionDrift } from "./VersionDrift";
import { NextToBuild } from "./NextToBuild";
import { PlanVersionPicker } from "./PlanVersionPicker";
import { ReviewGates } from "./ReviewGates";
import { api, ApiError } from "./api";
import {
  coalescedRead,
  readForChange,
  readNow,
  whileWriting,
} from "./coalescedRead";
import { CodeIndexNotice, useCodeIndex } from "./ReindexCode";
import { shownRecordId } from "./display";
import { RecordPicker, type PickedRecord } from "./RecordPicker";

interface Counts {
  total: number;
  planned: number;
  built: number;
  /** Settled by the design alone, with no code (an accepted decision). */
  accepted: number;
  unverified: number;
  dropped: number;
  carried: number;
  /** Optional entries switched off: not in `total`. */
  disabled?: number;
}
interface Version extends VersionPage {
  title: string;
  note: string;
  progress: Counts;
  groups: { group: string; progress: Counts }[];
  /** Open version: records in the current plan whose linked code is gone. */
  missingCode: Omit<VersionItem, "group" | "state" | "reason">[];
  missingCodeTotal: number;
}
interface Status {
  revision: string;
  versions: { id: string; title: string; status: string; items: number }[];
  versionsTotal: number;
  version: Version | null;
  graph: { staleFiles: string[]; complete: boolean } | null;
}

/** A question is answered (built) by the decision that satisfies it. */
const questionLabel: Record<string, string> = {
  built: "Answered",
  accepted: "Answered",
  planned: "Open",
};
const stateLabel: Record<string, string> = {
  planned: "To build",
  built: "Built",
  accepted: "Accepted",
  unverified: "Cannot be checked",
  dropped: "Dropped",
  carried: "Carried to next",
  disabled: "Optional, disabled",
};
/** Built by code or accepted by the design: nothing left to drop or carry. */
const done = (state: string) => state === "built" || state === "accepted";
const progressText = (c: Counts) =>
  `${c.built} of ${c.total} built` +
  (c.accepted ? `, ${c.accepted} accepted` : "") +
  (c.dropped ? `, ${c.dropped} dropped` : "") +
  (c.carried ? `, ${c.carried} carried` : "") +
  (c.disabled ? `, ${c.disabled} optional disabled` : "") +
  (c.planned + c.unverified ? `, ${c.planned + c.unverified} to build` : "");

/** Plan versions panel. `onChanged` refreshes the surrounding architecture
 * view after a change saves a new plan checkpoint; each count of `changes`
 * (a planning store change made anywhere, received at `changedAt`) reads the
 * versions again unless a read started after it was received. */
export function PlanVersionsPanel({
  onChanged,
  onOpenRecord,
  changes = 0,
  changedAt = 0,
}: {
  onChanged: () => void;
  onOpenRecord: (item: string) => void;
  changes?: number;
  changedAt?: number;
}) {
  const [selected, setSelected] = useState("");
  const [toBuildOnly, setToBuildOnly] = useState(false);
  const [status, setStatus] = useState<
    (Status & { toBuildOnly: boolean }) | null
  >(null);
  const [error, setError] = useState("");
  // A failed read can be retried separately from a failed save.
  const [readError, setReadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [nextId, setNextId] = useState("");
  const [nextTitle, setNextTitle] = useState("");
  // Drop or carry asks for a reason before it is saved.
  const [marking, setMarking] = useState<{
    item: string;
    action: "drop" | "carry";
  } | null>(null);
  const [reason, setReason] = useState("");
  const [adding, setAdding] = useState<PickedRecord | null>(null);
  const [addGroup, setAddGroup] = useState("");
  // Looking at a record or an older version keeps the open version's
  // drafts. A new open version must not inherit them.
  const [draftVersion, setDraftVersion] = useState<string>();
  const openId = status?.versions.find((v) => v.status === "open")?.id;
  if (draftVersion !== openId) {
    setDraftVersion(openId);
    setNextId("");
    setNextTitle("");
    setMarking(null);
    setReason("");
    setAdding(null);
    setAddGroup("");
  }

  // Completed reads of the versions: the code-index notice reads with each.
  const [reads, setReads] = useState(0);
  // This panel's own saves (and refused stale ones): the record picker starts
  // again with each, so a change made elsewhere keeps what is typed in it.
  const [saves, setSaves] = useState(0);
  // On return, wait for a fresh status before showing actions or starting
  // child reads. Keep their state while the request is pending or retried.
  const [loaded, setLoaded] = useState(false);
  const shownFor = useRef({ selected, toBuildOnly });
  const versions = useRef(coalescedRead());
  const read = async () => {
    const choice = shownFor.current;
    try {
      const result = await api(
        versionItemsPath(choice.selected, choice.toBuildOnly),
      );
      // A version or filter change during the read supersedes this result.
      if (versions.current.closed || choice !== shownFor.current) return false;
      setStatus({ ...(result as Status), toBuildOnly: choice.toBuildOnly });
      setLoaded(true);
      setReads((r) => r + 1);
      setReadError("");
    } catch (e) {
      if (versions.current.closed || choice !== shownFor.current) return false;
      setReadError(e instanceof Error ? e.message : String(e));
    }
    return true;
  };
  function chooseVersion(id: string) {
    setReadError("");
    setSelected(id);
  }
  const readSelected = useEffectEvent(() => {
    shownFor.current = { selected, toBuildOnly };
    readNow(versions.current, read);
  });
  useEffect(() => {
    const state = versions.current;
    state.closed = false;
    return () => {
      state.closed = true;
      setLoaded(false);
    };
  }, []);
  useEffect(() => readSelected(), [selected, toBuildOnly]);
  // A planning store change anywhere (counted by the caller): read again,
  // unless a read started after it was received, as the read this panel's
  // own write makes usually has by the time that write's change is shown.
  const seenChanges = useRef(changes);
  const changeRead = useEffectEvent(() =>
    readForChange(versions.current, read, changedAt),
  );
  useEffect(() => {
    if (changes === seenChanges.current) return;
    seenChanges.current = changes;
    changeRead();
  }, [changes]);

  // Once saved, `done` clears only the fields of the form that asked, so
  // what was typed elsewhere meanwhile (the version may refresh before the
  // save returns) stays.
  const change = async (data: Record<string, unknown>, done = () => {}) => {
    setBusy(true);
    setError("");
    // A change to the open version names the version shown, so a stale
    // page is refused rather than changing a version opened since.
    const shown = status?.version;
    const expected =
      data.action !== "start" && shown?.status === "open"
        ? { expectedVersion: shown.id }
        : {};
    // This panel's read of the save is asked before the view around it
    // reloads, as that view is not shown.
    const saved = await whileWriting(versions.current, read, async () => {
      try {
        await api("plan-versions", { ...data, ...expected });
        done();
        setSaves((n) => n + 1);
        return true;
      } catch (e) {
        // A conflict means the page is stale: the read after reads it again.
        setError(e instanceof Error ? e.message : String(e));
        if (e instanceof ApiError && e.status === 409) setSaves((n) => n + 1);
        return false;
      } finally {
        setBusy(false);
      }
    });
    if (saved) onChanged();
  };

  const v = status?.version ?? null;
  // The version chosen last; until its read lands, no other version's
  // details are shown under its name.
  const choice = selected || v?.id || "";
  const switching = !!selected && v?.id !== selected;
  const versionSelect = useRef<HTMLSelectElement>(null);
  const recordFilter = useRef<HTMLInputElement>(null);
  const canStart = status && !status.versions.some((x) => x.status === "open");
  const open = v?.status === "open";
  const bare = (id: string) => id.replace(/^plan:/, "");
  const filtering = status?.toBuildOnly !== toBuildOnly;
  const records = useVersionItems(
    switching || filtering ? null : v,
    toBuildOnly,
    status?.revision,
  );
  const stale = status?.graph?.staleFiles ?? [];
  const codeIndex = useCodeIndex(reads);
  const content = (
    <Activity mode={loaded ? "visible" : "hidden"}>
      <CodeIndexNotice
        index={codeIndex}
        staleFiles={stale.length}
        onIndexed={() => readNow(versions.current, read)}
      />
      {status?.versions.length ? (
        <div className="version-picker">
          <PlanVersionPicker
            label="Version"
            showId
            plan={status}
            selected={choice}
            select={versionSelect}
            onChoose={chooseVersion}
          />
          {v && !switching && (
            <button
              type="button"
              className="text-link"
              onClick={() => {
                recordFilter.current?.focus();
                recordFilter.current?.scrollIntoView({ block: "center" });
              }}
            >
              Jump to planned records
            </button>
          )}
        </div>
      ) : status ? (
        <p className="muted">No plan version yet.</p>
      ) : null}
      {switching && !readError && (
        <p role="status">Reading version {selected}…</p>
      )}
      {v && !switching ? (
        <>
          <div className="version-progress">
            <h3>
              Version {v.id}
              {v.title ? `: ${v.title}` : ""} ({v.status})
            </h3>
            <p aria-label="Version progress">{progressText(v.progress)}</p>
          </div>
          {open && (
            <NextToBuild
              key={v.id}
              version={v.id}
              reads={reads}
              refresh={() => readNow(versions.current, read)}
              onOpenRecord={onOpenRecord}
            />
          )}
          {v.note ? <p>{v.note}</p> : null}
          {v.groups.some((g) => g.group) ? (
            <table className="data-table" aria-label="Progress by group">
              <thead>
                <tr>
                  <th>Group</th>
                  <th>Progress</th>
                </tr>
              </thead>
              <tbody>
                {v.groups.map((g) => (
                  <tr key={g.group}>
                    <td>{g.group || "(no group)"}</td>
                    <td>{progressText(g.progress)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {v.missingCodeTotal ? (
            <section aria-label="Planned code no longer there">
              <h4>Planned code no longer there ({v.missingCodeTotal})</h4>
              <ul>
                {v.missingCode.map((m) => (
                  <li key={m.item}>
                    {shownRecordId(m.item)} {m.title}:{" "}
                    {m.links.map((l) => (
                      <span key={l.id}>
                        <code>{l.identity}</code> in {l.path}{" "}
                      </span>
                    ))}
                  </li>
                ))}
                {v.missingCodeTotal > v.missingCode.length ? (
                  <li>… {v.missingCodeTotal - v.missingCode.length} more</li>
                ) : null}
              </ul>
            </section>
          ) : null}
          <h3>Planned records</h3>
          <label>
            <input
              ref={recordFilter}
              type="checkbox"
              checked={toBuildOnly}
              onChange={(e) => {
                setReadError("");
                setToBuildOnly(e.target.checked);
              }}
            />{" "}
            Show only records to build
          </label>
          {filtering && !readError && <p role="status">Reading records…</p>}
          {!filtering && toBuildOnly && !v.itemsTotal && (
            <p role="status">No records left to build in this version.</p>
          )}
          <table className="data-table" aria-label="Planned records">
            <thead>
              <tr>
                <th>Record</th>
                <th>State</th>
                <th>Code</th>
                {open ? <th>Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {records.items.map((i) => (
                <tr key={i.item}>
                  <td>
                    {shownRecordId(i.item)} {i.title}
                    {i.group ? ` [${i.group}]` : ""}
                  </td>
                  <td>
                    {(i.kind === "question"
                      ? questionLabel[i.state]
                      : undefined) ??
                      stateLabel[i.state] ??
                      i.state}
                    {i.reason ? ` (${i.reason})` : ""}
                    {i.unchangedSincePlanned && (
                      <div className="muted">
                        Its linked code is unchanged since it was planned; it
                        counts as built once that code changes.
                      </div>
                    )}
                    {i.missingParts?.length ? (
                      <div className="muted">
                        Waits on parts:{" "}
                        {i.missingParts
                          .map(
                            (p) =>
                              `${shownRecordId(p.item)} ${p.title} (${stateLabel[p.state] ?? p.state})`,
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
                  {open ? (
                    <td>
                      {i.state === "disabled" ? (
                        <button
                          disabled={busy}
                          onClick={() =>
                            void change({
                              action: "select",
                              item: i.item,
                              expectedEntry: i.entry,
                            })
                          }
                        >
                          Select
                        </button>
                      ) : i.state === "dropped" || i.state === "carried" ? (
                        <button
                          disabled={busy}
                          onClick={() =>
                            void change({
                              action: "replan",
                              item: i.item,
                              expectedEntry: i.entry,
                            })
                          }
                        >
                          Plan again
                        </button>
                      ) : !done(i.state) && marking?.item === i.item ? (
                        <form
                          aria-label={`${marking.action === "drop" ? "Drop" : "Carry"} ${i.item}`}
                          onSubmit={(e) => {
                            e.preventDefault();
                            void change(
                              {
                                action: marking.action,
                                item: i.item,
                                expectedEntry: i.entry,
                                ...(reason.trim()
                                  ? { reason: reason.trim() }
                                  : {}),
                              },
                              () => {
                                setMarking(null);
                                setReason("");
                              },
                            );
                          }}
                        >
                          <label>
                            Reason{" "}
                            <input
                              value={reason}
                              maxLength={4000}
                              autoFocus
                              onChange={(e) => setReason(e.target.value)}
                            />
                          </label>{" "}
                          <button type="submit" disabled={busy}>
                            {marking.action === "drop" ? "Drop" : "Carry"}
                          </button>{" "}
                          <button
                            type="button"
                            onClick={() => {
                              setMarking(null);
                              setReason("");
                            }}
                          >
                            Cancel
                          </button>
                        </form>
                      ) : !done(i.state) ? (
                        <>
                          <button
                            disabled={busy}
                            onClick={() => {
                              setMarking({ item: i.item, action: "carry" });
                              setReason("");
                            }}
                          >
                            Carry
                          </button>{" "}
                          <button
                            disabled={busy}
                            onClick={() => {
                              setMarking({ item: i.item, action: "drop" });
                              setReason("");
                            }}
                          >
                            Drop
                          </button>{" "}
                          <button
                            disabled={busy}
                            onClick={() =>
                              void change({
                                action: "disable",
                                item: i.item,
                                expectedEntry: i.entry,
                              })
                            }
                          >
                            Disable (optional)
                          </button>
                        </>
                      ) : (
                        // Built or accepted: it may still be switched off.
                        <button
                          disabled={busy}
                          onClick={() =>
                            void change({
                              action: "disable",
                              item: i.item,
                              expectedEntry: i.entry,
                            })
                          }
                        >
                          Disable (optional)
                        </button>
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
          {records.error && <p role="alert">{records.error}</p>}
          {records.nextOffset !== null ? (
            <button
              className="button secondary"
              onClick={
                records.changed
                  ? () => readNow(versions.current, read)
                  : records.showMore
              }
              disabled={records.loading}
            >
              {records.changed
                ? "Plan changed. Refresh records"
                : `Show more records (${records.items.length} of ${v.itemsTotal} shown)`}
            </button>
          ) : null}
          {open ? (
            <form
              aria-label="Add records to this version"
              onSubmit={(e) => {
                e.preventDefault();
                if (!adding) return;
                void change(
                  {
                    action: "plan",
                    items: [
                      {
                        item: bare(adding.id),
                        ...(addGroup.trim() ? { group: addGroup.trim() } : {}),
                        // Offered as not in this version: refused if it is now.
                        expectedEntry: null,
                      },
                    ],
                  },
                  () => {
                    setAdding(null);
                    setAddGroup("");
                  },
                );
              }}
            >
              <RecordPicker
                key={`${v.id}:${saves}`}
                label="Add a record"
                scope="plan"
                notInVersion={v.id}
                placeholder="Search the plan's records not in this version"
                onPick={setAdding}
              />
              {adding ? (
                <p>
                  Adding {shownRecordId(adding.id)} {adding.name} ({adding.kind}
                  )
                </p>
              ) : null}
              <label>
                Group{" "}
                <input
                  value={addGroup}
                  maxLength={120}
                  onChange={(e) => setAddGroup(e.target.value)}
                />
              </label>{" "}
              <button type="submit" disabled={busy || !adding}>
                Add to {v.id}
              </button>
            </form>
          ) : null}
        </>
      ) : null}
      {!switching && (open || canStart) ? (
        <form
          aria-label={open ? "Finish version" : "Start version"}
          onSubmit={(e) => {
            e.preventDefault();
            const next = {
              id: nextId.trim(),
              ...(nextTitle.trim() ? { title: nextTitle.trim() } : {}),
            };
            void change(
              open
                ? { action: "finish", next, expectedEntries: v?.entriesDigest }
                : { action: "start", ...next },
              () => {
                chooseVersion("");
                setNextId("");
                setNextTitle("");
              },
            );
          }}
        >
          <label>
            {open ? "Next version name" : "New version name"}{" "}
            <input
              value={nextId}
              required
              maxLength={60}
              onChange={(e) => setNextId(e.target.value)}
            />
          </label>{" "}
          <label>
            Title{" "}
            <input
              value={nextTitle}
              maxLength={240}
              onChange={(e) => setNextTitle(e.target.value)}
            />
          </label>{" "}
          <button type="submit" disabled={busy || !nextId.trim()}>
            {open ? "Finish and start next" : "Start version"}
          </button>
        </form>
      ) : null}
      <ReviewGates reads={reads} onOpenRecord={onOpenRecord} />
      {status && <VersionDrift reads={reads} onOpenRecord={onOpenRecord} />}
    </Activity>
  );
  return (
    <section className="plan-versions" aria-labelledby="plan-versions-heading">
      <h2 id="plan-versions-heading">Plan versions</h2>
      {error && <p role="alert">{error}</p>}
      {readError && (
        <p role="alert">
          {readError}{" "}
          <button
            type="button"
            className="text-link"
            onClick={() => {
              setReadError("");
              versionSelect.current?.focus();
              readNow(versions.current, read);
            }}
          >
            Retry plan versions
          </button>
        </p>
      )}
      {!loaded && !readError ? (
        <p role="status">Reading plan versions…</p>
      ) : null}
      {content}
    </section>
  );
}
