// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { useChanged } from "./useChanged";
import { api } from "./api";
import {
  workIssuesSchema,
  type ArchitectureEntity,
} from "../../src/architecture/schema";

/** Loads the planning gaps of the shown revision while the work view is open. */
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

export function useArchitectureWork(indexId: string | undefined, view: string) {
  const [workLoading, setWorkLoading] = useState(false);
  const [workRevision, setWorkRevision] = useState<string | null>(null);
  const [workError, setWorkError] = useState("");
  const [workRetry, setWorkRetry] = useState(0);
  const [work, setWork] = useState<
    import("zod").infer<typeof workIssuesSchema>
  >([]);
  // Opening the work view for another revision, or retrying, starts again.
  if (useChanged([indexId, view, workRetry]) && indexId && view === "work") {
    setWork([]);
    setWorkRevision(null);
    setWorkError("");
    setWorkLoading(true);
  }
  useEffect(() => {
    if (!indexId || view !== "work") return;
    const controller = new AbortController();
    void api(
      "architecture/work?revision=" + indexId,
      undefined,
      controller.signal,
    )
      .then((raw) => {
        if (!controller.signal.aborted) {
          setWork(workIssuesSchema.parse(raw));
          setWorkRevision(indexId);
          setWorkLoading(false);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setWorkError(String(error));
          setWorkRevision(indexId);
          setWorkLoading(false);
        }
      });
    return () => controller.abort();
  }, [indexId, view, workRetry]);
  return { work, workLoading, workRevision, workError, setWorkRetry };
}

/** Planning gaps in the stored design, split into authored and imported. */
export function ArchitectureViewWork({
  work: { work, workLoading, workRevision, workError, setWorkRetry },
  indexId,
  byId,
  need,
  visibleCount,
  setVisibleCount,
  setView,
  inspect,
  openDocument,
}: {
  work: ReturnType<typeof useArchitectureWork>;
  indexId: string;
  byId: Map<string, ArchitectureEntity>;
  /** Looks up the records the shown findings name. */
  need: (ids: Iterable<string | undefined>) => void;
  visibleCount: number;
  setVisibleCount: React.Dispatch<React.SetStateAction<number>>;
  setView: (view: string) => void;
  inspect: (id: string) => Promise<void>;
  openDocument: (path: string) => Promise<void>;
}) {
  useEffect(() => {
    need(
      (["authored", "imported"] as const).flatMap((origin) =>
        work
          .filter((issue) => issue.origin === origin)
          .slice(0, visibleCount)
          .flatMap((issue) => [issue.id, issue.target]),
      ),
    );
  }, [work, visibleCount, need]);
  return (
    <section
      className="architecture-import"
      aria-label="Architecture work to review"
    >
      <h2 title="Gaps in the stored design and its evidence. Imported claims have not been proved.">
        What needs attention?
      </h2>
      {workLoading || workRevision !== indexId ? (
        <p role="status">Checking recorded planning gaps…</p>
      ) : workError ? (
        <div role="alert">
          <p>Could not check planning gaps. {workError}</p>
          <button onClick={() => setWorkRetry((n) => n + 1)}>
            Retry planning checks
          </button>
        </div>
      ) : work.length === 0 ? (
        <p>
          No gaps found by these structural checks. This does not establish that
          the architecture is complete.
        </p>
      ) : (
        (["authored", "imported"] as const).map((origin) => {
          const items = work.filter((issue) => issue.origin === origin);
          // Every gap of each kind (the whole list is loaded; "Show more"
          // pages it here): a kind's count and shared message are its own,
          // not its shown page's.
          const everyOfKind = new Map(kindsOf(items));
          // A kind the server reads a page at a time says how many there
          // are in all (`kindTotal`): counts are those totals.
          const totalOf = (all: typeof items) =>
            Math.max(all.length, all[0]!.kindTotal ?? 0);
          const total = [...everyOfKind.values()].reduce(
            (sum, all) => sum + totalOf(all),
            0,
          );
          const content = (
            <>
              {/* Gaps of one kind together: its name, and its message once
                  when every gap of that kind says the same. */}
              {kindsOf(items.slice(0, visibleCount)).map(([kind, gaps]) => {
                const all = everyOfKind.get(kind)!;
                // With some of the kind not here, no advice is claimed shared.
                const count = totalOf(all);
                const shared =
                  count === all.length &&
                  all.every((g) => g.message === all[0]!.message)
                    ? all[0]!.message
                    : "";
                const name = kind.replaceAll("-", " ");
                const label = name.charAt(0).toUpperCase() + name.slice(1);
                return (
                  <section key={kind} aria-label={label}>
                    <h4>
                      {label} ({count})
                    </h4>
                    {shared && <p>{shared}</p>}
                    {count > all.length && (
                      // What is listed, and how many Studio was not sent
                      // (no "Show more" brings those).
                      <p className="muted">
                        {gaps.length} of {count} listed here;{" "}
                        {count - all.length} not read into this view.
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
              {items.length > visibleCount && (
                <button onClick={() => setVisibleCount((n) => n + 100)}>
                  Show more items ({items.length - visibleCount} remaining)
                </button>
              )}
            </>
          );
          return origin === "authored" ? (
            <section key={origin} aria-label="Your planning work">
              <h3>Your planning work ({total})</h3>
              {items.length ? content : <p>No native planning gaps found.</p>}
            </section>
          ) : (
            // Its own heading, so its groups sit under it, not under the
            // planning work above.
            <details key={origin} className="attention-imported">
              <summary>
                <h3>Imported records and mapping gaps ({total})</h3>
              </summary>
              <p>
                These come from imported records. Unresolved type references may
                reflect unsupported catalogue notation; review the original
                documents. They are not proof of defects in your plans.
              </p>
              {content}
            </details>
          );
        })
      )}
    </section>
  );
}
