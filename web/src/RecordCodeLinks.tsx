// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useState } from "react";
import {
  recordCodeLinksSchema,
  type RecordCodeLinks as Links,
} from "../../src/shared/record-code-links";
import { api } from "./api";
import { LinkedCodeDifference } from "./LinkedCodeDifference";
import { LinkCodeSearch } from "./LinkCodeSearch";
import { ReindexCode } from "./ReindexCode";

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
  // Bumped after linking or removing, to read the record's links again.
  const [version, setVersion] = useState(0);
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
  }, [record, version]);
  const [notice, setNotice] = useState("");
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  // Accept a changed link after review (the CLI and MCP refresh).
  const accept = (link: string) =>
    api("architecture/code-links/refresh", { link })
      .then((value) => {
        setNotice((value as { message: string }).message);
        setVersion((v) => v + 1);
      })
      .catch((e: unknown) =>
        setLoaded({
          record,
          error: e instanceof Error ? e.message : String(e),
        }),
      );
  // Accept the link the record's planned location proposes (never automatic).
  const linkProposed = (ref: string) =>
    api("architecture/code-links/add", { record, selector: ref })
      .then((value) => {
        setNotice((value as { message: string }).message);
        setVersion((v) => v + 1);
      })
      .catch((e: unknown) =>
        setLoaded({
          record,
          error: e instanceof Error ? e.message : String(e),
        }),
      );
  const remove = (link: string) =>
    api("architecture/code-links/remove", { link })
      .then(() => setVersion((v) => v + 1))
      .catch((e: unknown) =>
        setLoaded({
          record,
          error: e instanceof Error ? e.message : String(e),
        }),
      );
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
        <>
          <p className="muted">
            No code is linked to this record yet. Link it below, with{" "}
            <code>pymtheg link add</code> or with the MCP tool{" "}
            <code>requirement_links</code>.
          </p>
          {links.proposal?.status === "proposed" && links.proposal.ref ? (
            <p>
              The planned location matches <code>{links.proposal.name}</code> in{" "}
              <code>
                {links.proposal.path}
                {links.proposal.line ? ":" + links.proposal.line : ""}
              </code>
              .{" "}
              <button
                type="button"
                onClick={() => void linkProposed(links.proposal!.ref!)}
              >
                Link {links.proposal.name}
              </button>
            </p>
          ) : (
            links.proposal && (
              <p className="muted">No link proposed: {links.proposal.reason}</p>
            )
          )}
        </>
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
                {link.recordChanged && (
                  <> · this record changed since the link was reviewed</>
                )}{" "}
                <button
                  type="button"
                  className="text-link"
                  onClick={() => void remove(link.id)}
                >
                  Remove link to {link.name}
                </button>
                {(link.state === "changed" ||
                  link.state === "moved" ||
                  link.recordChanged) && (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="text-link"
                      onClick={() => void accept(link.id)}
                    >
                      Accept change to {link.name}
                    </button>
                  </>
                )}
                {link.state === "changed" && (
                  <LinkedCodeDifference link={link.id} />
                )}
              </li>
            ))}
          </ul>
          <p className="muted">
            {links.staleFiles
              ? `${links.staleFiles} source files changed since the last code index; re-index to update these states.`
              : "States are from the last code index."}
          </p>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      <ReindexCode onIndexed={reload} />
      {links && (
        <LinkCodeSearch
          record={record}
          onLinked={() => setVersion((v) => v + 1)}
        />
      )}
    </section>
  );
}
