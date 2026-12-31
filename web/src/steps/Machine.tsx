// SPDX-License-Identifier: MIT
// A machine as one reads it: what it keeps, what can happen, what must hold,
// a sentence for each. Only the chosen one shows what can be changed.
import { useMemo, type ReactNode } from "react";
import type {
  BlockDocument,
  DesignBlock,
} from "../../../src/studio/block-document";
import type { BlockCards } from "../BlockEditorContext";
import { BlockEditorField, BlockEditorNote } from "../BlockEditorField";
import {
  isUntried,
  machineStanding,
} from "../../../src/reporting/machine-standing";
import { isLine, type LineParts } from "../../../src/reporting/sentence";
import { Tick } from "../ui/Tick";
import { AddLine, ChangeMore } from "./AddLine";
import { SentenceText } from "./SentenceText";
import { isOpenQuestion } from "./step-findings";
import { StateRange } from "./StateRange";
import { Row } from "./Steps";
import "./machine.css";

const groups = [
  {
    words: "What it keeps",
    kinds: ["parameter", "state-value"],
    add: { kind: "state", words: "Add something it keeps" },
  },
  {
    words: "What can happen",
    kinds: ["clock", "event"],
    add: { kind: "event", words: "Add something that can happen" },
  },
  {
    words: "What must always hold",
    kinds: ["invariant"],
    add: { kind: "invariant", words: "Add something that must hold" },
  },
  { words: "What must happen sooner or later", kinds: ["eventually"] },
] as const;

export function Machine({
  cards,
  document,
  block,
  findingsAt,
  isCurrent,
  note,
  isToldAbove,
}: {
  cards: BlockCards;
  document: BlockDocument;
  block: DesignBlock;
  findingsAt: (id: string) => ReactNode;
  /** The report is of the text as it is now. */
  isCurrent: boolean;
  /** What stands right below its name: what is before it in the text, and for
   * the first what the check found. */
  note: ReactNode;
  /** That says already that its states have not been tried. */
  isToldAbove: boolean;
}) {
  const children = block.children ?? [],
    { report } = cards.props,
    { symbolId } = block;
  const stands = useMemo(
    () =>
      isCurrent && report && symbolId
        ? machineStanding(report, symbolId)
        : null,
    [isCurrent, report, symbolId],
  );
  /** Where the note before a line begins: after what stands before it, and
   * for the first one after the bracket. */
  const before = ({ kind, span }: DesignBlock) => {
    if (kind === "parameter") return span.start;
    const ends = children
      .filter((one) => one.span.end <= span.start)
      .map((one) => ({ at: one.span.end, isFixed: one.kind === "parameter" }))
      .sort((a, b) => a.at - b.at);
    const last = ends.at(-1);
    return last && !last.isFixed
      ? last.at
      : document.text.indexOf("{", last?.at ?? block.span.start) + 1;
  };
  return (
    <article
      className="steps-of is-flow machine"
      aria-label={block.title}
      data-block-id={block.id}
      tabIndex={-1}
    >
      <h3>{block.title}</h3>
      {note}
      {stands && !(isToldAbove && isUntried(stands)) && (
        <p className="machine-stands">
          {stands.broken && <strong>{stands.broken}</strong>} {stands.rest}
        </p>
      )}
      {findingsAt(block.id)}
      {groups.map((group) => {
        const { words } = group,
          kinds: readonly string[] = group.kinds,
          lines = children.filter(({ kind }) => kinds.includes(kind)),
          add = !cards.props.readonly && "add" in group && group.add;
        return (
          (lines.length > 0 || add) && (
            <div
              key={words}
              className={`machine-part ${kinds.includes("event") ? "has-changes" : kinds.includes("state-value") ? "keeps" : ""}`}
              role="group"
              aria-label={words}
            >
              <h4>{words}</h4>
              <ul role="list">
                {lines.map((one) => (
                  <Line
                    key={one.id}
                    cards={cards}
                    document={document}
                    line={one}
                    findings={findingsAt(one.id)}
                    hasHeld={
                      !!one.propertyId && !!stands?.held.has(one.propertyId)
                    }
                  >
                    <BlockEditorNote
                      document={document}
                      from={before(one)}
                      to={one.span.start}
                    />
                  </Line>
                ))}
              </ul>
              {add && (
                <AddLine
                  cards={cards}
                  machine={block}
                  kind={add.kind}
                  words={add.words}
                  target={`${block.id}/${add.kind}/${lines.filter(({ id }) => id.startsWith(`${block.id}/${add.kind}/`)).length}`}
                />
              )}
            </div>
          )
        );
      })}
    </article>
  );
}

/** In columns where there is room, and else one sentence: what then stands
 * between its parts is still read out. */
const Parts = ({ line: { name, when, what } }: { line: LineParts }) => (
  <span className="line-parts">
    {name.length > 0 && (
      <span className="line-name">
        <SentenceText parts={name} />
      </span>
    )}
    {when.length > 0 && (
      <span className="line-when">
        <i>, </i>
        <SentenceText parts={when} />
      </span>
    )}
    <span className={name.length ? "line-what" : "line-all"}>
      {name.length > 0 && <i>: </i>}
      <SentenceText parts={what} />
    </span>
  </span>
);

function Line({
  cards,
  document,
  line,
  findings,
  hasHeld,
  children,
}: {
  cards: BlockCards;
  document: BlockDocument;
  line: DesignBlock;
  findings: ReactNode;
  /** A rule that held in every state. */
  hasHeld: boolean;
  /** What stands before it in the text. */
  children: ReactNode;
}) {
  const { props } = cards,
    range = line.numericRange;
  const isUnfinished =
    !!range &&
    props.rangeDrafts.some(
      ({ file, key }) => file === props.file && key === range.key,
    );
  const isOpen = cards.chosen[0] === line.id || isUnfinished;
  return (
    <li
      className={`step is-line ${isOpen ? "is-chosen" : ""} ${isOpenQuestion(line) ? "is-open-question" : ""}`}
      data-block-id={line.id}
      tabIndex={-1}
    >
      {children}
      <Row
        shown={{ cards, document }}
        block={line}
        isOpen={isOpen}
        says={
          line.says &&
          isLine(line.says) && (
            <>
              <Parts line={line.says} />
              {hasHeld && (
                <span className="line-held">
                  <Tick />
                  <span className="sr-only">
                    {line.kind === "eventually"
                      ? ". It came to this every time."
                      : ". Held in every state."}
                  </span>
                </span>
              )}
            </>
          )
        }
      />
      {isOpen && (
        <div className="step-detail">
          {line.fields.length > 0 && (
            <div className="step-fields">
              {line.fields.map((field) => (
                <BlockEditorField
                  key={field.id}
                  cards={cards}
                  document={document}
                  field={field}
                />
              ))}
            </div>
          )}
          {range && <StateRange cards={cards} block={line} range={range} />}
          <div className="step-links">
            <ChangeMore cards={cards} event={line} />
            <button
              type="button"
              className="text-link"
              onClick={() => props.onText(line.span.start)}
            >
              View text
            </button>
          </div>
        </div>
      )}
      {findings}
    </li>
  );
}
