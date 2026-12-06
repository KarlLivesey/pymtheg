// SPDX-License-Identifier: MIT
import type { ContractDocument, ContractType } from "./document.js";

/** Only output coordinates are rebased; model text and canonical IR stay intact. */
export function portableContractDocument(
  doc: ContractDocument,
  sourceFiles: readonly string[] = [],
): ContractDocument {
  if (doc.sourceRoot === ".") return doc;
  const files = sourceFiles.length
    ? sourceFiles
    : doc.declarations.map((d) => d.span.file);
  let parts = (files[0] ?? "").replaceAll("\\", "/").split("/").slice(0, -1);
  for (const file of files.slice(1)) {
    const next = file.replaceAll("\\", "/").split("/").slice(0, -1);
    let i = 0;
    while (i < parts.length && parts[i] === next[i]) i++;
    parts = parts.slice(0, i);
  }
  const root = (doc.sourceRoot ?? parts.join("/")).replaceAll("\\", "/");
  const coordinate = (value: string) => {
    const path = value.replaceAll("\\", "/");
    if (!root || root === "." || !path.startsWith("/")) return value;
    const base = root.split("/").filter(Boolean),
      target = path.split("/").filter(Boolean);
    let i = 0;
    while (i < base.length && base[i] === target[i]) i++;
    return [...base.slice(i).map(() => ".."), ...target.slice(i)].join("/");
  };
  const type = (value: ContractType): ContractType => {
    switch (value.kind) {
      case "named":
        return {
          ...value,
          symbolId: coordinate(value.symbolId),
          ...(value.args ? { args: value.args.map(type) } : {}),
        };
      case "parameter":
        return value;
      case "list":
        return { ...value, element: type(value.element) };
      case "map":
        return { ...value, key: type(value.key), value: type(value.value) };
      case "set":
        return { ...value, element: type(value.element) };
      case "result":
        return { ...value, ok: type(value.ok), error: type(value.error) };
      case "primitive":
        return value;
    }
  };
  /** Bodies hold symbol ids at any depth; only those are rebased. */
  const rebased = <T>(value: T): T => {
    if (Array.isArray(value)) return value.map(rebased) as T;
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        ["symbolId", "unionId", "recordId", "typeId", "interfaceId"].includes(
          key,
        ) && typeof item === "string"
          ? coordinate(item)
          : rebased(item),
      ]),
    ) as T;
  };
  return {
    ...doc,
    sourceRoot: ".",
    ...(doc.machines ? { machines: rebased(doc.machines) } : {}),
    declarations: doc.declarations.map((d) => {
      const origin = {
        ...d,
        symbolId: coordinate(d.symbolId),
        span: { ...d.span, file: coordinate(d.span.file) },
      };
      switch (d.kind) {
        case "record":
          return {
            ...origin,
            kind: d.kind,
            fields: d.fields.map((f) => ({ ...f, type: type(f.type) })),
          };
        case "union":
          return {
            ...origin,
            kind: d.kind,
            variants: d.variants.map((v) => ({
              ...v,
              payload: v.payload ? type(v.payload) : null,
            })),
          };
        case "callable":
          return {
            ...origin,
            kind: d.kind,
            parameters: d.parameters.map((p) => ({ ...p, type: type(p.type) })),
            result: type(d.result),
            ...(d.body ? { body: rebased(d.body) } : {}),
          };
        case "resource":
          return {
            ...origin,
            kind: d.kind,
            states: d.states,
            initial: d.initial,
            terminal: d.terminal,
          };
        case "interface":
        case "implementation":
          return {
            ...origin,
            ...d,
            ...(d.kind === "implementation"
              ? {
                  interface: coordinate(d.interface),
                  target: coordinate(d.target),
                }
              : {}),
            symbolId: origin.symbolId,
            span: origin.span,
            methods: d.methods.map((m) => ({
              ...m,
              symbolId: coordinate(m.symbolId),
              span: { ...m.span, file: coordinate(m.span.file) },
              parameters: m.parameters.map((p) => ({
                ...p,
                type: type(p.type),
              })),
              result: type(m.result),
            })),
          };
      }
    }),
    omitted: doc.omitted.map((o) => ({ ...o, name: coordinate(o.name) })),
  };
}
