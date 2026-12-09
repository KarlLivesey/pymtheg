// SPDX-License-Identifier: MIT
// The Code analysis view: generate stubs or separate contracts from the
// selected run and compare them with a saved contract baseline.
import {
  outputTargetIds,
  outputTargets,
  type OutputMode,
  type ScaffoldBodyMode,
} from "../../src/shared/outputs";
import type { ProjectView, StudioRun } from "../../src/studio/protocol";
import { ImplementationCheck } from "./ImplementationCheck";
import type { Scaffold } from "./useScaffold";

export function ScaffoldView({
  scaffold,
  current,
  projectTargets,
}: {
  scaffold: Scaffold;
  current: StudioRun | null;
  projectTargets: ProjectView["outputTargets"];
}) {
  const report = current?.report ?? null;
  const {
    scaffoldPreview,
    scaffoldMode,
    setScaffoldMode,
    scaffoldDrift,
    setScaffoldDrift,
    scaffoldTarget,
    setScaffoldTarget,
    scaffoldBody,
    setScaffoldBody,
    exportScaffold,
    compareScaffold,
  } = scaffold;
  return (
    <section className="scaffold-export">
      <h2>
        {scaffoldMode === "contracts"
          ? "Keep implementation aligned with the design"
          : "Start implementation from this design"}
      </h2>
      <p>
        {scaffoldMode === "contracts"
          ? "Download data types and an interface to implement in a separate file. Compare a saved baseline to see which contracts changed."
          : "Download types and signatures. Every default stub stops with “Not implemented” when called. This does not generate working business logic."}
      </p>
      <label>
        Output language
        <select
          aria-label="Scaffold language"
          value={scaffoldTarget}
          onChange={(e) => setScaffoldTarget(e.target.value)}
        >
          {(
            projectTargets ??
            outputTargetIds.map((id) => ({
              id,
              label: outputTargets[id].label,
              builtin: true,
            }))
          ).map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Output purpose
        <select
          aria-label="Output purpose"
          value={scaffoldMode}
          onChange={(event) => {
            setScaffoldMode(event.target.value as OutputMode);
            setScaffoldDrift(null);
          }}
        >
          <option value="stubs">Start with stubs</option>
          <option value="contracts">Maintain separate contracts</option>
        </select>
      </label>
      {scaffoldMode === "contracts" && (
        <div>
          <p>
            Keep this generated file separate from handwritten code. Implement
            PymthegContracts in your own file; regenerate the contracts after
            design changes.
          </p>
          {scaffoldTarget === "typescript" ? (
            <p>
              To catch added inputs as well as changed types, add{" "}
              <code>
                export type ContractCheck =
                PymthegImplementation&lt;YourImplementation&gt;;
              </code>{" "}
              in your implementation file and import that type. A bare{" "}
              <code>implements</code> clause does not check exact input lists.
            </p>
          ) : scaffoldTarget === "go" ? (
            <p>
              Add{" "}
              <code>var _ PymthegContracts = (*YourImplementation)(nil)</code>{" "}
              in your implementation file so Go checks the interface.
            </p>
          ) : scaffoldTarget === "rust" ? (
            <p>
              Implement the generated trait; Rust checks its method signatures.
            </p>
          ) : (
            <p>
              Follow this output plugin’s contract integration instructions.
            </p>
          )}
          <p>These checks cover declared interfaces, not business behaviour.</p>
          {current &&
            (scaffoldTarget === "typescript" ||
              scaffoldTarget === "rust" ||
              scaffoldTarget === "go") && (
              <ImplementationCheck
                key={scaffoldTarget}
                runId={current.id}
                target={scaffoldTarget}
              />
            )}
        </div>
      )}
      {scaffoldMode === "stubs" && (
        <label>
          Function bodies
          <select
            aria-label="Scaffold function bodies"
            value={scaffoldBody}
            onChange={(e) =>
              setScaffoldBody(e.target.value as ScaffoldBodyMode)
            }
          >
            <option value="fail-fast">
              Fail fast: Not implemented (compiles)
            </option>
            <option value="empty">Empty bodies (may not compile)</option>
          </select>
        </label>
      )}
      <button
        className="button secondary"
        disabled={!report}
        onClick={() => void exportScaffold(true)}
      >
        Preview types and signatures
      </button>
      <button
        className="button secondary"
        disabled={!report}
        onClick={() => void exportScaffold()}
      >
        {scaffoldMode === "contracts"
          ? "Download contracts"
          : "Download scaffold"}
      </button>
      <button
        className="button secondary"
        disabled={!report}
        onClick={() => void exportScaffold(false, true)}
      >
        Save contract comparison baseline
      </button>
      <label>
        Compare with a saved contract baseline
        <input
          type="file"
          accept=".json"
          disabled={!report}
          onChange={(event) => void compareScaffold(event)}
        />
      </label>
      {scaffoldDrift && (
        <section aria-label="Contract changes">
          {!!report?.diagnostics.some((d) => d.severity === "error") && (
            <p role="alert">
              The current design has errors. Matching signatures do not
              establish a valid design. Resolve the findings before relying on
              these contracts.
            </p>
          )}
          <h3>
            {scaffoldDrift.matches
              ? "Declared contracts match"
              : "Declared contracts changed"}
          </h3>
          {scaffoldDrift.added.map((id) => (
            <p key={id}>Added: {id}</p>
          ))}
          {scaffoldDrift.removed.map((id) => (
            <p key={id}>Removed: {id}</p>
          ))}
          {scaffoldDrift.changed.map((item) => (
            <details key={item.id}>
              <summary>Changed: {item.id}</summary>
              {item.details.map((detail, i) => (
                <p key={i}>{detail}</p>
              ))}
              <details>
                <summary>Inspect exact contract data</summary>
                <h4>Previous contract</h4>
                <pre>{JSON.stringify(JSON.parse(item.before), null, 2)}</pre>
                <h4>Current contract</h4>
                <pre>{JSON.stringify(JSON.parse(item.after), null, 2)}</pre>
              </details>
            </details>
          ))}
          {scaffoldDrift.incomplete.map((item) => (
            <p key={item.name}>
              Unresolved: {item.name} — {item.reason}
            </p>
          ))}
          <p>Signature comparison does not verify implementation behaviour.</p>
        </section>
      )}
      <p className="muted">
        Uses the selected run’s checked contracts. Older restored runs may need
        a fresh check. Other languages are available when the workspace is
        launched with a trusted output plugin.
      </p>
      {scaffoldPreview?.runId === current?.id &&
        scaffoldPreview?.target === scaffoldTarget &&
        scaffoldPreview?.body === scaffoldBody &&
        scaffoldPreview?.mode === scaffoldMode && (
          <div className="scaffold-preview">
            <p>
              {scaffoldPreview.omitted} declarations omitted. Bodies are
              unfinished; no business logic is generated.
            </p>
            <pre>{scaffoldPreview.source}</pre>
          </div>
        )}
    </section>
  );
}
