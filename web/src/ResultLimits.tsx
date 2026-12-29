// SPDX-License-Identifier: MIT
// What a result does not prove, said where it is read.

const limits = {
  check:
    "What is unknown or cannot be checked stays in sight. A check that has finished is no proof that the design is right everywhere.",
  gone: "A finding that is gone in the next run does not prove that what it found is fixed.",
  arrows:
    "The arrows follow calls and declared dependencies. They do not prove that all that uses a part breaks when it changes.",
  work: "Work is counted from the structure of the design, under the assumptions it declares. It does not predict how long anything takes.",
} as const;
type Limit = keyof typeof limits;

export const ResultLimit = ({ of }: { of: Limit }) => (
  <p className="muted">{limits[of]}</p>
);

/** Several, folded: what was found comes first. */
export const ResultLimits = ({ of }: { of: readonly Limit[] }) => (
  <details>
    <summary>What a check does not prove</summary>
    <ul>
      {of.map((one) => (
        <li key={one}>{limits[one]}</li>
      ))}
    </ul>
  </details>
);
