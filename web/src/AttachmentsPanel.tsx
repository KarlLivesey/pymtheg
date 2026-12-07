// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { z } from "zod";
import { api } from "./api";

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
type Page = z.infer<typeof pageSchema>;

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
  const [page, setPage] = useState<Page | null>(null);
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
  // An attachment is its import source plus its path: two sources may keep
  // files at the same path.
  async function read(source: string, path: string, offset: number) {
    try {
      setPage(
        pageSchema.parse(
          await api(
            "architecture/attachment?revision=" +
              encodeURIComponent(revision) +
              "&source=" +
              encodeURIComponent(source) +
              "&path=" +
              encodeURIComponent(path) +
              "&offset=" +
              offset,
          ),
        ),
      );
    } catch (e) {
      setError(String(e));
    }
  }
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
            onClick={() => void read(a.sourceId, a.path, 0)}
          >
            <strong>{a.path}</strong>
            <small>
              {a.bytes.toLocaleString()} bytes · {stateText[a.state]} · from{" "}
              {a.source}
            </small>
          </button>
        ))}
        {page && (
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
                <p className="muted">
                  From byte {(page.byteOffset ?? 0).toLocaleString()}
                </p>
                <pre>{page.text}</pre>
                {page.nextByteOffset != null && (
                  <button
                    className="button secondary"
                    onClick={() =>
                      void read(page.sourceId, page.path, page.nextByteOffset!)
                    }
                  >
                    Next page
                  </button>
                )}
              </>
            )}
          </section>
        )}
        {error && <p role="alert">{error}</p>}
      </section>
    </details>
  );
}
