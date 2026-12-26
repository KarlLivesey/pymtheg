// SPDX-License-Identifier: MIT
import { useMemo, useState } from "react";
import { z } from "zod";
import { usePanelRead } from "./usePanelRead";

const summarySchema = z.object({ count: z.number().int().nonnegative() });
const attachmentSchema = z.object({
  path: z.string(),
  source: z.string(),
  sourceId: z.string(),
  message: z.string().optional(),
  bytes: z.number(),
  sha256: z.string(),
  state: z.enum(["present", "changed", "missing", "outside-project"]),
});
const pageSchema = z.object({
  path: z.string(),
  source: z.string(),
  sourceId: z.string(),
  message: z.string().optional(),
  state: z.enum(["present", "changed", "missing", "outside-project"]),
  text: z.string().nullable(),
  byteOffset: z.number().optional(),
  nextByteOffset: z.number().nullable().optional(),
});
type Attachment = z.infer<typeof attachmentSchema>;

// A page can end early to avoid splitting a UTF-8 character. Keep only
// the offsets we visited so going back checks the file again.
type PagePosition = { offset: number; previous?: PagePosition };

const stateText = {
  present: "present",
  changed: "changed since the import",
  missing: "missing",
  "outside-project": "outside the project",
} as const;

/**
 * The large files the revision's folder imports keep by path, size and
 * SHA-256 (never stored or parsed), with whether each file still holds that
 * content; one is read a 64 KiB page at a time while it does.
 */
export function AttachmentsPanel({ revision }: { revision: string }) {
  const path =
    "architecture/attachments?revision=" + encodeURIComponent(revision);
  // Of another revision the last answer stays until the new one is there.
  const summary = usePanelRead<unknown>(
    path + "&summary=1",
    revision,
    "",
    "summary",
  );
  const count = summarySchema.safeParse(summary.last).data?.count;
  // Keep the list and selected page when collapsed.
  const [opened, setOpened] = useState(false);
  const list = usePanelRead<unknown>(opened ? path : "", revision, "", "list");
  const attachments = useMemo(
    () => attachmentSchema.array().safeParse(list.last).data,
    [list.last],
  );
  const [selection, select] = useState<{
    attachment: Attachment;
    turn?: {
      target: PagePosition;
      from: PagePosition;
      page: z.infer<typeof pageSchema>;
    };
  }>();
  // Picking an attachment always starts a fresh read, even for the same file.
  const file = selection
    ? "architecture/attachment?" +
      new URLSearchParams({
        revision,
        source: selection.attachment.sourceId,
        path: selection.attachment.path,
      }).toString()
    : "";
  const turn = selection?.turn;
  const read = usePanelRead<unknown>(
    selection ? file + "&offset=" + (turn?.target.offset ?? 0) : "",
    selection ?? revision,
    "",
    selection
      ? JSON.stringify([
          selection.attachment.sourceId,
          selection.attachment.path,
          turn?.target.offset ?? 0,
        ])
      : "",
  );
  const busy = !!selection && read.last === undefined && !read.error;
  const result =
    read.last === undefined ? undefined : pageSchema.safeParse(read.last);
  // Until the turn succeeds, navigate from the page still on screen.
  // A reply reporting a changed or missing file replaces that page too.
  const page = result?.data ?? turn?.page;
  const position: PagePosition = turn
    ? result?.success
      ? turn.target
      : turn.from
    : { offset: 0 };
  const next =
    page?.nextByteOffset == null
      ? undefined
      : { offset: page.nextByteOffset, previous: position };
  function move(target?: PagePosition) {
    if (selection && page && target && !busy)
      select({
        attachment: selection.attachment,
        turn: { target, from: position, page },
      });
  }
  const pageError =
    read.error || (result?.error && "Unexpected attachment page.");
  const countError =
    summary.error || (summary.last !== undefined && count === undefined) ? (
      <p role="alert">
        {summary.error || "Unexpected attachment count."}{" "}
        <button className="text-link" onClick={summary.retry}>
          Retry attachment count
        </button>
      </p>
    ) : null;
  if (!count) return countError;
  return (
    <details
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary>Attachments ({count})</summary>
      <section aria-label="Attachments">
        <p>
          Large files a folder import kept by path, size and SHA-256. Their
          content stays in the source folder and is never stored or parsed.
        </p>
        {countError}
        {opened &&
          (list.error || (list.last !== undefined && !attachments) ? (
            <p role="alert">
              {list.error || "Unexpected attachment list."}{" "}
              <button className="text-link" onClick={list.retry}>
                Retry attachment list
              </button>
            </p>
          ) : (
            !attachments && <p role="status">Checking attachments…</p>
          ))}
        {attachments && (
          <AttachmentList
            attachments={attachments}
            selected={selection?.attachment}
            onSelect={(attachment) => select({ attachment })}
          />
        )}
        {busy && <p role="status">Reading attachment…</p>}
        {selection && page && (
          <section className="attachment-page" aria-label="Attachment page">
            <h3 ref={revealAttachment}>
              {page.path} <small>from {page.source}</small>
            </h3>
            {page.text === null ? (
              <p role="status">
                Not readable: the file is {stateText[page.state]}.
                {page.message ? " " + page.message : ""}
              </p>
            ) : (
              <>
                <p className="muted" role="status">
                  From byte {(page.byteOffset ?? 0).toLocaleString()}
                </p>
                <pre key={page.byteOffset}>{page.text}</pre>
                {(!!page.byteOffset || next) && (
                  <div className="attachment-pager">
                    <button
                      className="button secondary"
                      aria-disabled={busy || !position.previous}
                      onClick={() => move(position.previous)}
                    >
                      Previous page
                    </button>
                    <button
                      className="button secondary"
                      aria-disabled={busy || !next}
                      onClick={() => move(next)}
                    >
                      Next page
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        )}
        {pageError && (
          <p role="alert">
            {turn &&
              read.last === undefined &&
              "Could not turn the page. Your place is unchanged. "}
            {pageError}{" "}
            <button className="text-link" onClick={read.retry}>
              Retry attachment
            </button>
          </p>
        )}
      </section>
    </details>
  );
}

const filesPerPage = 25;

// Leave the reader where they are if they moved on while the file loaded.
function revealAttachment(heading: HTMLHeadingElement | null) {
  const selected = heading
    ?.closest("details")
    ?.querySelector(".attachment-files [aria-current]");
  if (heading && selected === document.activeElement)
    heading.scrollIntoView({ block: "nearest" });
}

function AttachmentList({
  attachments,
  selected,
  onSelect,
}: {
  attachments: Attachment[];
  selected: Attachment | undefined;
  onSelect: (attachment: Attachment) => void;
}) {
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const term = query.trim().toLowerCase();
  const matches = term
    ? attachments.filter((a) =>
        [a.path, a.source, a.sourceId].some((value) =>
          value.toLowerCase().includes(term),
        ),
      )
    : attachments;
  const end = Math.min(offset + filesPerPage, matches.length);
  return (
    <>
      {attachments.length > 1 && (
        <label>
          Filter attachments by path or source
          <input
            type="search"
            className="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOffset(0);
            }}
          />
        </label>
      )}
      {(term || matches.length > filesPerPage) && (
        <div className="attachment-pager">
          <span className="muted" role="status">
            {matches.length
              ? `${offset + 1}–${end} of ${matches.length}`
              : "No matching attachments"}
          </span>
          {matches.length > filesPerPage && (
            <>
              <button
                className="text-link"
                aria-disabled={!offset}
                onClick={() => offset && setOffset(offset - filesPerPage)}
              >
                Previous files
              </button>
              <button
                className="text-link"
                aria-disabled={end === matches.length}
                onClick={() => end < matches.length && setOffset(end)}
              >
                Next files
              </button>
            </>
          )}
        </div>
      )}
      <ul
        key={offset + ":" + term}
        className="architecture-rows attachment-files"
        role="list"
        aria-label="Attachment files"
      >
        {matches.slice(offset, end).map((a) => (
          <li key={a.sourceId + "\0" + a.path}>
            <button
              className="architecture-row"
              aria-current={
                (selected?.sourceId === a.sourceId &&
                  selected.path === a.path) ||
                undefined
              }
              onClick={() => onSelect(a)}
            >
              <strong>{a.path}</strong>
              <small>
                {a.bytes.toLocaleString()} bytes · {stateText[a.state]} · from{" "}
                {a.source}
              </small>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
