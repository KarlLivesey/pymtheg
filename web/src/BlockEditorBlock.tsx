// SPDX-License-Identifier: MIT
import {
  moveBlock,
  applyBlockEdit,
  appendCallOutcome,
  addCancellation,
  type BlockDocument,
  type BlockSection,
  type DesignBlock,
} from "../../src/studio/block-document";
import { applyRangeDraft } from "../../src/studio/range-data";
import { StateRangeEditor } from "./StateRangeEditor";
import type { BlockCards } from "./BlockEditorContext";
import { BlockEditorAddStep } from "./BlockEditorAddStep";
import { BlockEditorField, BlockEditorNote } from "./BlockEditorField";

/** One section of steps, with retained notes between them. */
export function BlockEditorSection({
  cards,
  document,
  section,
  depth,
}: {
  cards: BlockCards;
  document: BlockDocument;
  section: BlockSection;
  depth: number;
}) {
  // Each note starts where the previous step ends, or after the opening brace.
  const start = section.span.start + 1;
  return (
    <section
      className="visual-section"
      aria-label={section.label}
      data-section-id={section.id}
      tabIndex={-1}
    >
      <h4>{section.label}</h4>
      {section.blocks.map((b, i) => {
        return (
          <div key={b.id}>
            <BlockEditorNote
              document={document}
              from={section.blocks[i - 1]?.span.end ?? start}
              to={b.span.start}
            />
            <BlockEditorCard
              cards={cards}
              document={document}
              block={b}
              depth={depth}
              position={{ section, index: i }}
            />
          </div>
        );
      })}
      <BlockEditorNote
        document={document}
        from={section.blocks.at(-1)?.span.end ?? start}
        to={section.span.end - 1}
      />
      {!section.blocks.length && (
        <p className="visual-empty">
          No steps yet. Add a step or an open question.
        </p>
      )}
      <BlockEditorAddStep cards={cards} document={document} section={section} />
    </section>
  );
}

/** One block card: its fields, nested steps, outcomes and step actions. */
export function BlockEditorCard({
  cards,
  document,
  block: b,
  depth,
  position,
}: {
  cards: BlockCards;
  document: BlockDocument;
  block: DesignBlock;
  depth: number;
  position?: { section: BlockSection; index: number } | undefined;
}) {
  const { props, editable, structure, disclosure, setError } = cards;
  const focused =
    props.range &&
    props.range.start >= b.span.start &&
    props.range.start < b.span.end;
  return (
    <article
      className={`visual-block visual-${b.kind}${focused ? " visual-selected" : ""}`}
      aria-label={b.title}
      data-block-id={b.id}
      tabIndex={-1}
    >
      <div className="visual-block-heading">
        <div>
          <span className="visual-kind">
            {b.kind === "flow"
              ? "Component"
              : b.kind === "op"
                ? "External operation"
                : b.kind === "rule"
                  ? "Reusable decision"
                  : position
                    ? "Step"
                    : ({
                        "data-field": "Data field",
                        outcome: "Possible outcome",
                        "state-value": "State value",
                        event: "Event",
                        invariant: "Must always hold",
                        machine: "Event model",
                        resource: "Resource lifecycle",
                        type: "Data shape",
                      }[b.kind] ?? b.kind)}
          </span>
          <h3>{b.title}</h3>
        </div>
        <button
          className="text-link"
          onClick={() => props.onText(b.span.start)}
        >
          View text
        </button>
      </div>
      {b.summary && <p className="visual-summary">{b.summary}</p>}
      {b.lifecycle && (
        <div className="visual-lifecycle" aria-label={`${b.title} lifecycle`}>
          <p>
            Starts in <strong>{b.lifecycle.initial}</strong>. Cleanup is
            complete in <strong>{b.lifecycle.terminal.join(" or ")}</strong>.
          </p>
          <div className="visual-state-list" aria-label="Declared states">
            {b.lifecycle.states.map((state) => (
              <span
                key={state}
                className={
                  b.lifecycle!.terminal.includes(state)
                    ? "visual-state terminal"
                    : "visual-state"
                }
              >
                {state}
                {state === b.lifecycle!.initial ? " · initial" : ""}
                {b.lifecycle!.terminal.includes(state)
                  ? " · cleanup complete"
                  : ""}
              </span>
            ))}
          </div>
          <h4>Allowed state changes</h4>
          <ul>
            {b.lifecycle.transitions.map((edge, i) => (
              <li key={i}>
                <strong>{edge.from}</strong>
                <span aria-hidden="true"> → </span>
                <span className="sr-only"> to </span>
                <strong>{edge.to}</strong>
              </li>
            ))}
          </ul>
          {(b.lifecycle.stateCount > b.lifecycle.states.length ||
            b.lifecycle.terminalCount > b.lifecycle.terminal.length ||
            b.lifecycle.transitionCount > b.lifecycle.transitions.length) && (
            <p>
              Showing up to 40 states, cleanup states and transitions. The
              complete lifecycle ({b.lifecycle.stateCount} states,{" "}
              {b.lifecycle.terminalCount} cleanup states,{" "}
              {b.lifecycle.transitionCount} transitions) is available in Text.
            </p>
          )}
          <p className="visual-footnote">
            These are the declared rules. Each path, including cancellation,
            still needs a cleanup check.
          </p>
        </div>
      )}
      <div className="visual-component-actions">
        {b.symbolId && ["op", "flow"].includes(b.kind) && (
          <button
            className="text-link"
            disabled={!editable}
            onClick={() => props.onOperation(b.symbolId!)}
          >
            {b.kind === "flow"
              ? "Edit component rules, budgets and bounds"
              : "Edit operation rules and work"}
          </button>
        )}
        {b.symbolId && b.kind === "resource" && (
          <button
            className="text-link"
            disabled={!editable}
            onClick={() => props.onResource(b.symbolId!)}
          >
            Edit lifecycle rules
          </button>
        )}
        {b.symbolId && b.kind === "type" && (
          <button
            className="text-link"
            disabled={!editable}
            onClick={() => props.onType(b.symbolId!)}
          >
            Add or remove fields and outcomes
          </button>
        )}
        {b.symbolId && ["flow", "op", "rule"].includes(b.kind) && (
          <button
            className="text-link"
            disabled={!editable}
            onClick={() => props.onInterface(b.symbolId!)}
          >
            Edit inputs and output
          </button>
        )}
        {b.canAddCancellation && (
          <button
            className="text-link"
            disabled={!editable}
            onClick={() =>
              void structure((doc) => addCancellation(doc, b), {
                blockId: `${b.id}/cancel/0`,
              })
            }
          >
            Add cancellation steps
          </button>
        )}
      </div>
      {b.fields.map((field) => (
        <BlockEditorField
          key={field.id}
          cards={cards}
          document={document}
          field={field}
        />
      ))}
      {b.numericRange && (
        <StateRangeEditor
          key={b.numericRange.key}
          file={props.file}
          range={b.numericRange}
          draft={props.rangeDrafts.find(
            (draft) =>
              draft.file === props.file && draft.key === b.numericRange!.key,
          )}
          disabled={!editable}
          onDraft={(draft) => {
            const others = props.rangeDrafts.filter(
              (item) =>
                item.file !== props.file || item.key !== b.numericRange!.key,
            );
            if (draft && others.length >= 32) {
              setError(
                "There are 32 unfinished range edits. Apply or discard one before starting another.",
              );
              return;
            }
            props.onRangeDrafts((old) => [
              ...old.filter(
                (item) =>
                  item.file !== props.file || item.key !== b.numericRange!.key,
              ),
              ...(draft ? [draft] : []),
            ]);
          }}
          onApply={async (draft) => {
            if (
              await structure(
                (doc) => applyRangeDraft(doc, draft),
                { blockId: b.id, action: "range-min" },
                false,
              )
            )
              props.onRangeDrafts((old) =>
                old.filter(
                  (item) => item.file !== props.file || item.key !== draft.key,
                ),
              );
          }}
        />
      )}

      {b.children && (
        <div className="visual-children">
          {b.children.map((item) => (
            <BlockEditorCard
              key={item.id}
              cards={cards}
              document={document}
              block={item}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
      {b.callResult?.hasOutcomeStep && (
        <p className="visual-footnote">
          This result already has outcome steps below. Edit those steps to
          change how it is handled.
        </p>
      )}
      {b.callResult && !b.callResult.hasOutcomeStep && (
        <div className="visual-call-outcomes">
          {b.callResult.canDecide && (
            <>
              <p>This call returns a yes/no value.</p>
              <button
                className="button secondary"
                disabled={!editable}
                onClick={() =>
                  void structure((doc) => appendCallOutcome(doc, b, "decide"), {
                    blockId: position
                      ? `${position.section.id}/${position.index + 1}`
                      : b.id,
                  })
                }
              >
                Decide from this result
              </button>
              <small>
                Adds a yes branch and a no branch, each with an open question.
              </small>
            </>
          )}
          {!!b.callResult.outcomeCount && (
            <p>
              Declared outcomes:{" "}
              {b.callResult.outcomes
                .slice(0, 8)
                .map((outcome) => outcome.tag)
                .join(", ")}
              {b.callResult.outcomeCount > 8
                ? ` · ${b.callResult.outcomeCount - 8} more`
                : ""}
              .
            </p>
          )}
          {b.callResult.outcomeCount > 0 && (
            <button
              className="button secondary"
              disabled={
                !editable ||
                b.callResult.outcomeCount !== b.callResult.outcomes.length
              }
              onClick={() =>
                void structure((doc) => appendCallOutcome(doc, b, "handle"), {
                  blockId: position
                    ? `${position.section.id}/${position.index + 1}`
                    : b.id,
                })
              }
            >
              Handle each outcome
            </button>
          )}
          {b.callResult.canReturn && (
            <button
              className="button secondary"
              disabled={!editable}
              onClick={() =>
                void structure((doc) => appendCallOutcome(doc, b, "return"), {
                  blockId: position
                    ? `${position.section.id}/${position.index + 1}`
                    : b.id,
                })
              }
            >
              Return this result
            </button>
          )}
          {!!b.callResult.outcomeCount && (
            <small>
              Handling adds an open question for every declared outcome.
              Returning ends this path.
            </small>
          )}
          {b.callResult.outcomeCount !== b.callResult.outcomes.length && (
            <p>
              This outcome set is too large for the block builder. Use Text to
              handle all {b.callResult.outcomeCount} cases.
            </p>
          )}
        </div>
      )}
      {depth < 12
        ? b.sections.map((s) => (
            <BlockEditorSection
              key={s.id}
              cards={cards}
              document={document}
              section={s}
              depth={depth + 1}
            />
          ))
        : b.sections.length > 0 && (
            <p>Nested steps continue in the text editor.</p>
          )}
      <details className="visual-source" {...disclosure(`source/${b.id}`)}>
        <summary>
          {b.fields.length || b.sections.length
            ? "Source and contracts"
            : "View definition"}
        </summary>
        <pre>{document.text.slice(b.span.start, b.span.end)}</pre>
      </details>
      {position && (
        <div className="visual-step-actions">
          <button
            className="text-link"
            disabled={!editable || position.index === 0}
            onClick={() =>
              void structure(
                (doc) =>
                  moveBlock(doc.text, position.section, position.index, -1),
                {
                  blockId: `${position.section.id}/${position.index - 1}`,
                  action: "up",
                },
              )
            }
            aria-label={`Move ${b.title} up`}
            data-block-action="up"
          >
            Move up
          </button>
          <button
            className="text-link"
            disabled={
              !editable || position.index === position.section.blocks.length - 1
            }
            onClick={() =>
              void structure(
                (doc) =>
                  moveBlock(doc.text, position.section, position.index, 1),
                {
                  blockId: `${position.section.id}/${position.index + 1}`,
                  action: "down",
                },
              )
            }
            aria-label={`Move ${b.title} down`}
            data-block-action="down"
          >
            Move down
          </button>
          <button
            className="text-link"
            disabled={!editable}
            onClick={() =>
              void structure(
                (doc) =>
                  applyBlockEdit(doc.text, {
                    span: b.span,
                    expected: doc.text.slice(b.span.start, b.span.end),
                    insert: "",
                  }),
                position.section.blocks.length > 1
                  ? {
                      blockId: `${position.section.id}/${Math.min(position.index, position.section.blocks.length - 2)}`,
                    }
                  : { sectionId: position.section.id },
              )
            }
            aria-label={`Remove ${b.title}`}
          >
            Remove
          </button>
        </div>
      )}
    </article>
  );
}
