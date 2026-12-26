// SPDX-License-Identifier: MIT
// What is known of a design, in words and as the sign that stands beside a
// line of its text: said here, wherever designs are listed.
import type { DesignKnown, DesignsKnown } from "../../src/studio/protocol";
import { basename, counted } from "./app-helpers";

const checked = {
  check: "checked",
  simulate: "simulated",
  verify: "verified",
} as const;
const running = { simulate: "simulating", verify: "verifying" } as const;

/** "1 fault, 2 worth a look, verifying outer failed: 1 finding in lib.pym, 3
 * checks not settled, not verified since it changed" */
export const saidOf = ({
  findings,
  faults,
  elsewhere,
  unsettled,
  changed,
}: DesignKnown) =>
  [
    faults === null
      ? findings && counted(findings, "finding", "findings")
      : faults && counted(faults, "fault", "faults"),
    faults !== null &&
      findings > faults &&
      `${(findings - faults).toLocaleString("en")} worth a look`,
    ...elsewhere.map(
      (one) =>
        `${running[one.check]} ${one.entry} failed: ${counted(one.findings, "finding", "findings")} in ${one.files.length === 1 ? basename(one.files[0]!) : `${one.files.length} files`}`,
    ),
    unsettled && counted(unsettled, "check", "checks") + " not settled",
    changed.length &&
      `not ${changed.map((kind) => checked[kind]).join(" or ")} since it changed`,
  ]
    .filter(Boolean)
    .join(", ");

export interface DesignWord {
  words: string;
  /** Filled for a fault, hollow for a look, grey for what is of an earlier
   * text; none where there is nothing to see. */
  sign?: "fault" | "look" | "old";
}

/** Says it of any design file. */
export function designWords(
  known: DesignsKnown | undefined,
): (file: string) => DesignWord {
  const designs = new Map(known?.designs.map((one) => [one.file, one])),
    clean = new Set(known?.clean);
  return (file) => {
    const one = designs.get(file);
    if (!one) return { words: clean.has(file) ? "no faults" : "not checked" };
    const sign =
      one.faults || one.elsewhere.length
        ? "fault"
        : one.findings || one.unsettled
          ? "look"
          : "old";
    return { words: saidOf(one), sign };
  };
}
