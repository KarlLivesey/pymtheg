// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Button } from "./ui/Button";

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
  const [shown, setShown] = useState<{
    to: string;
    comparison: Comparison;
  } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const request = new AbortController(),
      { signal } = request;
    api(
      "architecture/catalogue-revisions?" + query({ revision, path }),
      undefined,
      signal,
    )
      .then((value) => {
        if (signal.aborted) return;
        const found = (value as { revisions: string[] }).revisions;
        setOthers(found);
        setOther((old) => (found.includes(old) ? old : (found[0] ?? "")));
      })
      .catch(() => signal.aborted || setOthers([]));
    return () => request.abort();
  }, [revision, path]);
  // A comparison ends the one before it, and leaving ends them all.
  const comparing = useRef<AbortController>(null);
  useEffect(() => () => comparing.current?.abort(), [revision, path]);
  if (!others.length) return null;
  const read = (to: string, offset: number) => {
    comparing.current?.abort();
    const { signal } = (comparing.current = new AbortController());
    return api(
      "architecture/catalogue-compare?" +
        query({ revision, from: path, to, offset }),
      undefined,
      signal,
    )
      .then((value) => {
        if (signal.aborted) return;
        const page = value as Comparison;
        setError("");
        setShown((before) =>
          offset && before?.to === to
            ? {
                to,
                comparison: {
                  ...page,
                  items: [...before.comparison.items, ...page.items],
                },
              }
            : { to, comparison: page },
        );
      })
      .catch((e: unknown) => {
        if (!signal.aborted)
          setError(e instanceof Error ? e.message : String(e));
      });
  };
  const c = shown?.comparison;
  return (
    <section aria-label="Compare catalogue revisions">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void read(other, 0);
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
      {error && <p role="alert">{error}</p>}
      {c && shown && (
        <>
          <p aria-label="Comparison totals">
            From {path} to {shown.to}: {c.totals.added} added,{" "}
            {c.totals.removed} removed, {c.totals.changed} changed,{" "}
            {c.totals.unchanged} unchanged.
          </p>
          <ul aria-label="Catalogue changes">
            {c.items.map((row) => (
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
          {c.nextOffset !== null && (
            <button
              type="button"
              className="button secondary"
              onClick={() => void read(shown.to, c.nextOffset!)}
            >
              Show more changes
            </button>
          )}
        </>
      )}
    </section>
  );
}
