// SPDX-License-Identifier: MIT
import { VersionPicker } from "./VersionPicker";

type Mode = "planned" | "existing" | "gaps";

/** Chooses the plan and code versions and the graph view to compare. */
export function ImplementationGraphControls({
  planVersion,
  codeVersion,
  mode,
  pickerRefresh,
  onRefresh,
  onPlanVersion,
  onCodeVersion,
  onMode,
}: {
  planVersion: string;
  codeVersion: string;
  mode: Mode;
  /** Changes whenever the version pickers must reload. */
  pickerRefresh: string;
  onRefresh: () => void;
  onPlanVersion: (id: string) => void;
  onCodeVersion: (id: string) => void;
  onMode: (mode: Mode) => void;
}) {
  return (
    <>
      <div className="implementation-controls">
        <button className="button secondary" onClick={onRefresh}>
          Refresh versions
        </button>
        <VersionPicker
          kind="plan"
          value={planVersion}
          onChange={onPlanVersion}
          refresh={pickerRefresh}
        />
        <VersionPicker
          kind="code"
          value={codeVersion}
          onChange={onCodeVersion}
          refresh={pickerRefresh}
        />
      </div>
      <div
        className="implementation-tabs"
        role="group"
        aria-label="System graph view"
      >
        {(
          [
            ["planned", "Planned system"],
            ["existing", "Existing code"],
            ["gaps", "Implementation gaps"],
          ] as const
        ).map(([id, title]) => (
          <button
            className="button secondary"
            key={id}
            aria-pressed={mode === id}
            onClick={() => onMode(id)}
          >
            {title}
          </button>
        ))}
      </div>
    </>
  );
}
