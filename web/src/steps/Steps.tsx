// SPDX-License-Identifier: MIT
// A flow as one reads it: its steps as sentences, numbered as the text runs,
// those within another set in. Only the chosen one shows what can be changed.
import { useMemo, type ReactNode } from "react";
import {
  addCancellation,
  moveBlock,
  type BlockDocument,
  type BlockSection,
  type DesignBlock,
} from "../../../src/studio/block-document";
import { asSentence } from "../../../src/reporting/sentence";
import { statementLine } from "../../../src/reporting/trace-way";
import type { BlockCards } from "../BlockEditorContext";
import { BlockEditorNote } from "../BlockEditorField";
import { AddStep } from "./AddStep";
import { SentenceText } from "./SentenceText";
import { StepDetail } from "./StepDetail";
import { isOpenQuestion } from "./step-findings";

interface Shown {
  cards: BlockCards;
  document: BlockDocument;
  /** The numbers of the steps, by their IDs. */
  numbers: ReadonlyMap<string, number>;
  /** What was found at a step or a declaration, by its ID. */
  findingsAt: (id: string) => ReactNode;
}

const arrows: Partial<Record<string, -1 | 1>> = { ArrowUp: -1, ArrowDown: 1 };

function numbersOf(sections: readonly BlockSection[]) {
  const numbers = new Map<string, number>();
  const visit = (section: BlockSection) => {
    for (const step of section.blocks) {
      if (step.kind !== "branch") numbers.set(step.id, numbers.size + 1);
      step.sections.forEach(visit);
    }
  };
  sections.forEach(visit);
  return numbers;
}

/** While an edit in it is not checked, a step is said as it is written. */
const Said = ({
  document,
  step,
}: {
  document: BlockDocument;
  step: DesignBlock;
}) =>
  step.says ? (
    <SentenceText parts={asSentence(step.says)} />
  ) : (
    <code>
      {statementLine(document.text.slice(step.span.start, step.span.end))}
    </code>
  );

/** The line one presses to choose a step or a declaration. */
export function Row({
  shown: { cards, document },
  block,
  isOpen,
  says,
  children,
}: {
  shown: Pick<Shown, "cards" | "document">;
  block: DesignBlock;
  /** Also where it is open for another reason than that it was chosen. */
  isOpen?: boolean;
  /** Its words, where they are not one run of text. */
  says?: ReactNode;
  children?: ReactNode;
}) {
  const [chosen, choose] = cards.chosen;
  return (
    <button
      type="button"
      className="step-row"
      data-row={block.id}
      data-block-action="row"
      aria-expanded={isOpen ?? chosen === block.id}
      onClick={() => choose(chosen === block.id ? null : block.id)}
    >
      {children}
      {says ?? (
        <span>
          <Said document={document} step={block} />
        </span>
      )}
    </button>
  );
}

function Step({
  shown,
  step,
  section,
  index,
  children,
}: {
  shown: Shown;
  step: DesignBlock;
  section: BlockSection;
  index: number;
  /** What stands before it in the text. */
  children: ReactNode;
}) {
  const { cards, document, numbers, findingsAt } = shown;
  const [chosen, choose] = cards.chosen;
  const isChosen = chosen === step.id;
  const move = (by: -1 | 1) =>
    void cards.structure((doc) => moveBlock(doc.text, section, index, by), {
      blockId: `${section.id}/${index + by}`,
      action: !isChosen ? "row" : by < 0 ? "up" : "down",
    });
  return (
    <li
      className={`step ${isChosen ? "is-chosen" : ""} ${isOpenQuestion(step) ? "is-open-question" : ""}`}
      data-block-id={step.id}
      onKeyDown={(event) => {
        const by = arrows[event.key];
        const at = event.target as Element;
        // A field or a choice has that key for itself.
        const isOwn =
          at.closest(".step-row, .step-links") &&
          at.closest("[data-block-id]") === event.currentTarget;
        if (!by || !event.altKey || !isOwn || !cards.editable) return;
        event.preventDefault();
        if (section.blocks[index + by]) move(by);
      }}
    >
      {children}
      <Row shown={shown} block={step}>
        <i>{numbers.get(step.id)}</i>
      </Row>
      {step.kind === "unknown" && !isChosen && (
        <button
          type="button"
          className="button secondary step-decide"
          disabled={!cards.editable}
          onClick={(event) => {
            // The button goes, and the focus with it if nobody takes it.
            event.currentTarget.parentElement
              ?.querySelector<HTMLElement>("[data-row]")
              ?.focus();
            choose(step.id);
          }}
        >
          Decide it
        </button>
      )}
      {isChosen && (
        <StepDetail
          cards={cards}
          document={document}
          step={step}
          section={section}
          index={index}
          onMove={move}
        />
      )}
      {findingsAt(step.id)}
      {step.sections.map((inner) => (
        <Part key={inner.id} shown={shown} section={inner} owner={step.id} />
      ))}
    </li>
  );
}

function Part({
  shown,
  section,
  owner,
}: {
  shown: Shown;
  section: BlockSection;
  /** The step it is a part of; else it is that of the flow itself. */
  owner?: string;
}) {
  const { cards, document } = shown;
  const [chosen] = cards.chosen;
  const { blocks, says } = section;
  // Each note starts where the step before it ends.
  const before = (i: number) =>
    blocks[i - 1]?.span.end ?? section.span.start + 1;
  // The innermost part that one is in offers a step, and the flow itself.
  const isOffered =
    !blocks.length ||
    !owner ||
    chosen === owner ||
    blocks.some(({ id }) => id === chosen);
  return (
    <div
      className="step-part"
      role="group"
      aria-label={section.label}
      data-section-id={section.id}
      tabIndex={-1}
    >
      {says && (
        <p className="step-when">
          <SentenceText parts={says} />
        </p>
      )}
      {blocks.length > 0 && (
        <ol role="list">
          {blocks.map((step, i) => (
            <Step
              key={step.id}
              shown={shown}
              step={step}
              section={section}
              index={i}
            >
              <BlockEditorNote
                document={document}
                from={before(i)}
                to={step.span.start}
              />
            </Step>
          ))}
        </ol>
      )}
      <BlockEditorNote
        document={document}
        from={before(blocks.length)}
        to={section.span.end - 1}
      />
      {isOffered && (
        <div className="step-add">
          {!blocks.length && <span>Nothing yet. </span>}
          <AddStep
            cards={cards}
            document={document}
            section={section}
            words={
              owner || says || !blocks.length
                ? "Add a step"
                : "Add a step at the end"
            }
          />
        </div>
      )}
    </div>
  );
}

/** A flow, an operation or a rule. */
export function Steps({
  cards,
  document,
  block,
  findingsAt,
  under,
}: Omit<Shown, "numbers"> & {
  block: DesignBlock;
  /** What stands right below its name. */
  under: ReactNode;
}) {
  const numbers = useMemo(() => numbersOf(block.sections), [block.sections]);
  const shown = { cards, document, numbers, findingsAt };
  const { props, editable, structure } = cards;
  const isFlow = block.kind === "flow",
    id = block.symbolId!;
  return (
    <article
      className={`steps-of ${isFlow ? "is-flow" : ""}`}
      aria-label={block.title}
      data-block-id={block.id}
      tabIndex={-1}
    >
      {isFlow ? (
        <>
          <h3>{block.title}</h3>
          {under}
          <p className="muted">
            <Said document={document} step={block} />
          </p>
        </>
      ) : (
        <Row shown={shown} block={block}>
          <b>{block.title}</b>
        </Row>
      )}
      {(isFlow || cards.chosen[0] === block.id) && (
        <details
          className="step-change"
          {...cards.disclosure(`change/${block.id}`)}
        >
          <summary>Change its inputs, output and rules</summary>
          {/* Exactly what it is given and gives back. */}
          <pre className="visual-note">
            {document.text
              .slice(
                block.span.start,
                block.sections[0]?.span.start ?? block.span.end,
              )
              .trim()}
          </pre>
          <div className="step-links">
            <button
              type="button"
              className="text-link"
              disabled={!editable}
              onClick={() => props.onInterface(id)}
            >
              Edit inputs and output
            </button>
            {block.kind !== "rule" && (
              <button
                type="button"
                className="text-link"
                disabled={!editable}
                onClick={() => props.onOperation(id)}
              >
                {isFlow
                  ? "Edit its rules and what it may cost"
                  : "Edit its rules and what it costs"}
              </button>
            )}
            {block.canAddCancellation && (
              <button
                type="button"
                className="text-link"
                disabled={!editable}
                onClick={() =>
                  void structure((doc) => addCancellation(doc, block), {
                    blockId: `${block.id}/cancel/0`,
                  })
                }
              >
                Add cancellation steps
              </button>
            )}
            <button
              type="button"
              className="text-link"
              onClick={() => props.onText(block.span.start)}
            >
              View text
            </button>
          </div>
        </details>
      )}
      {!isFlow && cards.chosen[0] === block.id && (
        <StepDetail cards={cards} document={document} step={block} />
      )}
      {findingsAt(block.id)}
      {block.sections.map((section) => (
        <Part key={section.id} shown={shown} section={section} />
      ))}
    </article>
  );
}
