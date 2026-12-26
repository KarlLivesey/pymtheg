// SPDX-License-Identifier: MIT
import { useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { RecordPicker } from "./RecordPicker";
import { readReviewList, reviewListText } from "./review-list";
import { isComposing } from "./search-keys";
import { Button } from "./ui/Button";
import { SaveButton } from "./SaveButton";

/** A gate's definition as `define` takes it (plan_versions review). */
export interface GateDefinition {
  id: string;
  title: string;
  targets: string[];
  criteria: { id: string; title: string; max: number }[];
  threshold: number;
  targetThresholds?: Record<string, number>;
  reviewers: number;
  inputs: string[];
}

const invalidList =
  "Use double quotes around each ID or path containing a comma.";

/** Search independently of the form so typing a query needn't rebuild the
 * threshold choices for a large gate. */
function TargetSearch({ add }: { add: (id: string) => void }) {
  const [query, setQuery] = useState("");
  return (
    <div
      onKeyDown={(e) => {
        if (isComposing(e)) return;
        // Enter on a result picks it. Enter in the search must not save.
        if (e.key === "Enter" && e.target instanceof HTMLInputElement)
          e.preventDefault();
      }}
    >
      <RecordPicker
        label="Find a review target"
        scope="planning"
        value={query}
        onChange={setQuery}
        onPick={(record) => {
          add(record.id.replace(/^plan:/, ""));
          setQuery("");
        }}
      />
    </div>
  );
}

/**
 * Adds a review gate, or edits one (`gate`): its name, the planning records
 * it reviews, the criteria a reviewer scores each on, the points a target
 * needs, how many independent reviewers it needs and the design documents
 * under review. Saved as the `define` review change, as MCP saves it; the
 * server refuses an edit while the current round has scores.
 */
export function ReviewGateForm({
  gate,
  busy,
  onSave,
  onCancel,
}: {
  gate: GateDefinition | null;
  busy: boolean;
  onSave: (definition: GateDefinition) => void;
  onCancel: () => void;
}) {
  const [id, setId] = useState(gate?.id ?? ""),
    [title, setTitle] = useState(gate?.title ?? ""),
    [targets, setTargets] = useState(() => reviewListText(gate?.targets ?? [])),
    [criteria, setCriteria] = useState(
      (gate?.criteria ?? [{ id: "", title: "", max: 5 }]).map((c) => ({
        ...c,
        max: String(c.max),
      })),
    ),
    [threshold, setThreshold] = useState(String(gate?.threshold ?? "")),
    [reviewers, setReviewers] = useState(String(gate?.reviewers ?? 1)),
    [inputs, setInputs] = useState(() => reviewListText(gate?.inputs ?? []));
  const [selected, setSelected] = useState("");
  const [overrides, setOverrides] = useState(
    () =>
      new Map(
        Object.entries(gate?.targetThresholds ?? {}).map(([key, n]) => [
          key,
          String(n),
        ]),
      ),
  );
  const targetIds = readReviewList(targets);
  const paths = readReviewList(inputs);
  const choices = new Set(targetIds);
  const target = choices.has(selected) ? selected : "";
  const most = criteria.reduce((sum, c) => sum + Number(c.max), 0);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!targetIds || !paths) return;
    // Keep drafts while the target list is being typed, but only save the
    // thresholds of records still in the gate.
    const thresholds = new Map<string, number>();
    for (const [key, raw] of overrides) {
      if (!choices.has(key)) continue;
      const points = Number(raw);
      if (!Number.isInteger(points) || points < 0 || points > most) {
        // The browser can only validate the target currently in the field.
        flushSync(() => setSelected(key));
        e.currentTarget.reportValidity();
        return;
      }
      thresholds.set(key, points);
    }
    onSave({
      id: id.trim(),
      title: title.trim(),
      targets: targetIds,
      criteria: criteria.map((c) => ({
        id: c.id.trim(),
        title: c.title.trim(),
        max: Number(c.max),
      })),
      threshold: Number(threshold),
      ...(thresholds.size
        ? { targetThresholds: Object.fromEntries(thresholds) }
        : {}),
      reviewers: Number(reviewers),
      inputs: paths,
    });
  };
  const setCriterion = (i: number, field: "id" | "title" | "max", v: string) =>
    setCriteria(criteria.map((c, j) => (j === i ? { ...c, [field]: v } : c)));
  return (
    <form
      aria-label={gate ? `Edit review gate ${gate.id}` : "Add review gate"}
      className="review-gate-form"
      onSubmit={submit}
    >
      <label>
        Gate name{" "}
        <input
          required
          maxLength={60}
          disabled={busy || !!gate}
          value={id}
          onChange={(e) => setId(e.target.value)}
        />
      </label>{" "}
      <label>
        Title{" "}
        <input
          maxLength={240}
          disabled={busy}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <fieldset disabled={busy}>
        <legend>Review targets</legend>
        <p>
          Each round freezes the selected records’ content, evidence and links.
          A change to a listed document affects every target.
        </p>
        <p>Use double quotes around IDs or document paths containing commas.</p>
        <label>
          Planning records reviewed (IDs, comma-separated){" "}
          <input
            required
            ref={(el) => el?.setCustomValidity(targetIds ? "" : invalidList)}
            value={targets}
            onChange={(e) => setTargets(e.target.value)}
          />
        </label>
        {targetIds && (
          <TargetSearch
            add={(key) => {
              if (!choices.has(key))
                setTargets(reviewListText([...targetIds, key]));
            }}
          />
        )}
      </fieldset>
      <fieldset disabled={busy}>
        <legend>Criteria</legend>
        {criteria.map((c, i) => (
          <div key={i}>
            <label>
              Criterion ID{" "}
              <input
                required
                maxLength={60}
                value={c.id}
                onChange={(e) => setCriterion(i, "id", e.target.value)}
              />
            </label>{" "}
            <label>
              Criterion title{" "}
              <input
                required
                maxLength={240}
                value={c.title}
                onChange={(e) => setCriterion(i, "title", e.target.value)}
              />
            </label>{" "}
            <label>
              Most points{" "}
              <input
                type="number"
                required
                min={1}
                max={1000}
                step={1}
                value={c.max}
                onChange={(e) => setCriterion(i, "max", e.target.value)}
              />
            </label>{" "}
            {criteria.length > 1 && (
              <Button
                type="button"
                onClick={() => setCriteria(criteria.filter((_, j) => j !== i))}
              >
                Remove criterion
              </Button>
            )}
          </div>
        ))}
        <Button
          type="button"
          onClick={() =>
            setCriteria([...criteria, { id: "", title: "", max: "5" }])
          }
        >
          Add criterion
        </Button>
      </fieldset>
      <label>
        Points a target needs{" "}
        <input
          type="number"
          required
          min={0}
          max={most}
          step={1}
          disabled={busy}
          value={threshold}
          onChange={(e) => setThreshold(e.target.value)}
        />
      </label>{" "}
      <fieldset disabled={busy || !choices.size}>
        <legend>Individual thresholds (optional)</legend>
        <label>
          Threshold target{" "}
          <select value={target} onChange={(e) => setSelected(e.target.value)}>
            <option value="">Choose a target</option>
            {[...choices].map((key) => (
              <option key={key} value={key}>
                {key}
                {overrides.has(key) ? ` (${overrides.get(key)} points)` : ""}
              </option>
            ))}
          </select>
        </label>{" "}
        <label>
          Points for this target{" "}
          <input
            type="number"
            min={0}
            max={most}
            step={1}
            disabled={!target}
            value={overrides.get(target) ?? ""}
            onChange={(e) => {
              const next = new Map(overrides);
              if (e.target.value === "") next.delete(target);
              else next.set(target, e.target.value);
              setOverrides(next);
            }}
          />
        </label>{" "}
        Leave blank to use the gate default.
      </fieldset>
      <label>
        Independent reviewers{" "}
        <input
          type="number"
          required
          min={1}
          max={20}
          step={1}
          disabled={busy}
          value={reviewers}
          onChange={(e) => setReviewers(e.target.value)}
        />
      </label>
      <label>
        Design documents under review (paths, comma-separated){" "}
        <input
          required
          disabled={busy}
          ref={(el) => el?.setCustomValidity(paths ? "" : invalidList)}
          value={inputs}
          onChange={(e) => setInputs(e.target.value)}
        />
      </label>
      <SaveButton type="submit" look="primary" disabled={busy}>
        {gate ? "Save review gate" : "Add review gate"}
      </SaveButton>{" "}
      <button
        type="button"
        className="button secondary"
        disabled={busy}
        onClick={onCancel}
      >
        Cancel
      </button>
    </form>
  );
}
