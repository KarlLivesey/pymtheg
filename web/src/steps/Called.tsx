// SPDX-License-Identifier: MIT
// What a step calls. Something else takes over the inputs it has as well.
import { useState } from "react";
import type {
  BlockDocument,
  DesignBlock,
} from "../../../src/studio/block-document";
import type { BlockCards } from "../BlockEditorContext";
import { changed } from "./change-step";
import { useRequest } from "./use-request";

export function Called({
  cards,
  document,
  step,
  called,
}: {
  cards: BlockCards;
  document: BlockDocument;
  step: DesignBlock;
  called: string;
}) {
  const { props, editable } = cards,
    request = useRequest(cards);
  const [refused, setRefused] = useState("");
  const names = document.calls.map(({ name }) => name);
  return (
    <div>
      <label className="visual-field">
        <span>What is called</span>
        <select
          aria-label="What is called"
          value={called}
          disabled={!editable}
          onChange={({ target }) => {
            const call = target.value;
            setRefused("");
            void request((doc, signal) =>
              changed(props, doc, step.span, { call }, setRefused, signal),
            );
          }}
        >
          {!names.includes(called) && <option value={called}>{called}</option>}
          {names.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <small role={refused ? "alert" : undefined}>
          {refused ||
            "Something else keeps what is given to an input of the same name, if it may stand there. The others become open questions."}
        </small>
      </label>
    </div>
  );
}
