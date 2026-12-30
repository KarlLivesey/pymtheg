// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { api } from "./api";
import { useRead } from "./home/useRead";
import { Button } from "./ui/Button";
import { usePages } from "./ui/usePages";

interface Side {
  id: string;
  name: string;
  status: string;
}
interface Row {
  stableId: string;
  kind: string;
  change: "added" | "removed" | "changed";
  from: Side | null;
  to: Side | null;
  renamed?: boolean;
  statusChanged?: boolean;
  changedIn?: "content" | "relationships" | "both";
  fields?: { path: string }[];
  edgesAdded?: string[];
  edgesRemoved?: string[];
}
interface Comparison {
  totals: {
    added: number;
    removed: number;
    changed: number;
    unchanged: number;
  };
  items: Row[];
  nextOffset: number | null;
}

const query = (values: Record<string, string | number>) =>
  Object.entries(values)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("&");

/** A catalogue document compared with another revision of the same
 * catalogue, by stable function and type ID, a page at a time. Shown only
 * when the document has other revisions. */
export function CatalogueCompare({
  revision,
  path,
}: {
  revision: string;
  path: string;
}) {
  const [others, setOthers] = useState<string[]>([]);
  const [other, setOther] = useState("");
  /** The one asked for last: an answer about another is dropped. */
  const [{ to, round }, setAsked] = useState({ to: "", round: 0 });
  const pathOf = (to: string, offset: number) =>
    "architecture/catalogue-compare?" +
    query({ revision, from: path, to, offset });
  const { value: c, error } = useRead<Comparison>(
    to ? pathOf(to, 0) : null,
    round,
    // What is there stays while a newer version of the plan is read.
    `${path} ${to}`,
  );
  const more = usePages(c, ({ nextOffset }) =>
    nextOffset === null ? undefined : pathOf(to, nextOffset),
  );
  useEffect(() => {
    let live = true;
    api("architecture/catalogue-revisions?" + query({ revision, path }))
      .then((value) => {
        if (!live) return;
        const found = (value as { revisions: string[] }).revisions;
        setOthers(found);
        setOther((old) => (found.includes(old) ? old : (found[0] ?? "")));
      })
      .catch(() => live && setOthers([]));
    return () => {
      live = false;
    };
  }, [revision, path]);
  if (!others.length) return null;
  return (
    <section aria-label="Compare catalogue revisions">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setAsked({ to: other, round: round + 1 });
        }}
      >
        <label>
          Compare with revision{" "}
          <select value={other} onChange={(e) => setOther(e.target.value)}>
            {others.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </label>{" "}
        <Button type="submit">Compare</Button>
      </form>
      {(error || more.error) && <p role="alert">{error || more.error}</p>}
      {c && (
        <>
          <p aria-label="Comparison totals">
            From {path} to {to}: {c.totals.added} added,{" "}
            {c.totals.removed} removed, {c.totals.changed} changed,{" "}
            {c.totals.unchanged} unchanged.
          </p>
          <ul aria-label="Catalogue changes">
            {more.pages
              .flatMap(({ items }) => items)
              .map((row) => (
                <li key={row.stableId}>
                  <code>{row.stableId}</code> {row.kind} {row.change}
                  {row.from && row.to && row.renamed
                    ? `: renamed ${row.from.name} → ${row.to.name}`
                    : `: ${(row.to ?? row.from)!.name}`}
                  {row.statusChanged &&
                    ` · status ${row.from!.status} → ${row.to!.status}`}
                  {row.fields?.length
                    ? ` · fields ${row.fields.map((f) => f.path).join(", ")}`
                    : ""}
                  {row.edgesAdded?.length
                    ? ` · added ${row.edgesAdded.join(", ")}`
                    : ""}
                  {row.edgesRemoved?.length
                    ? ` · removed ${row.edgesRemoved.join(", ")}`
                    : ""}
                  {row.changedIn ? ` · changed in: ${row.changedIn}` : ""}
                </li>
              ))}
          </ul>
          {more.hasMore && (
            <button
              type="button"
              className="button secondary"
              aria-disabled={more.isAwaited}
              onClick={more.readOn}
            >
              Show more changes
            </button>
          )}
        </>
      )}
    </section>
  );
}
