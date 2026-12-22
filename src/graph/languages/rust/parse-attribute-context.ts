// SPDX-License-Identifier: MIT
// The attribute context every symbol and link carries: its source cfg gates,
// the shadowable and implicitly conditional attributes around it (interned as
// one table per file), and the unknown attributes present on it.
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import { parentOf } from "./parse-parents.js";
import {
  attributeRules,
  conditionalAttributes,
  knownAttributeName,
} from "./parse-attribute-rules.js";
import type { AttributeAnalysis } from "./parse-attributes.js";
import { meta, payloads, predicate, type Meta } from "./parse-meta.js";

export type AttributeContexts = ReturnType<typeof createAttributeContexts>;

export function createAttributeContexts(
  attributes: AttributeAnalysis,
  lexicalScopes: Map<number, string>,
  pairedToolStart: number | undefined,
) {
  const {
    applications,
    attributesOn,
    bindingContainer,
    conditionsOn,
    deriveHelper,
    explicitConditionsOn,
    shadowed,
  } = attributes;
  const implicitCache = new Map<
    number,
    { name: string; scope: string; condition: string; explicit: boolean }[]
  >();
  function implicitConditionsOn(n: Node): {
    name: string;
    scope: string;
    condition: string;
    explicit: boolean;
  }[] {
    const cached = implicitCache.get(n.id);
    if (cached) return cached;
    const inherited = parentOf(n) ? implicitConditionsOn(parentOf(n)!) : [];
    if (!attributesOn(n).length) {
      implicitCache.set(n.id, inherited);
      return inherited;
    }
    function from(m: Meta): {
      name: string;
      scope: string;
      condition: string;
      explicit: boolean;
    }[] {
      if (m.name === "cfg_attr" && m.args) {
        const ps = payloads(m.args),
          p = predicate(ps[0]!) ?? "?";
        return ps
          .slice(1)
          .flatMap(from)
          .map((x) => ({
            ...x,
            condition: `any(not(${p}),${x.condition})`,
          }));
      }
      const condition = conditionalAttributes.get(m.name);
      return condition && !shadowed(m.name, n) && n.type === "function_item"
        ? [
            {
              name: m.name,
              scope: lexicalScopes.get(n.id) ?? "",
              condition,
              explicit: false,
            },
          ]
        : [];
    }
    const result = [
      ...inherited,
      ...attributesOn(n).flatMap((a) => from(meta(a))),
    ].map((x) => ({
      ...x,
      explicit: explicitConditionsOn(n).includes(x.condition),
    }));
    implicitCache.set(n.id, result);
    return result;
  }
  const shadowableCache = new Map<
    number,
    { name: string; scope: string; helper?: true; nested?: boolean }[]
  >();
  function shadowableOn(
    n: Node,
  ): { name: string; scope: string; helper?: true; nested?: boolean }[] {
    const cached = shadowableCache.get(n.id);
    if (cached) return cached;
    function from(
      m: Meta,
    ): { name: string; scope: string; helper?: true; nested?: boolean }[] {
      return applications(m, n).flatMap(({ meta: m, guards }) => {
        const helper = deriveHelper(m, n, guards);
        const rule = attributeRules.get(m.name.split("::")[0]!);
        return helper ||
          (rule && rule.category !== "builtin" && !shadowed(m.name, n))
          ? [
              {
                name: m.name,
                ...(helper ?? {}),
                scope:
                  lexicalScopes.get(
                    (n.type === "source_file" ? n : bindingContainer(n)).id,
                  ) ?? "",
              },
            ]
          : [];
      });
    }
    const inherited = parentOf(n) ? shadowableOn(parentOf(n)!) : [];
    const own = attributesOn(n).flatMap((a) => from(meta(a)));
    const result = own.length
      ? [
          ...new Map(
            [...inherited, ...own].map((x) => [JSON.stringify(x), x]),
          ).values(),
        ].sort(
          (a, b) =>
            a.name.localeCompare(b.name) || a.scope.localeCompare(b.scope),
        )
      : inherited;
    shadowableCache.set(n.id, result);
    return result;
  }
  const attributeContexts: {
    sourceConditions: string[];
    shadowable: {
      name: string;
      scope: string;
      helper?: true;
      nested?: boolean;
    }[];
    implicit: {
      name: string;
      scope: string;
      condition: string;
      explicit: boolean;
    }[];
  }[] = [];
  const contextIds = new Map<string, number>();
  function attributeContext(n: Node, guards: readonly string[] = []) {
    const context = {
      sourceConditions: guards.length
        ? [...conditionsOn(n), ...guards]
        : conditionsOn(n),
      shadowable: shadowableOn(n),
      implicit: implicitConditionsOn(n),
    };
    if (
      !context.sourceConditions.length &&
      !context.shadowable.length &&
      !context.implicit.length
    )
      return {};
    const key = JSON.stringify(context);
    let id = contextIds.get(key);
    if (id === undefined) {
      id = attributeContexts.length;
      attributeContexts.push(context);
      contextIds.set(key, id);
    }
    return { attributeContext: id };
  }
  let otherToolRegistration = false;
  const presenceCache = new Map<number, string[]>();
  function opaquePresence(meta: Meta, n: Node): string[] {
    return applications(meta, n)
      .filter(
        (a) =>
          !knownAttributeName(a.meta.name, shadowed(a.meta.name, n)) &&
          !deriveHelper(a.meta, n, a.guards),
      )
      .map(({ meta: app }) => {
        if (
          pairedToolStart !== undefined &&
          app.name === "register_tool" &&
          app.start !== pairedToolStart
        )
          otherToolRegistration = true;
        return app.name || "?attribute";
      });
  }
  /** One presence predicate, inherited through every enclosing AST item. */
  function presenceAttributes(n: Node): string[] {
    const cached = presenceCache.get(n.id);
    if (cached) return cached;
    const inherited = parentOf(n) ? presenceAttributes(parentOf(n)!) : [];
    const own = attributesOn(n).flatMap((a) => opaquePresence(meta(a), n));
    const result = own.length
      ? [...new Set([...inherited, ...own])].sort()
      : inherited;
    presenceCache.set(n.id, result);
    return result;
  }
  return {
    attributeContext,
    attributeContexts,
    presenceAttributes,
    otherToolRegistration: () => otherToolRegistration,
  };
}
