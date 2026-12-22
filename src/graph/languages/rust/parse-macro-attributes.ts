// SPDX-License-Identifier: MIT
// Attribute and derive macros: every attribute applied to an item in a
// lexical item container, recorded with its input (the attached item) and
// linked as a library macro reference when its name can be one.
import {
  nextNamedSibling,
  previousNamedSibling,
  type SyntaxNode as Node,
} from "../../syntax-tree.js";
import { parentOf } from "./parse-parents.js";
import { macroInput, type MacroInput } from "./macro-rules.js";
import { attributeRules } from "./parse-attribute-rules.js";
import type { ParseContext } from "./parse-context.js";
import { meta, payloads } from "./parse-meta.js";
import { compact, field, lexicalItemContainer } from "./parse-syntax.js";

export function macroAttributes(cx: ParseContext) {
  const { result, lexicalScopes } = cx;
  const { applications, conditionsOn, deriveHelper } = cx.attributes;
  const { link, setActiveConditions } = cx.linker;
  const opaqueAttributes: {
    scope: string;
    raw: string;
    name: string;
    start: number;
    module: string;
    conditions: string[];
    input?: number;
    helper?: true;
    nested?: boolean;
  }[] = [];
  const attributeInputs: MacroInput[] = [];
  const attributeInputByItem = new Map<number, number>();
  const declarationKeys = new Set(result.symbols.map((symbol) => symbol.key));
  function attributes(n: Node): void {
    if (["attribute_item", "inner_attribute_item"].includes(n.type)) {
      let item =
        n.type === "inner_attribute_item" ? parentOf(n) : nextNamedSibling(n);
      while (
        item &&
        ["attribute_item", "line_comment", "block_comment"].includes(item.type)
      )
        item = nextNamedSibling(item);
      if (
        item &&
        lexicalItemContainer(
          n.type === "inner_attribute_item" ? item : parentOf(item),
        )
      )
        for (const app of applications(meta(n), item)) {
          const scope = lexicalScopes.get(item.id) ?? "";
          const helper = deriveHelper(app.meta, item, app.guards);
          // The attribute receives the attached item, including any
          // remaining stacked attributes. Include the whole stack as
          // an upper bound, even when this invocation receives less.
          let input: number | undefined;
          const rule = attributeRules.get(app.meta.name.split("::")[0]!);
          if (!rule || rule.category === "prelude") {
            input = attributeInputByItem.get(item.id);
            if (input === undefined) {
              const nodes = [item, n];
              for (
                let prev = previousNamedSibling(item);
                prev;
                prev = previousNamedSibling(prev)
              ) {
                if (["line_comment", "block_comment"].includes(prev.type))
                  continue;
                if (prev.type !== "attribute_item") break;
                nodes.push(prev);
              }
              input = attributeInputs.push(macroInput(nodes, true)) - 1;
              attributeInputByItem.set(item.id, input);
            }
          }
          opaqueAttributes.push({
            scope,
            name: app.meta.name,
            start: app.meta.start,
            ...(helper ?? {}),
            raw: `#[${app.meta.name}${app.meta.args?.text ?? (app.meta.value ? "=" + app.meta.value.text : "")}]`,
            conditions: app.guards,
            ...(input === undefined ? {} : { input }),
            module:
              item.type === "mod_item"
                ? compact(field(item, "name")?.text ?? "")
                : "",
          });
          const name = app.meta.name;
          const names =
            name === "derive" && app.meta.args
              ? payloads(app.meta.args)
              : !attributeRules.has(name.split("::")[0]!) && !helper
                ? [app.meta]
                : [];
          const key = `item:${item.startIndex}`;
          const owner = declarationKeys.has(key) ? key : "file";
          setActiveConditions([...conditionsOn(item), ...app.guards]);
          for (const target of names) {
            if (
              !/^(?:::)?[_\p{ID_Start}][_\p{ID_Continue}]*(?:::[_\p{ID_Start}][_\p{ID_Continue}]*)*$/u.test(
                target.name,
              )
            )
              continue;
            link(
              item,
              owner,
              scope,
              "macros",
              target.name,
              {
                libraryMacroFlavor: name === "derive" ? "derive" : "attribute",
                libraryAttributeStart: app.meta.start,
              },
              {
                start: target.start,
                end: target.start + target.name.length,
              },
              app.guards,
            );
          }
        }
    }
    for (const c of n.namedChildren) attributes(c);
  }
  attributes(cx.root);
  return { opaqueAttributes, attributeInputs };
}
