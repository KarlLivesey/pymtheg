// SPDX-License-Identifier: MIT
import {
  describeOperationContract,
  rewriteOperationContract,
  operationContractSchema,
} from "../editing/operation-contract.js";
import {
  declarationTypeSelectionsSchema,
  declarationKinds,
  declarationSchema,
  resourceDefinitionSchema,
  declarationTemplate,
} from "../editing/declaration-data.js";
import {
  describeResourceDefinition,
  rewriteResourceDefinition,
} from "../editing/resource-authoring.js";
import { searchInterfaces } from "../editing/interface-search.js";
import {
  interfaceInput,
  interfaceOutput,
  resolveSymbolId,
} from "./identities.js";
import {
  describeSignature,
  describeInterfaceTypes,
  describeTypeDefinition,
  resumeSignature,
  rewriteSignature,
} from "../editing/signature.js";
import { declarationContext } from "../editing/declaration-authoring.js";
import { rewriteType } from "../editing/type-edit.js";
import {
  readSignatureEdit,
  readInterfaceDraft,
} from "../editing/interface-data.js";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { AgentWorkspace } from "./workspace.js";
import { path, guidedEdit, output, annotations } from "./server-shared.js";
import * as agentWorkspace from "./workspace.js";
import * as studio from "../studio/service.js";
// design_interface: read and preview interface, type and declaration edits.
export function registerInterfaceTool(
  server: McpServer,
  workspace: AgentWorkspace,
) {
  server.registerTool(
    "design_interface",
    {
      description:
        "Page callable IDs (symbols) or visible type metadata (types) using query/offset/limit, inspect one type or callable interface, preview signature or standalone type edits that preserve handwritten bodies, edit an existing resource lifecycle (resource/preview_resource) or operation rules and symbolic costs (operation/preview_operation), and create new component/operation/type/resource/machine declarations. Machines use finite Bool/Nat/Int/Duration states, timers and a clock, events (fair ones happen once they stay possible), safety invariants and eventually rules; blank expressions stay unknown. Use creation for the target sourceHash. creation_types searches project type metadata; retain file, symbolId and sourceHash in typeSelections when calling create with a structured edit. refresh rebuilds the type list; pages require inventoryId. Preview checks selected imports and refuses changed sources. Preview only: returns source changes and affected consumers; never saves files.",
      annotations,
      inputSchema: z
        .object({
          action: z.enum([
            "symbols",
            "types",
            "type",
            "describe",
            "preview",
            "preview_type",
            "resource",
            "preview_resource",
            "operation",
            "preview_operation",
            "creation",
            "creation_types",
            "create",
            "resume",
          ]),
          file: path.optional(),
          query: z.string().max(200).default(""),
          offset: z.number().int().min(0).default(0),
          limit: z.number().int().min(1).max(100).default(20),
          runId: z.string(),
          symbolId: z.string().optional(),
          sourceHash: z.string().optional(),
          typeSelections: declarationTypeSelectionsSchema.optional(),
          typeKind: z.enum(["all", "record", "choice", "resource"]).optional(),
          declarationKind: z
            .enum(declarationKinds)
            .optional()
            .describe(
              "With action creation, return the same editable starting form as Studio for this kind.",
            ),
          refresh: z.boolean().optional(),
          inventoryId: z.string().optional(),
          directory: z.string().optional(),
          edit: z.json().optional(),
          draft: z.json().optional(),
        })
        .strict(),
    },
    async (a, ctx) => {
      const run = await agentWorkspace.get(
          workspace,
          a.runId,
          ctx.mcpReq.signal,
        ),
        ir = await agentWorkspace.typedModel(workspace, run, ctx.mcpReq.signal);
      if (!ir)
        throw Error(
          "The typed model for this run cannot be derived again because its source changed. Check the design again and use the new runId.",
        );
      if (a.action === "symbols" || a.action === "types") {
        const file = a.file
          ? await studio.path(workspace.access, a.file, "buffer")
          : run.file;
        const rows: {
          symbolId: string;
          name: string;
          file: string;
          kind: string;
        }[] =
          a.action === "types"
            ? describeInterfaceTypes(ir, file)
            : ir.declarations
                .filter((d) =>
                  ["flow", "op", "rule", "interface", "impl"].includes(d.kind),
                )
                .filter((d) => !a.file || d.span.file === file)
                .map((d) => ({
                  symbolId: d.id,
                  name: d.name,
                  kind: d.kind,
                  file: d.span.file,
                }));
        const matching = searchInterfaces(rows, a.query, workspace.root);
        const page = matching.slice(a.offset, a.offset + a.limit);
        return output({
          snapshotId: ir.snapshot.id,
          total: matching.length,
          offset: a.offset,
          nextOffset:
            a.offset + page.length < matching.length
              ? a.offset + page.length
              : null,
          ...interfaceOutput(
            workspace.root,
            a.action === "types" ? { types: page } : { symbols: page },
          ),
        });
      }
      if (a.action === "creation_types")
        return output(
          await studio.declarationTypesForModel(
            workspace.access,
            ir,
            run.inputBuffers ?? {},
            {
              query: a.query,
              offset: a.offset,
              limit: a.limit,
              ...(a.typeKind ? { kind: a.typeKind } : {}),
              ...(a.refresh ? { refresh: true } : {}),
              ...(a.inventoryId ? { inventoryId: a.inventoryId } : {}),
              ...(a.directory ? { directory: a.directory } : {}),
            },
            ctx.mcpReq.signal,
          ),
        );
      if (a.action === "creation" || a.action === "create") {
        const file = a.file
          ? await studio.path(workspace.access, a.file, "buffer")
          : run.file;
        if (a.action === "creation") {
          const { types, ...context } = declarationContext(ir, file);
          const matching = searchInterfaces(types, a.query, workspace.root);
          const selected = matching.slice(a.offset, a.offset + a.limit);
          return output(
            interfaceOutput(workspace.root, {
              ...context,
              ...(a.declarationKind
                ? { template: declarationTemplate(a.declarationKind) }
                : {}),
              types: selected,
              total: matching.length,
              offset: a.offset,
              nextOffset:
                a.offset + selected.length < matching.length
                  ? a.offset + selected.length
                  : null,
            }),
          );
        }
        if (!a.sourceHash)
          throw Error(
            "Use the sourceHash returned by creation before previewing a declaration.",
          );
        const parsedEdit = guidedEdit(
          declarationSchema,
          a.edit,
          "declaration",
          "creation and declarationKind",
        );
        return output(
          interfaceOutput(
            workspace.root,
            await studio.previewDeclarationForModel(
              workspace.access,
              ir,
              run.inputBuffers ?? {},
              file,
              parsedEdit,
              a.sourceHash,
              a.typeSelections ?? [],
              ctx.mcpReq.signal,
            ),
          ),
        );
      }
      if (a.action === "resume")
        return output(
          interfaceOutput(
            workspace.root,
            resumeSignature(
              ir,
              readInterfaceDraft(await interfaceInput(workspace, a.draft)),
            ),
          ),
        );
      if (!a.symbolId)
        throw Error("Choose a declaration symbolId from the checked run.");
      const symbolId = await resolveSymbolId(workspace, a.symbolId);
      if (a.action === "operation")
        return output(
          interfaceOutput(
            workspace.root,
            describeOperationContract(ir, symbolId),
          ),
        );
      if (a.action === "preview_operation") {
        if (!a.sourceHash)
          throw Error(
            "Use the sourceHash and definition returned by operation before previewing its contract.",
          );
        return output(
          interfaceOutput(
            workspace.root,
            rewriteOperationContract(
              ir,
              symbolId,
              guidedEdit(
                operationContractSchema,
                a.edit,
                "operation contract",
                "operation",
              ),
              a.sourceHash,
            ),
          ),
        );
      }
      if (a.action === "resource")
        return output(
          interfaceOutput(workspace.root, {
            ...describeResourceDefinition(ir, symbolId),
          }),
        );
      if (a.action === "preview_resource") {
        if (!a.sourceHash)
          throw Error(
            "Use the sourceHash returned by resource before previewing its lifecycle.",
          );
        return output(
          interfaceOutput(
            workspace.root,
            rewriteResourceDefinition(
              ir,
              symbolId,
              guidedEdit(
                resourceDefinitionSchema,
                a.edit,
                "resource lifecycle",
                "resource",
              ),
              a.sourceHash,
            ),
          ),
        );
      }
      if (a.action === "type")
        return output(
          interfaceOutput(workspace.root, {
            ...describeTypeDefinition(ir, symbolId),
          }),
        );
      if (a.action === "describe") {
        const { types, ...signature } = describeSignature(ir, symbolId);
        return output(
          interfaceOutput(workspace.root, {
            ...signature,
            typeCount: types.length,
          }),
        );
      }
      if (!a.sourceHash)
        throw Error(
          "Use the sourceHash returned by describe or type before previewing edits.",
        );
      if (a.action === "preview_type")
        return output(
          interfaceOutput(
            workspace.root,
            rewriteType(
              ir,
              symbolId,
              await interfaceInput(workspace, a.edit),
              a.sourceHash,
            ),
          ),
        );
      return output(
        interfaceOutput(
          workspace.root,
          rewriteSignature(
            ir,
            symbolId,
            readSignatureEdit(await interfaceInput(workspace, a.edit)),
            a.sourceHash,
          ),
        ),
      );
    },
  );
}
