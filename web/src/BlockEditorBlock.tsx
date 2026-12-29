// SPDX-License-Identifier: MIT
import type {
  BlockDocument,
  DesignBlock,
} from "../../src/studio/block-document";
import { applyRangeDraft } from "../../src/studio/range-data";
import { StateRangeEditor } from "./StateRangeEditor";
import type { BlockCards } from "./BlockEditorContext";
import { BlockEditorField } from "./BlockEditorField";

/** The card of a definition: a data shape, a resource, a machine. A flow, a
 * rule and an operation are read as steps (steps/Steps.tsx). */
export function BlockEditorCard({
  cards,
  document,
  block: b,
}: {
  cards: BlockCards;
  document: BlockDocument;
  block: DesignBlock;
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
            {{
              "data-field": "Data field",
              outcome: "Possible outcome",
              "state-value": "State value",
              event: "Event",
              invariant: "Must always hold",
              machine: "Event model",
              resource: "Resource lifecycle",
              type: "Data shape",
            }[b.kind] ?? b.kind}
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
            />
          ))}
        </div>
      )}
      <details className="visual-source" {...disclosure(`source/${b.id}`)}>
        <summary>
          {b.fields.length ? "Source and contracts" : "View definition"}
        </summary>
        <pre>{document.text.slice(b.span.start, b.span.end)}</pre>
      </details>
    </article>
  );
}
