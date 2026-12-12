// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { z } from "zod";
import { api } from "./api";
import { usePanelRead } from "./usePanelRead";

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
  const [attachments, setAttachments] = useState<Attachment[] | null>(null);
  const [selection, select] = useState<{
    attachment: Attachment;
    position?: PagePosition;
  }>();
  const [error, setError] = useState("");
  useEffect(() => {
    // A new revision mounts a new panel (keyed by revision), so the list
    // starts empty without resetting it here.
    const request = new AbortController();
    api(
      "architecture/attachments?revision=" + encodeURIComponent(revision),
      undefined,
      request.signal,
    )
      .then((value) => setAttachments(attachmentSchema.array().parse(value)))
      .catch((e: unknown) => {
        if (!(e instanceof Error && e.name === "AbortError"))
          setError(String(e));
      });
    return () => request.abort();
  }, [revision]);
  // Keep the current page while paging within one file. Picking the same
  // attachment again starts a fresh read because its contents can change.
  const file = selection
    ? "architecture/attachment?" +
      new URLSearchParams({
        revision,
        source: selection.attachment.sourceId,
        path: selection.attachment.path,
      }).toString()
    : "";
  const position: PagePosition = selection?.position ?? { offset: 0 };
  const read = usePanelRead<unknown>(
    selection ? file + "&offset=" + position.offset : "",
    selection ?? revision,
    revision,
    file,
  );
  const busy = !!selection && read.data === undefined && !read.error;
  const data = busy && selection.position ? read.last : read.data;
  const result = data === undefined ? undefined : pageSchema.safeParse(data);
  const page = result?.data;
  const next =
    page?.nextByteOffset == null
      ? undefined
      : { offset: page.nextByteOffset, previous: position };
  function move(target?: PagePosition) {
    if (selection && target && !busy)
      select({ ...selection, position: target });
  }
  const pageError = read.error || (!busy && result?.error?.message);
  if (!attachments?.length) return error ? <p role="alert">{error}</p> : null;
  return (
    <details>
      <summary>Attachments ({attachments.length})</summary>
      <section aria-label="Attachments">
        <p>
          Large files a folder import kept by path, size and SHA-256. Their
          content stays in the source folder and is never stored or parsed.
        </p>
        {attachments.map((a) => (
          <button
            key={a.sourceId + "\0" + a.path}
            className="architecture-row"
            aria-current={selection?.attachment === a || undefined}
            onClick={() => select({ attachment: a })}
          >
            <strong>{a.path}</strong>
            <small>
              {a.bytes.toLocaleString()} bytes · {stateText[a.state]} · from{" "}
              {a.source}
            </small>
          </button>
        ))}
        {busy && <p role="status">Reading attachment…</p>}
        {selection && page && (
          <section className="attachment-page" aria-label="Attachment page">
            <h3>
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
