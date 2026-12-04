// SPDX-License-Identifier: MIT
import { StudioError } from "./service.js";
import { object, body, abortOnClose, type StudioRoute } from "./server-http.js";
// Declaration, block and interface authoring previews.
export async function authoringRoutes({
  req,
  res,
  url,
  service,
  send,
}: StudioRoute): Promise<boolean> {
  if (req.method === "POST" && url.pathname === "/api/declaration/imports") {
    const value = await body(req);
    if (!object(value))
      throw new StudioError(400, "Invalid import validation request.");
    const abort = abortOnClose(res);
    return send(
      await service.validateDeclarationSources(
        value.sources,
        value.buffers,
        abort.signal,
      ),
    );
  }
  if (req.method === "POST" && url.pathname === "/api/declaration") {
    const data = await body(req);
    if (
      !object(data) ||
      typeof data.runId !== "string" ||
      typeof data.file !== "string"
    )
      throw new StudioError(400, "Choose a checked source file.");
    if (data.action === "resource-context" && typeof data.name === "string")
      return send(
        await service.resourceContext(data.runId, data.file, data.name),
      );
    if (data.action === "types") {
      const abort = abortOnClose(res);
      return send(
        await service.declarationTypes(
          data.runId,
          data.query ?? {},
          abort.signal,
        ),
      );
    }
    if (data.action === "context")
      return send(await service.declarationContext(data.runId, data.file));
    if (data.action === "preview" && typeof data.sourceHash === "string") {
      const abort = abortOnClose(res);
      return send(
        await service.previewDeclaration(
          data.runId,
          data.file,
          data.declaration,
          data.sourceHash,
          data.typeSelections ?? [],
          abort.signal,
        ),
      );
    }
    throw new StudioError(
      400,
      "Choose a declaration action and checked snapshot.",
    );
  }
  if (req.method === "POST" && url.pathname === "/api/blocks") {
    const data = await body(req);
    if (
      !object(data) ||
      typeof data.runId !== "string" ||
      typeof data.file !== "string"
    )
      throw new StudioError(400, "Choose a checked source file.");
    return send(await service.blockDocument(data.runId, data.file));
  }
  if (req.method === "POST" && url.pathname === "/api/interface") {
    const data = await body(req);
    if (
      object(data) &&
      data.action === "types" &&
      typeof data.runId === "string" &&
      typeof data.file === "string"
    )
      return send(service.interfaceTypes(data.runId, data.file));
    if (
      !object(data) ||
      typeof data.runId !== "string" ||
      typeof data.symbolId !== "string"
    )
      throw new StudioError(400, "Choose a checked interface.");
    if (data.action === "resume")
      return send(service.resumeInterface(data.runId, data.draft));
    if (data.action === "operation")
      return send(service.operationContract(data.runId, data.symbolId));
    if (
      data.action === "preview-operation" &&
      typeof data.sourceHash === "string"
    )
      return send(
        service.previewOperationContract(
          data.runId,
          data.symbolId,
          data.edit,
          data.sourceHash,
        ),
      );
    if (data.action === "resource")
      return send(service.interfaceResource(data.runId, data.symbolId));
    if (
      data.action === "preview-resource" &&
      typeof data.sourceHash === "string"
    )
      return send(
        service.previewResource(
          data.runId,
          data.symbolId,
          data.edit,
          data.sourceHash,
        ),
      );
    if (data.action === "type")
      return send(service.interfaceType(data.runId, data.symbolId));
    if (data.action === "preview-type" && typeof data.sourceHash === "string")
      return send(
        service.previewType(
          data.runId,
          data.symbolId,
          data.edit,
          data.sourceHash,
        ),
      );
    if (data.action === "describe")
      return send(service.describeInterface(data.runId, data.symbolId));
    if (data.action !== "preview" || typeof data.sourceHash !== "string")
      throw new StudioError(
        400,
        "Choose an interface action and source snapshot.",
      );
    return send(
      service.previewInterface(
        data.runId,
        data.symbolId,
        data.edit,
        data.sourceHash,
      ),
    );
  }
  return false;
}
