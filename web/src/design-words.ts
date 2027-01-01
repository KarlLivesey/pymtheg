// SPDX-License-Identifier: MIT
// What is known of a design, in words and as the sign that stands beside a
// line of its text: said here, wherever designs are listed.
import type { DesignKnown, DesignsKnown } from "../../src/studio/protocol";
import { few } from "../../src/shared/project-sentence";
import { basename, counted } from "./app-helpers";

const checked = {
  check: "checked",
  simulate: "simulated",
  verify: "verified",
} as const;
const running = { simulate: "simulating", verify: "verifying" } as const;

/** "1 fault, 2 worth a look"; "3 findings" where it is not known what they
 * are. */
const countOf = ({
  findings,
  faults,
}: Pick<DesignKnown, "findings" | "faults">) =>
  faults === null
    ? findings && counted(findings, "finding", "findings")
    : [
        faults && counted(faults, "fault", "faults"),
        findings > faults &&
          `${(findings - faults).toLocaleString("en")} worth a look`,
      ]
        .filter(Boolean)
        .join(", ");

/** "1 fault, 2 worth a look, verifying outer failed: 1 fault in lib.pym, 3
 * checks not settled, not verified since it changed" */
export const saidOf = (design: DesignKnown) => {
  const { elsewhere, unsettled, changed } = design;
  return [
    countOf(design),
    ...elsewhere.map(
      (one) =>
        `${running[one.check]} ${one.entry}${one.faults ? " failed" : ""}: ${countOf(one)} in ${one.files.length === 1 ? basename(one.files[0]!) : `${one.files.length} files`}`,
    ),
    unsettled && counted(unsettled, "check", "checks") + " not settled",
    changed.length &&
      `not ${changed.map((kind) => checked[kind]).join(" or ")} since it changed`,
  ]
    .filter(Boolean)
    .join(", ");
};

/** "A check of top.pym found one fault here": what is known of a design that
 * has no result of its own; undefined where nothing is. */
export function saidByOthers(
  design: Pick<DesignKnown, "by" | "findings" | "faults"> | undefined,
  /** That was in the text it had before, whoever changed it. */
  isOlder: boolean,
): string | undefined {
  if (!design?.by || !design.findings) return;
  const { by, faults, findings } = design,
    looks = findings - (faults ?? 0);
  const who =
      by.length === 1
        ? `check of ${basename(by[0]!)}`
        : `check of ${few(by.length, "other file", "other files")}`,
    what =
      faults === null
        ? few(findings, "thing", "things")
        : [
            faults && few(faults, "fault", "faults"),
            looks && `${few(looks, "thing", "things")} worth a look`,
          ]
            .filter(Boolean)
            .join(" and ");
  return `${isOlder ? "Before this file changed, a" : "A"} ${who} found ${what} here`;
}

export interface DesignWord {
  words: string;
  /** Filled for a fault, hollow for a look, grey for what is of an earlier
   * text; none where there is nothing to see, or a check kept by an earlier
   * version does not say what it found. */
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
    const words = saidOf(one),
      found = [one, ...one.elsewhere];
    if (found.some(({ faults }) => faults)) return { words, sign: "fault" };
    if (found.some(({ faults }) => faults === null)) return { words };
    const isLook = found.some(({ findings }) => findings) || one.unsettled;
    return { words, sign: isLook ? "look" : "old" };
  };
}
