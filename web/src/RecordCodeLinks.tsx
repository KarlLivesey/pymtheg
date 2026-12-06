// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import {
  recordCodeLinksSchema,
  type RecordCodeLinks as Links,
} from "../../src/shared/record-code-links";
import { api } from "./api";
import { LinkedCodeDifference } from "./LinkedCodeDifference";

const stateLabel: Record<string, string> = {
  ok: "unchanged",
  changed: "code changed",
  moved: "moved",
  ambiguous: "ambiguous",
  missing: "not found",
  unverifiable: "cannot be checked",
};

/** A planning record's requirement links to code (made with `pymtheg link` or MCP). */
export function RecordCodeLinks({ record }: { record: string }) {
  // Keyed by record, so a newly selected record shows "Reading" until its answer arrives.
  const [loaded, setLoaded] = useState<{
    record: string;
    links?: Links;
    error?: string;
  } | null>(null);
  useEffect(() => {
    let live = true;
    api("architecture/code-links?record=" + encodeURIComponent(record))
      .then(
        (value) =>
          live &&
          setLoaded({ record, links: recordCodeLinksSchema.parse(value) }),
      )
      .catch(
        (e: unknown) =>
          live &&
          setLoaded({
            record,
            error: e instanceof Error ? e.message : String(e),
          }),
      );
    return () => {
      live = false;
    };
  }, [record]);
  const current = loaded?.record === record ? loaded : null,
    links = current?.links ?? null,
    error = current?.error ?? "";
  return (
    <section aria-labelledby="record-code-links">
      <h3 id="record-code-links">Linked code</h3>
      {error ? (
        <p role="alert">Linked code could not be read: {error}</p>
      ) : !links ? (
        <p role="status">Reading linked code…</p>
      ) : !links.links.length ? (
        <p className="muted">
          No code is linked to this record. Link it with{" "}
          <code>pymtheg link add</code> or the MCP tool{" "}
          <code>requirement_links</code>.
        </p>
      ) : (
        <>
          <ul>
            {links.links.map((link) => (
              <li key={link.id}>
                <code>{link.name}</code> ({link.kind}) in{" "}
                <code>
                  {link.path}
                  {link.line ? ":" + link.line : ""}
                </code>{" "}
                — <strong>{stateLabel[link.state] ?? link.state}</strong>
                {link.state !== "ok" && <> · {link.message}</>}
                {link.state === "changed" && (
                  <LinkedCodeDifference link={link.id} />
                )}
              </li>
            ))}
          </ul>
          <p className="muted">
            {links.staleFiles
              ? `${links.staleFiles} source files changed since the last code index; run pymtheg link check to update these states.`
              : "States are from the last code index; pymtheg link check re-indexes and checks."}
          </p>
        </>
      )}
    </section>
  );
}
