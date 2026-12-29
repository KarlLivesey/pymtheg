// SPDX-License-Identifier: MIT
import type {
  BlockDocument,
  BlockField,
} from "../../src/studio/block-document";
import type { BlockCards } from "./BlockEditorContext";
import { isComposing } from "./search-keys";

/** What stands between two steps in the text, as it is written. */
export function BlockEditorNote({
  document,
  from,
  to,
}: {
  document: BlockDocument;
  from: number;
  to: number;
}) {
  const text = document.text.slice(from, to).trim();
  if (!text) return null;
  const lines = text.split("\n").map((line) => line.trim());
  return lines.every((line) => line.startsWith("//")) ? (
    <p className="visual-note">
      {lines.map((line) => line.replace(/^\/\/+\s*/, "")).join(" ")}
    </p>
  ) : (
    <pre className="visual-note">{text}</pre>
  );
}

/** One editable field of a block, with its suggestions for open inputs. */
export function BlockEditorField({
  cards,
  document,
  field,
}: {
  cards: BlockCards;
  document: BlockDocument;
  field: BlockField;
}) {
  const { props, editable, changeField } = cards;
  const raw = document.text.slice(field.span.start, field.span.end);
  let value = raw;
  const unanswered =
    field.placeholder !== undefined && raw === field.placeholderSource;
  if (unanswered) value = "";
  if (field.format === "text") {
    try {
      value = JSON.parse(raw) as string;
    } catch {
      /* retained raw */
    }
  }
  return (
    <div>
      <label className="visual-field">
        <span>{field.label}</span>
        {field.choices ? (
          <select
            aria-label={field.label}
            value={value}
            disabled={!editable}
            onChange={(e) => {
              changeField(field, e.target.value);
              props.onCheck();
            }}
          >
            {!field.choices.includes(value) && (
              <option value={value}>{value || "Choose a state…"}</option>
            )}
            {field.choices.map((choice) => (
              <option key={choice} value={choice}>
                {choice}
              </option>
            ))}
          </select>
        ) : (
          <input
            aria-label={field.label}
            value={value}
            placeholder={field.placeholder}
            disabled={!editable}
            onChange={(e) => changeField(field, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isComposing(e)) {
                e.preventDefault();
                props.onCheck();
              }
            }}
          />
        )}
        <small>{field.help}</small>
      </label>
      {unanswered && field.suggestions && (
        <div className="visual-suggestions">
          {field.suggestions.length ? (
            <>
              <span>Use an input from this component:</span>
              {field.suggestions.map((name) => (
                <button
                  key={name}
                  className="button secondary"
                  disabled={!editable}
                  onClick={() => {
                    changeField(field, name);
                    props.onCheck();
                  }}
                >
                  Use {name}
                </button>
              ))}
            </>
          ) : (
            <span>Enter a value or expression for this input.</span>
          )}
          {field.suggestionsComplete === false && (
            <small>
              Suggestions are limited; other compatible values may be available.
            </small>
          )}
        </div>
      )}
    </div>
  );
}
