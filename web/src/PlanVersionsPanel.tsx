// SPDX-License-Identifier: MIT
/** Plan versions: what each version planned, what is built (from code links),
 * the open version's actions, and drift between planned and code connections. */
import { useEffect, useEffectEvent, useRef, useState } from "react";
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
interface Item {
  item: string;
  title: string;
  kind: string;
  group: string;
  state: string;
  reason?: string;
  /** The stored entry as shown; sent back with a drop, carry or replan. */
  entry?: string;
  /** Linked already when planned, and that code has not changed since. */
  unchangedSincePlanned?: true;
  links: { id: string; state: string; identity: string; path: string }[];
  builtThrough?: {
    item: string;
    title: string;
    links: { identity: string; path: string }[];
  }[];
  /** Not built yet: the parts (clauses) it still waits on. */
  missingParts?: { item: string; title: string; state: string }[];
  missingPartsTotal?: number;
  /** Only all its live parts build it. */
  requires?: "parts";
}
interface Status {
  revision: string;
  versions: { id: string; title: string; status: string; items: number }[];
  version: {
    id: string;
    title: string;
    note: string;
    status: "open" | "finished";
    /** Every entry as read: sent back with a finish. */
    entriesDigest?: string;
    progress: Counts;
    groups: { group: string; progress: Counts }[];
    /** Open version: records in the current plan whose linked code is gone. */
    missingCode: Omit<Item, "group" | "state" | "reason">[];
    missingCodeTotal: number;
    items: Item[];
    itemsTotal: number;
    nextOffset: number | null;
  } | null;
  graph: { staleFiles: string[]; complete: boolean } | null;
}
/** The open version's records still to build, in build order. */
interface NextToBuild {
  version: string | null;
  total: number;
  ready: number;
  items: {
    item: string;
    title: string;
    ready: boolean;
    waitsFor: { item: string; title: string; because: string }[];
    location?: { path?: string; symbol?: string };
    cycle?: string[];
  }[];
  cycles: string[][];
}
interface Drift {
  compared: number;
  unplanned: {
    from: string;
    to: string;
    via: { from: string; to: string; kind: string }[];
  }[];
  missing: { from: string; to: string; kind: string; codeKinds?: string[] }[];
  unconfirmed: { from: string; to: string; kind: string; reason: string }[];
  /** The listed records' titles, by record ID. */
  titles?: Record<string, string>;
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
  changes = 0,
  changedAt = 0,
}: {
  onChanged: () => void;
  changes?: number;
  changedAt?: number;
}) {
  const [selected, setSelected] = useState("");
  const [status, setStatus] = useState<Status | null>(null);
  const [drift, setDrift] = useState<Drift | null>(null);
  const [toBuild, setToBuild] = useState<NextToBuild | null>(null);
  // Drift names records by title (by ID when the record has none).
  const named = (id: string) => drift?.titles?.[id] ?? id.replace(/^plan:/, "");
  const [error, setError] = useState("");
  // Why the last read failed, until a read succeeds (a design folder fixed
  // outside Studio, say); a save's own error stays in `error`.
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
  // Items after the first page of the version, read with "Show more records".
  const [moreItems, setMoreItems] = useState<Item[]>([]);
  const [nextItems, setNextItems] = useState<number | null>(null);
  const [addGroup, setAddGroup] = useState("");

  // Completed reads of the versions: the code-index notice reads with each.
  const [reads, setReads] = useState(0);
  // This panel's own saves (and refused stale ones): the record picker starts
  // again with each, so a change made elsewhere keeps what is typed in it.
  const [saves, setSaves] = useState(0);
  const shownFor = useRef(selected);
  const versions = useRef(coalescedRead());
  const read = async () => {
    const version = shownFor.current;
    try {
      const [s, d, n] = await Promise.all([
        api(
          "plan-versions" +
            (version ? "?version=" + encodeURIComponent(version) : ""),
        ),
        api("plan-versions/drift"),
        api("plan-versions/next"),
      ]);
      // Another version was chosen meanwhile: read that one.
      if (version !== shownFor.current) return false;
      setStatus(s as Status);
      setMoreItems([]);
      setNextItems((s as Status).version?.nextOffset ?? null);
      setDrift(d as Drift);
      setToBuild(n as NextToBuild);
      setReads((r) => r + 1);
      setReadError("");
    } catch (e) {
      setReadError(e instanceof Error ? e.message : String(e));
    }
    return true;
  };
  const readSelected = useEffectEvent(() => {
    shownFor.current = selected;
    readNow(versions.current, read);
  });
  useEffect(() => {
    const state = versions.current;
    state.closed = false;
    return () => {
      state.closed = true;
    };
  }, []);
  useEffect(() => readSelected(), [selected]);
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
  // The versions listed are the newest page: the chosen one is always a
  // choice, added from its own details when it is older than that page.
  const choices = status?.versions.some((ver) => ver.id === choice)
    ? (status?.versions ?? [])
    : [
        ...(status?.versions ?? []),
        v?.id === choice ? v : { id: choice, title: "", status: "" },
      ];
  const open = v?.status === "open";
  const bare = (id: string) => id.replace(/^plan:/, "");
  const showMore = () => {
    if (!v || nextItems === null) return;
    api(
      "plan-versions?version=" +
        encodeURIComponent(v.id) +
        "&offset=" +
        nextItems,
    )
      .then((raw) => {
        const page = (raw as Status).version;
        setMoreItems((old) => [...old, ...(page?.items ?? [])]);
        setNextItems(page?.nextOffset ?? null);
      })
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message : String(e)),
      );
  };
  const stale = status?.graph?.staleFiles ?? [];
  const codeIndex = useCodeIndex(reads);
  return (
    <section className="plan-versions" aria-labelledby="plan-versions-heading">
      <h2 id="plan-versions-heading">Plan versions</h2>
      {error || readError ? <p role="alert">{error || readError}</p> : null}
      {!status && !error && !readError ? (
        <p role="status">Reading plan versions…</p>
      ) : null}
      <CodeIndexNotice
        index={codeIndex}
        staleFiles={stale.length}
        onIndexed={() => readNow(versions.current, read)}
      />
      {status?.versions.length ? (
        // One choice of version, however many there are; the view opens on
        // the version the server picks (the open one).
        <div className="version-picker">
          <label htmlFor="plan-version-choice">Version</label>
          <select
            id="plan-version-choice"
            value={choice}
            onChange={(e) => setSelected(e.target.value)}
          >
            {choices.map((ver) => (
              <option key={ver.id} value={ver.id}>
                {ver.id}
                {ver.title ? ` — ${ver.title}` : ""}
                {ver.status ? ` (${ver.status})` : ""}
              </option>
            ))}
          </select>
        </div>
      ) : status ? (
        <p className="muted">No plan version yet.</p>
      ) : null}
      {switching ? <p role="status">Reading version {selected}…</p> : null}
      {v && !switching ? (
        <>
          <h3>
            Version {v.id}
            {v.title ? `: ${v.title}` : ""} ({v.status})
          </h3>
          {v.note ? <p>{v.note}</p> : null}
          <p aria-label="Version progress">{progressText(v.progress)}</p>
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
              {[...v.items, ...moreItems].map((i) => (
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
          {nextItems !== null ? (
            <button className="button secondary" onClick={showMore}>
              Show more records ({nextItems} of {v.itemsTotal} shown)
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
                key={saves}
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
      {status && (open || !status.versions.some((x) => x.status === "open")) ? (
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
                setSelected("");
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
      {toBuild?.version && open && toBuild.version === v?.id ? (
        <section aria-labelledby="plan-next-heading">
          <h3 id="plan-next-heading">Next to build</h3>
          {!toBuild.total ? (
            <p>Nothing is left to build in this version.</p>
          ) : (
            <>
              <p className="muted">
                {toBuild.ready} of {toBuild.total} ready now; each later record
                waits for the ones it names.
              </p>
              <ol aria-label="Next to build">
                {toBuild.items.map((n) => (
                  <li key={n.item}>
                    {n.title || n.item} ({n.item}){" — "}
                    {n.ready
                      ? "ready"
                      : `waits for ${n.waitsFor
                          .map((w) => `${w.title || w.item} (${w.because})`)
                          .join(", ")}`}
                    {n.location?.symbol || n.location?.path
                      ? ` · planned as ${[n.location.symbol, n.location.path && `in ${n.location.path}`].filter(Boolean).join(" ")}`
                      : ""}
                  </li>
                ))}
              </ol>
              {toBuild.total > toBuild.items.length && (
                <p className="muted">
                  {toBuild.total - toBuild.items.length} more.
                </p>
              )}
              {toBuild.cycles.map((c) => (
                <p key={c.join()} role="note">
                  These wait for each other and cannot be ordered:{" "}
                  {c.join(", ")}. Build one first, or change a connection.
                </p>
              ))}
            </>
          )}
        </section>
      ) : null}
      <ReviewGates reads={reads} />
      {drift ? (
        <section aria-labelledby="plan-drift-heading">
          <h3 id="plan-drift-heading">Drift</h3>
          <p className="muted">
            {drift.compared} planned connection
            {drift.compared === 1 ? "" : "s"} between built records compared.
          </p>
          {!drift.unplanned.length &&
          !drift.missing.length &&
          !drift.unconfirmed.length ? (
            <p>
              {drift.compared
                ? "No drift: the code and the plan connect the same records."
                : "Nothing to compare yet: drift needs planned connections between built records."}
            </p>
          ) : (
            <ul aria-label="Drift">
              {drift.unplanned.map((d) => (
                <li key={"u" + d.from + d.to}>
                  Not in the plan: {named(d.from)} – {named(d.to)} (
                  {d.via
                    .map((x) => `${x.kind}: ${x.from} → ${x.to}`)
                    .join("; ")}
                  )
                </li>
              ))}
              {drift.missing.map((d) => (
                <li key={"m" + d.from + d.to}>
                  Not in the code: {named(d.from)} {d.kind} {named(d.to)}
                  {d.codeKinds &&
                    ` (the code shows: ${d.codeKinds.join(", ") || "other links"})`}
                </li>
              ))}
              {drift.unconfirmed.map((d) => (
                <li key={"c" + d.from + d.to}>
                  Cannot confirm: {named(d.from)} {d.kind} {named(d.to)} (
                  {d.reason})
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </section>
  );
}
