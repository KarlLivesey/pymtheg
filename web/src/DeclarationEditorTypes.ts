// SPDX-License-Identifier: MIT
import { z } from "zod";
import type { DeclarationTypeSelection } from "../../src/editing/declaration-data";
import type { declarationTypeItemSchema } from "../../src/studio/declaration-type-protocol";

// The checked source a declaration form is written against, with its types.
export const contextSchema = z.object({
  file: z.string(),
  sourceHash: z.string(),
  snapshotId: z.string(),
  canCreate: z.boolean(),
  notice: z.string().nullable(),
  types: z.array(
    z.object({
      name: z.string(),
      kind: z.enum(["record", "choice", "resource"]),
      symbolId: z.string(),
      file: z.string(),
    }),
  ),
});

// The file's own types and the imported types, one entry per symbol.
export function knownDeclarationTypes(
  contextTypes: z.infer<typeof contextSchema>["types"],
  importedTypes: DeclarationTypeSelection[],
) {
  return [
    ...new Map(
      [
        ...contextTypes,
        ...importedTypes.map((item) => ({
          name:
            item.name ??
            item.symbolId.slice(item.symbolId.lastIndexOf("#") + 1),
          kind: item.kind ?? "record",
          symbolId: item.symbolId,
          file: item.file,
        })),
      ].map((item) => [item.symbolId, item]),
    ).values(),
  ];
}

// Adds an imported type, dropping imports the declaration no longer refers to.
export function withImportedType(
  importedTypes: DeclarationTypeSelection[],
  item: z.infer<typeof declarationTypeItemSchema>,
  referenced: Set<string>,
) {
  const next = [
    ...importedTypes.filter(
      (old) => old.symbolId !== item.symbolId && referenced.has(old.symbolId),
    ),
    {
      symbolId: item.symbolId,
      file: item.file,
      sourceHash: item.sourceHash,
      name: item.name,
      kind: item.kind,
    },
  ];
  if (next.length > 129)
    throw Error(
      "This form already refers to 128 imported types. Split the declaration before adding more.",
    );
  return next;
}
