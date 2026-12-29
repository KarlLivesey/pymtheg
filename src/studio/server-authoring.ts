// SPDX-License-Identifier: MIT
import { StudioError } from "./service.js";
import { object, body, abortOnClose, type StudioRoute } from "./server-http.js";
import * as studio from "./service.js";
import { machineLineSchema } from "../editing/machine-line.js";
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
      await studio.validateDeclarationSources(
        service,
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
        await studio.resourceContext(service, data.runId, data.file, data.name),
      );
    if (data.action === "types") {
      const abort = abortOnClose(res);
      return send(
        await studio.declarationTypes(
          service,
          data.runId,
          data.query ?? {},
          abort.signal,
        ),
      );
    }
    if (data.action === "context")
      return send(
        await studio.declarationContext(service, data.runId, data.file),
      );
    if (data.action === "preview" && typeof data.sourceHash === "string") {
      const abort = abortOnClose(res);
      return send(
        await studio.previewDeclaration(
          service,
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
    return send(await studio.blockDocument(service, data.runId, data.file));
  }
  if (req.method === "POST" && url.pathname === "/api/step") {
    const data = await body(req);
    if (
      !object(data) ||
      typeof data.runId !== "string" ||
      typeof data.file !== "string" ||
      typeof data.text !== "string" ||
      typeof data.start !== "number" ||
      typeof data.end !== "number"
    )
      throw new StudioError(400, "Choose a step of a checked design.");
    const { runId, file, text, start, end, name, call } = data,
      line = machineLineSchema.safeParse(data.line),
      to = line.success
        ? { line: line.data }
        : typeof call === "string"
          ? { call }
          : typeof name === "string"
            ? { name }
            : undefined;
    if (!to) throw new StudioError(400, "Choose a name.");
    return send(
      await studio.changeStep(service, runId, text, { file, start, end }, to),
    );
  }
  if (req.method === "POST" && url.pathname === "/api/interface") {
    const data = await body(req);
    if (
      object(data) &&
      data.action === "types" &&
      typeof data.runId === "string" &&
      typeof data.file === "string"
    )
      return send(studio.interfaceTypes(service, data.runId, data.file));
    if (
      !object(data) ||
      typeof data.runId !== "string" ||
      typeof data.symbolId !== "string"
    )
      throw new StudioError(400, "Choose a checked interface.");
    if (data.action === "resume")
      return send(studio.resumeInterface(service, data.runId, data.draft));
    if (data.action === "operation")
      return send(studio.operationContract(service, data.runId, data.symbolId));
    if (
      data.action === "preview-operation" &&
      typeof data.sourceHash === "string"
    )
      return send(
        studio.previewOperationContract(
          service,
          data.runId,
          data.symbolId,
          data.edit,
          data.sourceHash,
        ),
      );
    if (data.action === "resource")
      return send(studio.interfaceResource(service, data.runId, data.symbolId));
    if (
      data.action === "preview-resource" &&
      typeof data.sourceHash === "string"
    )
      return send(
        studio.previewResource(
          service,
          data.runId,
          data.symbolId,
          data.edit,
          data.sourceHash,
        ),
      );
    if (data.action === "type")
      return send(studio.interfaceType(service, data.runId, data.symbolId));
    if (data.action === "preview-type" && typeof data.sourceHash === "string")
      return send(
        studio.previewType(
          service,
          data.runId,
          data.symbolId,
          data.edit,
          data.sourceHash,
        ),
      );
    if (data.action === "describe")
      return send(studio.describeInterface(service, data.runId, data.symbolId));
    if (data.action !== "preview" || typeof data.sourceHash !== "string")
      throw new StudioError(
        400,
        "Choose an interface action and source snapshot.",
      );
    return send(
      studio.previewInterface(
        service,
        data.runId,
        data.symbolId,
        data.edit,
        data.sourceHash,
      ),
    );
  }
  return false;
}
