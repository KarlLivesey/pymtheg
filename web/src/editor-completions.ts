// SPDX-License-Identifier: MIT
// Completion entries for the text editor: symbols visible from the open
// file, block templates and language keywords.
import { snippetCompletion } from "@codemirror/autocomplete";
import { callableSnippet } from "../../src/studio/completion";
import {
  completionCaller,
  type CompletionSite,
} from "../../src/studio/completion-position";
import type { SymbolView } from "../../src/studio/protocol";
import { blocks } from "./blocks";
import { describeShape } from "./InterfaceHint";

export function editorCompletions(
  symbols: SymbolView[],
  path: string,
  site: CompletionSite | undefined,
) {
  return [
    ...symbols
      .filter((s) => !s.visibleFrom || s.visibleFrom.includes(path))
      .map((s) =>
        s.callable
          ? snippetCompletion(
              callableSnippet(s, completionCaller(symbols, path, site)),
              {
                label: s.name,
                type:
                  s.kind === "flow" || s.kind === "op" ? "method" : "function",
                detail: s.signature,
                info:
                  "Inputs: " +
                  (s.callable.parameters
                    .map((p) => p.name + " — " + describeShape(p.shape))
                    .join("; ") || "none") +
                  ". Returns " +
                  describeShape(s.callable.result) +
                  ".",
              },
            )
          : {
              label: s.name,
              type: s.kind === "type" ? "type" : "variable",
              detail: s.signature,
            },
      ),
    ...blocks.map((block) =>
      snippetCompletion(block.template, {
        label: block.name,
        type: "keyword",
        detail: block.title,
        info: block.detail,
      }),
    ),
    ...[
      "type",
      "resource",
      "machine",
      "Result",
      "List",
      "Bool",
      "Nat",
      "Int",
      "String",
    ].map((label) => ({ label, type: "keyword" })),
  ];
}
