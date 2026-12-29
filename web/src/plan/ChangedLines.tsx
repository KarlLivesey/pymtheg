// SPDX-License-Identifier: MIT
// The lines that went and those that came in their place.
import { linkedTextChange } from "../../../src/architecture/text-change";

export function ChangedLines({ was, now }: { was: string; now: string }) {
  const { removed, added, truncated } = linkedTextChange(was, now);
  return (
    <>
      <pre className="changed-lines">
        {removed.map((line, i) => (
          <span className="diff-removed" key={`-${i}`}>
            {`− ${line}\n`}
          </span>
        ))}
        {added.map((line, i) => (
          <span className="diff-added" key={`+${i}`}>
            {`+ ${line}\n`}
          </span>
        ))}
      </pre>
      {truncated && (
        <small>Only the first 12,000 letters of each are compared.</small>
      )}
    </>
  );
}
