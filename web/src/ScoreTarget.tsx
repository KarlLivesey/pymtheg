// SPDX-License-Identifier: MIT
import { useState } from "react";
import type { GateDefinition } from "./ReviewGateForm";
import { Button } from "./ui/Button";
import { SaveButton } from "./SaveButton";

export function ImportedCopy({ busy }: { busy: boolean }) {
  return (
    <label>
      <input type="checkbox" name="useImportedCopy" required disabled={busy} />I
      reviewed the imported copy despite local changes
    </label>
  );
}

interface ScoringGate {
  id: string;
  round: number;
  frozenAt: string;
  criteria: GateDefinition["criteria"];
}

/** Each target keeps its own draft and the round the reviewer saw. */
export function ScoreTarget({
  gate,
  target,
  available,
  busy,
  sourceChanged,
  onSave,
}: {
  gate: ScoringGate;
  target: string;
  available: boolean;
  busy: boolean;
  sourceChanged: boolean;
  onSave: (score: unknown, done: () => void) => void;
}) {
  const [started, setStarted] = useState<ScoringGate | null>(null);
  if (started === null)
    return available ? (
      <Button
        disabled={busy}
        onClick={() =>
          setStarted({
            id: gate.id,
            round: gate.round,
            frozenAt: gate.frozenAt,
            criteria: gate.criteria,
          })
        }
      >
        Score
      </Button>
    ) : null;
  const changed =
    !available ||
    started.round !== gate.round ||
    started.frozenAt !== gate.frozenAt;
  const close = () => setStarted(null);
  return (
    <form
      aria-label={`Score ${target}`}
      aria-busy={busy}
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || changed) return;
        const fields = new FormData(e.currentTarget);
        const reviewer = fields.get("reviewer");
        const evidence = fields.get("evidence");
        if (typeof reviewer !== "string" || typeof evidence !== "string")
          return;
        onSave(
          {
            ...(fields.has("useImportedCopy") ? { useImportedCopy: true } : {}),
            op: "score",
            gate: started.id,
            target,
            round: started.round,
            expectedFrozenAt: started.frozenAt,
            reviewer: reviewer.trim(),
            points: Object.fromEntries(
              started.criteria.map(({ id }) => [
                id,
                Number(fields.get("points:" + id)),
              ]),
            ),
            ...(evidence.trim() ? { evidence: evidence.trim() } : {}),
          },
          close,
        );
      }}
    >
      {changed && (
        <p role="alert">
          This target or round changed. Cancel and review it again before
          scoring.
        </p>
      )}
      <label>
        Reviewer{" "}
        <input
          name="reviewer"
          required
          maxLength={120}
          autoFocus
          disabled={busy}
        />
      </label>
      {started.criteria.map((c) => (
        <label key={c.id}>
          {" "}
          {c.title} (0–{c.max}){" "}
          <input
            name={"points:" + c.id}
            type="number"
            min={0}
            max={c.max}
            step={1}
            required
            disabled={busy}
          />
        </label>
      ))}{" "}
      <label>
        Evidence <input name="evidence" maxLength={10000} disabled={busy} />
      </label>{" "}
      {sourceChanged && <ImportedCopy busy={busy} />}
      <SaveButton type="submit" disabled={busy || changed}>
        Save scores
      </SaveButton>{" "}
      <Button type="button" disabled={busy} onClick={close}>
        Cancel
      </Button>
    </form>
  );
}
