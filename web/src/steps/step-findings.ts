// SPDX-License-Identifier: MIT
/** What was found, by the step it stands at. */
import { findingPresenter } from "../../../src/reporting/explain";
import {
  foldedOf,
  groupFindings,
  type FindingGroup,
} from "../../../src/reporting/finding-list";
import type { Report } from "../../../src/reporting/report";
import { asSentence, isLine } from "../../../src/reporting/sentence";
import type {
  BlockDocument,
  DesignBlock,
} from "../../../src/studio/block-document";

const inner = (block: DesignBlock) => [
  ...block.sections.flatMap(({ blocks }) => blocks),
  // The lines of a machine; those of a type stand in its card.
  ...(block.kind === "machine" ? (block.children ?? []) : []),
];

/** A step that is one, or a line of a machine that asks one. */
export const isOpenQuestion = ({ kind, says }: DesignBlock): boolean =>
  kind === "unknown" ||
  (!!says &&
    isLine(says) &&
    asSentence(says).some((part) => part.kind === "open"));

/** The innermost step, or the declaration, that stands at a place. */
export function stepAt(
  blocks: readonly DesignBlock[],
  at: number,
): DesignBlock | undefined {
  const here = blocks.find(({ span }) => span.start <= at && at < span.end);
  return here && (stepAt(inner(here), at) ?? here);
}
export const stepById = (
  blocks: readonly DesignBlock[],
  id: string,
): DesignBlock | undefined => {
  for (const block of blocks) {
    const found = block.id === id ? block : stepById(inner(block), id);
    if (found) return found;
  }
  return undefined;
};

/** A file as the check read it. */
export const textOf = (report: Report, path: string) =>
  report.snapshot.files.find(({ file }) => file === path)?.text;

export function stepFindings(report: Report, document: BlockDocument) {
  const explain = findingPresenter(report),
    isFolded = foldedOf(report);
  const own = report.diagnostics.filter((one) => !isFolded(one));
  /** Those of no step, as a missing import, by "". */
  const at = new Map<string, FindingGroup[]>();
  // Grouped together, so that each has a name of its own on the page.
  for (const { places, ...group } of groupFindings(own, explain, ({ span }) =>
    textOf(report, span.file),
  ))
    for (const place of places) {
      const { finding } = place,
        isHere = finding.span.file === document.file,
        step = isHere ? stepAt(document.blocks, finding.span.start) : undefined;
      // An open question says itself that it is one.
      if (step && isOpenQuestion(step) && finding.about?.kind === "undecided")
        continue;
      const id = step?.id ?? "";
      const here = at.get(id) ?? [];
      const same = here.find(({ title }) => title === group.title);
      at.set(
        id,
        same
          ? here.map((one) =>
              one === same ? { ...one, places: [...one.places, place] } : one,
            )
          : [...here, { ...group, places: [place] }],
      );
    }
  return { explain, at };
}
