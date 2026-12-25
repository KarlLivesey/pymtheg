// SPDX-License-Identifier: MIT
// How far the version is: a square for each record while they can be counted
// at a glance, else one bar.
import type { PlanListVersion } from "../../../src/shared/plan-list";
import "./version-progress.css";

const squares = 12;

export function VersionProgress({
  version: { id, title, total, done, unchecked },
  onOpen,
}: {
  version: PlanListVersion;
  onOpen: () => void;
}) {
  return (
    <button type="button" className="version-progress" onClick={onOpen}>
      <span className="version-name">{title || id}</span>
      {total > squares ? (
        <span className="version-bar" aria-hidden="true">
          <span className="done" style={{ flexGrow: done }} />
          <span className="unchecked" style={{ flexGrow: unchecked }} />
          <span style={{ flexGrow: total - done - unchecked }} />
        </span>
      ) : (
        <span className="version-squares" aria-hidden="true">
          {Array.from({ length: total }, (_, i) => (
            <span
              key={i}
              className={
                i < done ? "done" : i < done + unchecked ? "unchecked" : ""
              }
            />
          ))}
        </span>
      )}
      <span className="version-count">
        {done.toLocaleString("en")} of {total.toLocaleString("en")} done
      </span>
    </button>
  );
}
