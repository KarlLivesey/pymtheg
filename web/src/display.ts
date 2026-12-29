// SPDX-License-Identifier: MIT
import type { PlanDrift } from "../../src/architecture/plan-drift";

// Text for a value read from an untyped report or edit field: scalars as
// written, structured values as JSON rather than "[object Object]".
export function displayValue(value: unknown): string {
  switch (typeof value) {
    case "string":
      return value;
    case "number":
    case "boolean":
    case "bigint":
    case "undefined":
      return String(value);
    case "symbol":
      return value.toString();
    default:
      return value === null ? "null" : (JSON.stringify(value) ?? "");
  }
}

/** A record's ID as the plan has it, to name it by. */
export const recordId = (id: string) => id.replace(/^plan:/, "");
/** A record's ID as shown beside its title: a readable ID (R1, auth-login)
 * as it is, a long generated one (such as a UUID) cut to its first eight
 * characters, since the title already names the record. */
export function shownRecordId(id: string): string {
  const bare = recordId(id);
  return bare.length > 16 ? bare.slice(0, 8) + "…" : bare;
}

/** A link kind alone can't distinguish a planned call from its reverse. */
export function driftEvidence(
  gap: PlanDrift["missing"][number] | PlanDrift["unconfirmed"][number],
  name: (id: string) => string,
) {
  if (gap.codeRunsOtherWay) {
    const from = name(gap.to);
    const to = name(gap.from);
    const reverse =
      from === to ? "the reverse direction" : `${from} ${gap.kind} ${to}`;
    const other = gap.codeKinds?.filter((kind) => kind !== gap.kind);
    return (
      ` (the code shows ${reverse})` +
      (other?.length ? ` (also linked by ${other.join(", ")})` : "")
    );
  }
  if ("reason" in gap || !gap.codeKinds) return "";
  return ` (the code shows: ${gap.codeKinds.join(", ") || "other links"})`;
}

/** The words, or as many whole ones as `most` letters hold. */
export function shortened(words: string, most: number) {
  // By characters: a sign of two halves is not cut in the middle.
  const all = [...words];
  if (all.length <= most) return words;
  const start = all.slice(0, most).join(""),
    end = start.lastIndexOf(" ");
  return `${end > 0 ? start.slice(0, end) : start}…`;
}
