// SPDX-License-Identifier: MIT
// In the place of a part of Home that is awaited or could not be read.
import { Button } from "../ui/Button";

/** Once what was asked for stands in its place, the focus stays with the part
 * it was in. */
export function keepFocus(node: HTMLElement | null) {
  const part = node?.closest("section");
  return () => {
    if (node?.contains(document.activeElement))
      part?.focus({ preventScroll: true });
  };
}

export function NotRead({
  error,
  rows,
  onRetry,
}: {
  error: string | undefined;
  rows: number;
  onRetry: () => void;
}) {
  if (!error)
    return (
      <div className="home-awaited" role="status" aria-label="Reading…">
        {Array.from({ length: rows }, (_, i) => (
          <span key={i} />
        ))}
      </div>
    );
  return (
    <div className="home-failed" ref={keepFocus}>
      <p>Not read: {error}</p>
      <Button bar onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
