// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import type { z } from "zod";
import { ReadStatus } from "./ReadStatus";
import { AnalysisList } from "./AnalysisList";
import { useChanged } from "./useChanged";
import { api, ApiError } from "./api";
import {
  workPageSchema,
  type ArchitectureEntity,
} from "../../src/architecture/schema";
import { Button } from "./ui/Button";

type WorkPage = z.infer<typeof workPageSchema>;
/** What a page says of all the gaps of one kind. */
type KindSummary = Pick<
  WorkPage["kinds"][number],
  "count" | "kindTotal" | "message"
>;
type Origin = "authored" | "imported";
/** A page asked for: a new object each time, so asking again reads again.
 * A later page carries the first page's `key`: the server refuses it when
 * the issues are no longer made from what the first page was. */
type Ask = { offset: number; key?: string; cancelled?: boolean } | null;
/** One origin's gaps as far as they are read: every kind's count and
 * advice, as the latest page gave them, and the issues of each page read so
 * far; `answered` is the ask the latest answer or failure was for. */
interface OriginWork {
  answered: Ask;
  progress?: { ask: Ask; message: string };
  key: string;
  error: string;
  read: boolean;
  total: number;
  kinds: WorkPage["kinds"];
  items: WorkPage["items"];
  nextOffset: number | null;
}
const unread: OriginWork = {
  answered: null,
  key: "",
  error: "",
  read: false,
  total: 0,
  kinds: [],
  items: [],
  nextOffset: null,
};
const notAsked: Record<Origin, Ask> = { authored: null, imported: null };

/** Items grouped by kind, in the order each kind first appears. */
function kindsOf<T extends { kind: string }>(items: T[]): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(item.kind);
    if (group) group.push(item);
    else groups.set(item.kind, [item]);
  }
  return [...groups];
}

/** Reads `ask`'s page of `origin`'s gaps into `setWork`; the returned
 * function abandons it. With no native gaps, the imported ones are asked
 * for: whether there are any says whether there are gaps at all. */
function readPage(
  revision: string,
  origin: Origin,
  ask: Ask,
  setWork: React.Dispatch<React.SetStateAction<Record<Origin, OriginWork>>>,
  setAsks: React.Dispatch<React.SetStateAction<Record<Origin, Ask>>>,
) {
  if (!ask || ask.cancelled) return;
  const controller = new AbortController();
  void api(
    `architecture/work?revision=${encodeURIComponent(revision)}&origin=${origin}&offset=${ask.offset}&limit=100` +
      (ask.key ? `&key=${encodeURIComponent(ask.key)}` : ""),
    undefined,
    controller.signal,
    (message) => {
      if (!controller.signal.aborted)
        setWork((w) => ({
          ...w,
          [origin]: { ...w[origin], progress: { ask, message } },
        }));
    },
  )
    .then((raw) => {
      if (controller.signal.aborted) return;
      const page = workPageSchema.parse(raw);
      setWork((w) => ({
        ...w,
        [origin]: {
          answered: ask,
          key: page.key,
          error: "",
          read: true,
          total: page.total,
          kinds: page.kinds,
          items: ask.offset ? [...w[origin].items, ...page.items] : page.items,
          nextOffset: page.nextOffset,
        },
      }));
      if (origin === "authored" && page.total === 0)
        setAsks((a) => (a.imported ? a : { ...a, imported: { offset: 0 } }));
    })
    .catch((error) => {
      if (controller.signal.aborted) return;
      // A later page of what changed since the first: what is held is
      // dropped and the first page read again.
      if (ask.offset && error instanceof ApiError && error.status === 409) {
        setWork((w) => ({ ...w, [origin]: unread }));
        setAsks((a) => ({ ...a, [origin]: { offset: 0 } }));
        return;
      }
      setWork((w) => ({
        ...w,
        [origin]: { ...w[origin], answered: ask, error: String(error) },
      }));
    });
  return () => controller.abort();
}

/** Loads the planning gaps of the shown revision while the work view is
 * open, a page at a time from Studio: the native ones at once, the
 * imported ones when their list is opened (or at once when there are no
 * native ones). */
export function useArchitectureWork(indexId: string | undefined, view: string) {
  const [work, setWork] = useState<Record<Origin, OriginWork>>({
    authored: unread,
    imported: unread,
  });
  const [asks, setAsks] = useState<Record<Origin, Ask>>(notAsked);
  // Opening the work view for another revision starts again.
  if (useChanged([indexId, view]) && indexId && view === "work") {
    setWork({ authored: unread, imported: unread });
    setAsks({ authored: { offset: 0 }, imported: null });
  }
  const authoredAsk = asks.authored,
    importedAsk = asks.imported;
  useEffect(
    () =>
      indexId && view === "work"
        ? readPage(indexId, "authored", authoredAsk, setWork, setAsks)
        : undefined,
    [indexId, view, authoredAsk],
  );
  useEffect(
    () =>
      indexId && view === "work"
        ? readPage(indexId, "imported", importedAsk, setWork, setAsks)
        : undefined,
    [indexId, view, importedAsk],
  );
  const stateOf = (origin: Origin) => {
    const ask = asks[origin],
      held = work[origin];
    if (ask?.cancelled) return "cancelled" as const;
    if (ask && held.answered !== ask) return "loading" as const;
    if (held.error) return "failed" as const;
    return held.read ? ("loaded" as const) : ("idle" as const);
  };
  return {
    work,
    stateOf,
    progress: (origin: Origin) => {
      const current = work[origin].progress;
      return current && current.ask === asks[origin]
        ? current.message
        : undefined;
    },
    /** Reads `origin`'s first page, unless it is read or asked for. */
    open: (origin: Origin) =>
      setAsks((a) => (a[origin] ? a : { ...a, [origin]: { offset: 0 } })),
    /** Reads `origin`'s next page. */
    more: (origin: Origin) => {
      const next = work[origin].nextOffset;
      if (next !== null && stateOf(origin) !== "loading")
        setAsks((a) => ({
          ...a,
          [origin]: { offset: next, key: work[origin].key },
        }));
    },
    // A fresh ask aborts the old read. Keep the page offset and key so
    // resuming or retrying never discards the other list or skips a page.
    setCancelled: (origin: Origin, cancelled: boolean) =>
      setAsks((current) => {
        const ask = current[origin];
        return ask ? { ...current, [origin]: { ...ask, cancelled } } : current;
      }),
  };
}

/** Planning gaps in the stored design, split into authored and imported. */
export function ArchitectureViewWork({
  work: { work, stateOf, progress, open, more, setCancelled },
  byId,
  need,
  setView,
  inspect,
  openDocument,
}: {
  work: ReturnType<typeof useArchitectureWork>;
  byId: Map<string, ArchitectureEntity>;
  /** Looks up the records the shown findings name. */
  need: (ids: Iterable<string | undefined>) => void;
  setView: (view: string) => void;
  inspect: (id: string) => Promise<void>;
  openDocument: (path: string) => Promise<void>;
}) {
  useEffect(() => {
    need(
      [...work.authored.items, ...work.imported.items].flatMap((issue) => [
        issue.id,
        issue.target,
      ]),
    );
  }, [work, need]);
  const authored = work.authored;
  function status(origin: Origin) {
    const planning = origin === "authored";
    const checks = planning ? "planning checks" : "imported record checks";
    const resume = () => setCancelled(origin, false);
    switch (stateOf(origin)) {
      case "loading":
        return (
          <ReadStatus
            label={
              progress(origin) ??
              (planning
                ? "Checking recorded planning gaps…"
                : "Checking imported records…")
            }
            onClose={() => setCancelled(origin, true)}
            cancelLabel={`Cancel ${checks}`}
          />
        );
      case "cancelled":
        return (
          <button className="button secondary" onClick={resume}>
            Resume {checks}
          </button>
        );
      case "failed":
        return (
          <ReadStatus
            label={
              planning
                ? "Could not check planning gaps."
                : "Could not check imported records."
            }
            failure={{
              reason: work[origin].error,
              retry: resume,
              retryLabel: `Retry ${checks}`,
            }}
          />
        );
      default:
        return null;
    }
  }
  // A kind's count is all of it, as the server counted it; a kind the
  // server reads a page at a time (`kindTotal`) counts all it has.
  const countOf = (kind: KindSummary) =>
    Math.max(kind.count, kind.kindTotal ?? 0);
  const totalOf = (origin: OriginWork) =>
    origin.kinds.reduce((sum, kind) => sum + countOf(kind), 0);
  const content = (name: Origin, origin: OriginWork) => (
    <>
      {/* Gaps of one kind together: its name, and its message once when
          every gap of that kind says the same. */}
      {kindsOf(origin.items).map(([kind, gaps]) => {
        // Counted by the page that gave them; a kind with no count (never
        // so while pages share a key) counts what is listed.
        const about: KindSummary = origin.kinds.find(
          (k) => k.kind === kind,
        ) ?? { count: gaps.length };
        const count = countOf(about);
        // With some of the kind not given, no advice is claimed shared.
        const shared = count === about.count ? (about.message ?? "") : "";
        const label =
          kind.replaceAll("-", " ").charAt(0).toUpperCase() +
          kind.replaceAll("-", " ").slice(1);
        return (
          <section key={kind} aria-label={label}>
            <h4>
              {label} ({count})
            </h4>
            {shared && <p>{shared}</p>}
            {count > about.count && (
              // What is listed, and how many Studio was not sent (no "Show
              // more" brings those).
              <p className="muted">
                {gaps.length} of {count} listed here; {count - about.count} not
                read into this view.
              </p>
            )}
            <ul className="attention-items" role="list">
              {gaps.map((issue, i) => (
                <li key={i}>
                  <button
                    className="text-link"
                    onClick={() => {
                      setView("records");
                      void inspect(issue.id);
                    }}
                  >
                    {byId.get(issue.id)?.name ?? issue.id}
                  </button>
                  {!shared && <p>{issue.message}</p>}
                  {issue.missingRevisions && (
                    <details>
                      <summary>
                        Missing revisions ({issue.missingRevisions.length})
                      </summary>
                      <AnalysisList
                        label="Missing revisions"
                        rows={issue.missingRevisions}
                      >
                        {(revision) => (
                          <div key={revision}>
                            <code>{revision}</code>
                          </div>
                        )}
                      </AnalysisList>
                    </details>
                  )}
                  {issue.kind === "diverged-target" &&
                    issue.target &&
                    byId.has(issue.target) && (
                      <button
                        className="text-link"
                        onClick={() => {
                          const target = byId.get(issue.target!);
                          if (target) {
                            setView("documents");
                            void openDocument(target.document);
                          }
                        }}
                      >
                        Open tracked copy
                      </button>
                    )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {status(name) ??
        (origin.nextOffset !== null && (
          <Button onClick={() => more(name)}>
            Show more items ({origin.total - origin.items.length} remaining)
          </Button>
        ))}
    </>
  );
  const imported = work.imported;
  return (
    <section
      className="architecture-import"
      aria-label="Architecture work to review"
    >
      <h2 title="Gaps in the stored design and its evidence. Imported claims have not been proved.">
        What needs attention?
      </h2>
      {!authored.read ? (
        status("authored")
      ) : authored.total === 0 &&
        stateOf("imported") === "loaded" &&
        imported.total === 0 ? (
        <p>
          No gaps found by these structural checks. This does not establish that
          the architecture is complete.
        </p>
      ) : (
        <>
          <section aria-label="Your planning work">
            <h3>Your planning work ({totalOf(authored)})</h3>
            {authored.total ? (
              content("authored", authored)
            ) : (
              <p>No native planning gaps found.</p>
            )}
          </section>
          {/* Its own heading, so its groups sit under it, not under the
              planning work above; read when opened. */}
          <details
            className="attention-imported"
            onToggle={(event) => {
              if ((event.target as HTMLDetailsElement).open) open("imported");
            }}
          >
            <summary>
              <h3>
                Imported records and mapping gaps
                {imported.read ? ` (${totalOf(imported)})` : ""}
              </h3>
            </summary>
            <p>
              These come from imported records. Unresolved type references may
              reflect unsupported catalogue notation; review the original
              documents. They are not proof of defects in your plans.
            </p>
            {imported.read && content("imported", imported)}
          </details>
          {/* The first imported page may load with the list collapsed. */}
          {!imported.read && status("imported")}
        </>
      )}
    </section>
  );
}
