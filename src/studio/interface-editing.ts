// SPDX-License-Identifier: MIT
// Studio editors bound to one checked run's typed model: blocks, new
// declarations, interfaces, data shapes, resources and operation contracts.
import { relative, sep } from "node:path";
import type { ProjectIR } from "../semantic/core.js";
import { StudioError } from "./errors.js";
import { describeBlocks } from "./block-model.js";
import { declarationContext as authoringContext } from "../editing/declaration-authoring.js";
import {
  describeOperationContract,
  rewriteOperationContract,
} from "../editing/operation-contract.js";
import {
  describeResourceDefinition,
  rewriteResourceDefinition,
} from "../editing/resource-authoring.js";
import {
  describeSignature,
  describeInterfaceTypes,
  describeTypeDefinition,
  resumeSignature,
  rewriteSignature,
} from "../editing/signature.js";
import {
  readSignatureEdit,
  readInterfaceDraft,
} from "../editing/interface-data.js";
import { rewriteType } from "../editing/type-edit.js";
import { callInstead } from "../editing/flow-step.js";
import { keepResult, renameLocal } from "../editing/local-rename.js";
import { addLine, type MachineLine } from "../editing/machine-line.js";
import { sourceEditPreview } from "../editing/source-edit.js";
import { hash, type Span } from "../shared/identity.js";

export async function blockDocument(
  ir: ProjectIR | undefined,
  resolvePath: (file: string) => Promise<string>,
  file: string,
) {
  if (!ir)
    throw new StudioError(409, "Check the current source to open its blocks.");
  return describeBlocks(ir, await resolvePath(file));
}
/** The text with another name in a flow, or with a call of something else, or
 * why it cannot be. */
export async function changeStep(
  ir: ProjectIR | undefined,
  resolvePath: (file: string) => Promise<string>,
  text: string,
  at: Span,
  to: { name: string } | { call: string } | { line: MachineLine },
) {
  if (!ir) throw new StudioError(409, "Check the design before changing it.");
  const file = await resolvePath(at.file),
    source = ir.snapshot.sources.find((one) => one.file === file);
  if (source?.hash !== hash(text))
    throw new StudioError(
      409,
      "The text has changed since it was checked. Check it, then try again.",
    );
  const here = { ...at, file };
  const isName = () =>
    [...ir.localWords.values()].some(
      ({ word }) =>
        word.file === file && word.start === at.start && word.end === at.end,
    );
  const done =
    "line" in to
      ? addLine(ir, here, to.line)
      : "call" in to
        ? callInstead(ir, here, to.call)
        : to.name && isName()
          ? renameLocal(ir, here, to.name)
          : keepResult(ir, here, to.name);
  return "refused" in done
    ? { refused: done.refused, ...("part" in done && { part: done.part }) }
    : { text: sourceEditPreview(ir, file, done.edits, []).text };
}
export async function declarationContext(
  ir: ProjectIR | undefined,
  root: string,
  resolvePath: (file: string) => Promise<string>,
  file: string,
) {
  if (!ir)
    throw new StudioError(
      409,
      "Check the current source before adding a declaration.",
    );
  const context = authoringContext(ir, await resolvePath(file));
  return {
    ...context,
    types: context.types.map((type) => ({
      ...type,
      file: relative(root, type.file).split(sep).join("/"),
      symbolId:
        relative(root, type.file).split(sep).join("/") + "#" + type.name,
    })),
  };
}
export function interfaceTypes(ir: ProjectIR | undefined, file: string) {
  if (!ir)
    throw new StudioError(409, "Check the source to load its available types.");
  return {
    types: describeInterfaceTypes(ir, file),
    snapshotId: ir.snapshot.id,
  };
}
export async function resourceContext(
  ir: ProjectIR | undefined,
  resolvePath: (file: string) => Promise<string>,
  file: string,
  name: string,
) {
  if (!ir)
    throw new StudioError(
      409,
      "Check the current source before editing its resource lifecycle.",
    );
  const path = await resolvePath(file);
  const matches = ir.declarations.filter(
    (d) => d.kind === "resource" && d.name === name && d.span.file === path,
  );
  if (matches.length !== 1)
    throw new StudioError(
      409,
      "The resource was removed, renamed or is ambiguous. Your saved form is kept; restore the resource in Text or discard the form explicitly.",
    );
  return describeResourceDefinition(ir, matches[0]!.id);
}
export function operationContract(
  ir: ProjectIR | undefined,
  root: string,
  symbolId: string,
) {
  if (!ir)
    throw new StudioError(
      409,
      "Check the current source before inspecting this operation contract.",
    );
  requireKind(ir, root, symbolId, ["op", "flow"], "operation");
  return describeOperationContract(ir, symbolId);
}
// A form opened on an older check names a symbol the current check may no
// longer have; that is a conflict with the current source, not a bad request.
function requireKind(
  ir: ProjectIR,
  root: string,
  symbolId: string,
  kinds: string[],
  noun: string,
) {
  if (kinds.includes(ir.symbols.get(symbolId)?.kind ?? "")) return;
  const split = symbolId.lastIndexOf("#");
  const name = symbolId.slice(split + 1);
  const file =
    split >= 0
      ? relative(root, symbolId.slice(0, split)).replaceAll("\\", "/")
      : "this design";
  throw new StudioError(
    409,
    `The ${noun} ${name} is no longer available in ${file}; it may have been renamed or removed. Your saved form is kept. Download it before discarding, or restore the original ${noun} in Text and check again.`,
  );
}
export function previewOperationContract(
  ir: ProjectIR | undefined,
  root: string,
  symbolId: string,
  value: unknown,
  sourceHash: string,
) {
  if (!ir)
    throw new StudioError(
      409,
      "Check the current source before editing this operation contract.",
    );
  const description = operationContract(ir, root, symbolId);
  if (description.sourceHash !== sourceHash)
    throw new StudioError(
      409,
      "The operation source changed. Check it before previewing.",
    );
  try {
    return rewriteOperationContract(ir, symbolId, value, sourceHash);
  } catch (error) {
    throw new StudioError(
      400,
      error instanceof Error ? error.message : String(error),
    );
  }
}
export function interfaceResource(
  ir: ProjectIR | undefined,
  root: string,
  symbolId: string,
) {
  if (!ir)
    throw new StudioError(
      409,
      "Check the current source before inspecting its resource lifecycle.",
    );
  requireKind(ir, root, symbolId, ["resource"], "resource");
  return describeResourceDefinition(ir, symbolId);
}
export function previewResource(
  ir: ProjectIR | undefined,
  root: string,
  symbolId: string,
  value: unknown,
  sourceHash: string,
) {
  if (!ir)
    throw new StudioError(
      409,
      "Check the current source before editing its resource lifecycle.",
    );
  const description = interfaceResource(ir, root, symbolId);
  if (description.sourceHash !== sourceHash)
    throw new StudioError(
      409,
      "The resource source changed. Check it again before previewing.",
    );
  try {
    return rewriteResourceDefinition(ir, symbolId, value, sourceHash);
  } catch (error) {
    throw new StudioError(
      400,
      error instanceof Error ? error.message : String(error),
    );
  }
}
export function interfaceType(ir: ProjectIR | undefined, symbolId: string) {
  if (!ir)
    throw new StudioError(409, "Check the current source to inspect its type.");
  return describeTypeDefinition(ir, symbolId);
}
export function resumeInterface(ir: ProjectIR | undefined, value: unknown) {
  if (!ir)
    throw new StudioError(
      409,
      "Check the current source before resuming this interface.",
    );
  return resumeSignature(ir, readInterfaceDraft(value));
}
export function describeInterface(ir: ProjectIR | undefined, symbolId: string) {
  if (!ir)
    throw new StudioError(
      409,
      "Check the current source before editing its interface.",
    );
  return describeSignature(ir, symbolId);
}
export function previewInterface(
  ir: ProjectIR | undefined,
  symbolId: string,
  value: unknown,
  sourceHash: string,
) {
  if (!ir)
    throw new StudioError(
      409,
      "Check the current source before editing its interface.",
    );
  const description = describeSignature(ir, symbolId);
  if (description.sourceHash !== sourceHash)
    throw new StudioError(
      409,
      "The interface source changed. Check it again before applying this edit.",
    );
  try {
    return rewriteSignature(ir, symbolId, readSignatureEdit(value), sourceHash);
  } catch (error) {
    throw new StudioError(
      400,
      error instanceof Error ? error.message : String(error),
    );
  }
}
export function previewType(
  ir: ProjectIR | undefined,
  symbolId: string,
  value: unknown,
  sourceHash: string,
) {
  if (!ir)
    throw new StudioError(
      409,
      "Check the current source before editing its data shape.",
    );
  const description = describeTypeDefinition(ir, symbolId);
  if (description.sourceHash !== sourceHash)
    throw new StudioError(
      409,
      "The data shape belongs to a different source snapshot. Check it again before applying this edit.",
    );
  try {
    return rewriteType(ir, symbolId, value, sourceHash);
  } catch (error) {
    throw new StudioError(
      400,
      error instanceof Error ? error.message : String(error),
    );
  }
}
