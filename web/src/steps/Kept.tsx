// SPDX-License-Identifier: MIT
// The name of what a step keeps. Another one goes to every step that uses it.
import { useState } from "react";
import type { KeptName } from "../../../src/studio/block-document";
import type { BlockCards } from "../BlockEditorContext";
import { changed } from "./change-step";
import { useRequest } from "./use-request";
import { isComposing } from "../search-keys";

export function Kept({ cards, kept }: { cards: BlockCards; kept: KeptName }) {
  const { props, editable } = cards,
    request = useRequest(cards);
  const [name, setName] = useState(kept.name);
  const [refused, setRefused] = useState("");
  const to = name.trim(),
    isNew = to !== kept.name && (to !== "" || kept.canBeNone);
  const keep = () =>
    request((doc, signal) =>
      changed(props, doc, kept.span, { name: to }, setRefused, signal),
    );
  return (
    <div className="step-kept">
      <label className="visual-field">
        <span>{kept.label}</span>
        <input
          aria-label={kept.label}
          value={name}
          placeholder={kept.canBeNone ? "Nothing is kept" : undefined}
          disabled={!editable}
          aria-invalid={refused ? true : undefined}
          onChange={(e) => {
            setName(e.target.value);
            setRefused("");
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || isComposing(e)) return;
            e.preventDefault();
            if (isNew) void keep();
          }}
        />
      </label>
      <button
        type="button"
        className="button secondary"
        disabled={!editable || !isNew}
        onClick={() => void keep()}
      >
        {to === "" && kept.name
          ? "Keep nothing"
          : kept.name
            ? "Rename"
            : "Keep"}
      </button>
      <small role={refused ? "alert" : undefined}>
        {refused ||
          (kept.isUsed
            ? "Another name goes to every step that uses it."
            : kept.name
              ? "No step uses it."
              : "A name keeps what comes back for the steps after it.")}
      </small>
    </div>
  );
}
