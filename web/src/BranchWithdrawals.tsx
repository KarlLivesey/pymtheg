// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { withdrawalPageSchema } from "../../src/architecture/acknowledgements";
import type { z } from "zod";
import { api } from "./api";
import { Button } from "./ui/Button";
export function BranchWithdrawals({
  id,
  count,
}: {
  id: string;
  count: number;
}) {
  const [open, setOpen] = useState(false),
    [offset, setOffset] = useState(0);
  // A loaded page or error belongs to the request that produced it; a newer
  // request shows the loading state until its own answer arrives.
  const request = `${id}\u0000${count}\u0000${offset}`;
  const [loaded, setLoaded] = useState<{
    request: string;
    page: z.infer<typeof withdrawalPageSchema> | null;
    error: string;
  } | null>(null);
  const current = loaded?.request === request ? loaded : null;
  const page = current?.page ?? null,
    error = current?.error ?? "";
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void api(
      `architecture/withdrawals?id=${encodeURIComponent(id)}&offset=${offset}`,
      undefined,
      controller.signal,
    )
      .then((raw) => {
        if (!controller.signal.aborted)
          setLoaded({
            request,
            page: withdrawalPageSchema.parse(raw),
            error: "",
          });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setLoaded({ request, page: null, error: String(error) });
      });
    return () => controller.abort();
  }, [id, count, open, offset, request]);
  return (
    <details
      open={open}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        // Reopening reloads the history from scratch.
        if (!next) setLoaded(null);
        setOpen(next);
      }}
    >
      <summary>All withdrawal explanations ({count})</summary>
      <p>
        These reviewers independently withdrew the same acknowledgement. Each
        explanation is retained; none reactivates the review.
      </p>
      {error ? (
        <p role="alert">Could not load withdrawal history: {error}</p>
      ) : !page ? (
        <p role="status">Loading withdrawal explanations…</p>
      ) : (
        <>
          {page.items.map((entry, index) => (
            <article key={offset + index}>
              <p>{entry.reviewer || "Reviewer not recorded"}</p>
              <p>{entry.reason || "No reason recorded"}</p>
              <small>{entry.created || "Date not recorded"}</small>
            </article>
          ))}
          <div>
            {offset > 0 && (
              <Button onClick={() => setOffset(Math.max(0, offset - 20))}>
                Previous explanations
              </Button>
            )}
            {page.nextOffset !== null && (
              <Button onClick={() => setOffset(page.nextOffset!)}>
                Next explanations
              </Button>
            )}
          </div>
        </>
      )}
    </details>
  );
}
