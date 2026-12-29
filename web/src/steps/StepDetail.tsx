// SPDX-License-Identifier: MIT
// What can be changed of the chosen step: its fields, what follows its answer,
// its place. An open question is decided here: a step takes its place.
import { listed } from "../../../src/reporting/explain-about";
import {
  appendCallOutcome,
  applyBlockEdit,
  type BlockDocument,
  type BlockSection,
  type DesignBlock,
} from "../../../src/studio/block-document";
import type { BlockCards } from "../BlockEditorContext";
import { BlockEditorField } from "../BlockEditorField";
import { AddStep } from "./AddStep";
import { Called } from "./Called";
import { Kept } from "./Kept";

export function StepDetail({
  cards,
  document,
  step,
  section,
  index = 0,
  onMove,
}: {
  cards: BlockCards;
  document: BlockDocument;
  step: DesignBlock;
  /** Where it stands; a rule or an operation stands nowhere. */
  section?: BlockSection;
  index?: number;
  onMove?: (by: -1 | 1) => void;
}) {
  const { props, editable, structure } = cards;
  const last = (section?.blocks.length ?? 0) - 1;
  return (
    <div className="step-detail">
      {(step.fields.length > 0 || step.called) && (
        <div className="step-fields">
          {step.called && (
            <Called
              cards={cards}
              document={document}
              step={step}
              called={step.called}
            />
          )}
          {step.fields.map((field) => (
            <BlockEditorField
              key={field.id}
              cards={cards}
              document={document}
              field={field}
            />
          ))}
        </div>
      )}
      {step.names?.map((kept) => (
        <Kept
          // Another name or place: what was typed for the old one is done.
          key={`${kept.span.start} ${kept.name}`}
          cards={cards}
          kept={kept}
        />
      ))}
      {step.kind === "unknown" && section && (
        <AddStep
          cards={cards}
          document={document}
          section={section}
          over={{ step, index }}
        />
      )}
      <Answer cards={cards} step={step} section={section} index={index} />
      {section && (
        <div className="step-links">
          <button
            type="button"
            className="text-link"
            disabled={!editable || index === 0}
            data-block-action="up"
            onClick={() => onMove?.(-1)}
          >
            Move up
          </button>
          <button
            type="button"
            className="text-link"
            disabled={!editable || index === last}
            data-block-action="down"
            onClick={() => onMove?.(1)}
          >
            Move down
          </button>
          <button
            type="button"
            className="text-link"
            disabled={!editable}
            onClick={() =>
              void structure(
                (doc) =>
                  applyBlockEdit(doc.text, {
                    span: step.span,
                    expected: doc.text.slice(step.span.start, step.span.end),
                    insert: "",
                  }),
                // To the one that takes its place.
                last > 0
                  ? {
                      blockId: `${section.id}/${Math.min(index, last - 1)}`,
                      action: "row",
                    }
                  : { sectionId: section.id },
              )
            }
          >
            Remove
          </button>
          <button
            type="button"
            className="text-link"
            onClick={() => props.onText(step.span.start)}
          >
            View text
          </button>
        </div>
      )}
    </div>
  );
}

/** What can be done with what a call gives back, where nothing is yet. */
function Answer({
  cards: { editable, structure },
  step,
  section,
  index,
}: {
  cards: BlockCards;
  step: DesignBlock;
  section: BlockSection | undefined;
  index: number;
}) {
  const result = step.callResult;
  if (!result || result.hasOutcomeStep) return null;
  const isWhole = result.outcomeCount === result.outcomes.length;
  const follow = (
    how: "decide" | "handle" | "return",
    words: string,
    isPossible = true,
  ) => (
    <button
      type="button"
      className="button secondary"
      disabled={!editable || !isPossible}
      onClick={() =>
        void structure((doc) => appendCallOutcome(doc, step, how), {
          blockId: section ? `${section.id}/${index + 1}` : step.id,
        })
      }
    >
      {words}
    </button>
  );
  return (
    <div className="step-answer">
      {result.canDecide && follow("decide", "Decide from this result")}
      {result.outcomeCount > 0 &&
        follow(
          "handle",
          isWhole
            ? `Handle ${listed(result.outcomes.map(({ tag }) => tag))}`
            : "Handle each outcome",
          isWhole,
        )}
      {result.canReturn && follow("return", "Return this result")}
      {!isWhole && (
        <small>
          It can end in {result.outcomeCount} ways, too many to add here. Use
          Text for them.
        </small>
      )}
    </div>
  );
}
