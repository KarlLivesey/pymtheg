// SPDX-License-Identifier: MIT
/** Plan versions: what each version planned, what is built (from code links),
 * the open version's actions, and drift between planned and code connections. */
import { useEffect, useState } from "react";
import { api } from "./api";
import { CodeIndexNotice, useCodeIndex } from "./ReindexCode";
import { shownRecordId } from "./display";
import { RecordPicker, type PickedRecord } from "./RecordPicker";

interface Counts {
  total: number;
  planned: number;
  built: number;
  unverified: number;
  dropped: number;
  carried: number;
}
interface Item {
  item: string;
  title: string;
  kind: string;
  group: string;
  state: string;
  reason?: string;
  /** Linked already when planned, and that code has not changed since. */
  unchangedSincePlanned?: true;
  links: { id: string; state: string; identity: string; path: string }[];
  builtThrough?: {
    item: string;
    title: string;
    links: { identity: string; path: string }[];
  }[];
}
interface Status {
  revision: string;
  versions: { id: string; title: string; status: string; items: number }[];
  version: {
    id: string;
    title: string;
    note: string;
    status: "open" | "finished";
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
  planned: "Open",
};
const stateLabel: Record<string, string> = {
  planned: "To build",
  built: "Built",
  unverified: "Cannot be checked",
  dropped: "Dropped",
  carried: "Carried to next",
};
const progressText = (c: Counts) =>
  `${c.built} of ${c.total} built` +
  (c.dropped ? `, ${c.dropped} dropped` : "") +
  (c.carried ? `, ${c.carried} carried` : "") +
  (c.planned + c.unverified ? `, ${c.planned + c.unverified} to build` : "");

/** Plan versions panel. `onChanged` refreshes the surrounding architecture
 * view after a change saves a new plan checkpoint; each count of `changes`
 * (a planning store change made anywhere) reads the versions again. */
export function PlanVersionsPanel({
  onChanged,
  changes = 0,
}: {
  onChanged: () => void;
  changes?: number;
}) {
  const [selected, setSelected] = useState("");
  const [status, setStatus] = useState<Status | null>(null);
  const [drift, setDrift] = useState<Drift | null>(null);
  // Drift names records by title (by ID when the record has none).
  const named = (id: string) => drift?.titles?.[id] ?? id.replace(/^plan:/, "");
  const [error, setError] = useState("");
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
  // Items after the first page of the version, read with "Show more items".
  const [moreItems, setMoreItems] = useState<Item[]>([]);
  const [nextItems, setNextItems] = useState<number | null>(null);
  const [addGroup, setAddGroup] = useState("");

  // Bumped after a change, so the effect reads the new checkpoint.
  const [reads, setReads] = useState(0);
  useEffect(() => {
    let live = true;
    Promise.all([
      api(
        "plan-versions" +
          (selected ? "?version=" + encodeURIComponent(selected) : ""),
      ),
      api("plan-versions/drift"),
    ])
      .then(([s, d]) => {
        if (!live) return;
        setStatus(s as Status);
        setMoreItems([]);
        setNextItems((s as Status).version?.nextOffset ?? null);
        setDrift(d as Drift);
      })
      .catch(
        (e: unknown) =>
          live && setError(e instanceof Error ? e.message : String(e)),
      );
    return () => {
      live = false;
    };
  }, [selected, reads, changes]);

  // Once saved, `done` clears only the fields of the form that asked, so
  // what was typed elsewhere meanwhile (the version may refresh before the
  // save returns) stays.
  const change = async (data: Record<string, unknown>, done = () => {}) => {
    setBusy(true);
    setError("");
    try {
      await api("plan-versions", data);
      done();
      setReads((n) => n + 1);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const v = status?.version ?? null;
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
  const codeIndex = useCodeIndex(changes + reads);
  return (
    <section className="plan-versions" aria-labelledby="plan-versions-heading">
      <h2 id="plan-versions-heading">Plan versions</h2>
      {error ? <p role="alert">{error}</p> : null}
      {!status && !error ? <p role="status">Reading plan versions…</p> : null}
      <CodeIndexNotice
        index={codeIndex}
        staleFiles={stale.length}
        onIndexed={() => setReads((n) => n + 1)}
      />
      {status?.versions.length ? (
        <nav aria-label="Versions" className="tabs">
          {status.versions.map((ver) => (
            <button
              key={ver.id}
              aria-pressed={v?.id === ver.id}
              onClick={() => setSelected(ver.id)}
            >
              {ver.id}
              {ver.title ? ` — ${ver.title}` : ""} ({ver.status})
            </button>
          ))}
        </nav>
      ) : status ? (
        <p className="muted">No plan version yet.</p>
      ) : null}
      {v ? (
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
          <table className="data-table" aria-label="Planned items">
            <thead>
              <tr>
                <th>Item</th>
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
                      {i.state === "dropped" || i.state === "carried" ? (
                        <button
                          disabled={busy}
                          onClick={() =>
                            void change({ action: "replan", item: i.item })
                          }
                        >
                          Plan again
                        </button>
                      ) : i.state !== "built" && marking?.item === i.item ? (
                        <form
                          aria-label={`${marking.action === "drop" ? "Drop" : "Carry"} ${i.item}`}
                          onSubmit={(e) => {
                            e.preventDefault();
                            void change(
                              {
                                action: marking.action,
                                item: i.item,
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
                      ) : i.state !== "built" ? (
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
                          </button>
                        </>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
          {nextItems !== null ? (
            <button className="button secondary" onClick={showMore}>
              Show more items ({nextItems} of {v.itemsTotal} shown)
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
                key={reads}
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
              open ? { action: "finish", next } : { action: "start", ...next },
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
      {drift ? (
        <section aria-labelledby="plan-drift-heading">
          <h3 id="plan-drift-heading">Drift</h3>
          <p className="muted">
            {drift.compared} planned connection
            {drift.compared === 1 ? "" : "s"} between built items compared.
          </p>
          {!drift.unplanned.length &&
          !drift.missing.length &&
          !drift.unconfirmed.length ? (
            <p>
              {drift.compared
                ? "No drift: the code and the plan connect the same items."
                : "Nothing to compare yet: drift needs planned connections between built items."}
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
