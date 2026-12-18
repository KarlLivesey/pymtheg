// SPDX-License-Identifier: MIT
import { useState } from "react";
import { lineByNumber } from "../../src/shared/lines";
import { textPage, textPageCharacters } from "../../src/shared/text-pages";

export type SourceLine = { line: number; start: number; end: number };

export function DocumentLineJump({
  text,
  onJump,
}: {
  text: string;
  onJump: (target: SourceLine) => void;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  return (
    <form
      className="trace-jump"
      onSubmit={(event) => {
        event.preventDefault();
        const result = lineByNumber(text, Number(value));
        if (result.last !== undefined) {
          setError(`This document ends at line ${result.last}.`);
          return;
        }
        setError("");
        // A line can span many pages. Mark only the first complete page.
        const { start, end } = result;
        const limit =
          end - start > textPageCharacters
            ? start + textPage(text, start, textPageCharacters).text.length
            : end;
        onJump({ ...result, end: limit });
      }}
    >
      <label>
        Source line
        <input
          type="number"
          className="text-input"
          min={1}
          max={Number.MAX_SAFE_INTEGER}
          required
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setError("");
          }}
        />
      </label>
      <button type="submit" className="button secondary">
        Go to line
      </button>
      {error && <span role="alert">{error}</span>}
    </form>
  );
}
