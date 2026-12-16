// SPDX-License-Identifier: MIT
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Ajv } from "ajv";
import { withoutRunBuffers } from "./protocol.js";
import { StudioError } from "./service.js";
import { trialScopeSchema } from "../behaviour/trial-schema.js";
import { formatSource } from "../language/format.js";
import {
  object,
  request,
  body,
  abortOnClose,
  omitRunBuffers,
  type StudioRoute,
} from "./server-http.js";
import * as studio from "./service.js";
// Checks, input trials, saves, formatting and report validation.
export async function designRoutes({
  req,
  res,
  url,
  service,
  send,
}: StudioRoute): Promise<boolean> {
  if (req.method === "POST" && url.pathname === "/api/try-inputs") {
    const data = await body(req, { integersOnly: true });
    if (
      !object(data) ||
      typeof data.id !== "string" ||
      typeof data.entry !== "string" ||
      !object(data.inputs)
    )
      throw new StudioError(400, "Choose a checked flow and its inputs");
    const scope = trialScopeSchema.optional().parse(data.scope);
    const cancel = abortOnClose(res);
    return send(
      await studio.tryInputs(
        service,
        data.id,
        data.entry,
        data.inputs,
        cancel.signal,
        scope,
      ),
    );
  }
  if (req.method === "GET" && url.pathname === "/api/source")
    return send(
      await studio.sourceFile(service, url.searchParams.get("file") ?? ""),
    );
  if (req.method === "POST" && url.pathname === "/api/run") {
    const data = await body(req, { integersOnly: true });
    const run = await studio.start(service, request(data));
    return send(omitRunBuffers(req) ? withoutRunBuffers(run) : run, 202);
  }
  if (req.method === "POST" && url.pathname === "/api/cancel") {
    const data = await body(req);
    if (!object(data) || typeof data.id !== "string")
      throw new StudioError(400, "Expected run ID");
    studio.cancel(service, data.id);
    return send({ cancelled: true });
  }
  if (req.method === "POST" && url.pathname === "/api/save") {
    const data = await body(req);
    if (
      !object(data) ||
      typeof data.path !== "string" ||
      typeof data.text !== "string" ||
      !(typeof data.expectedHash === "string" || data.expectedHash === null)
    )
      throw new StudioError(400, "Invalid save request");
    return send(
      await studio.save(service, data.path, data.text, data.expectedHash),
    );
  }
  if (req.method === "POST" && url.pathname === "/api/scenario") {
    const data = await body(req, { integersOnly: true });
    if (
      !object(data) ||
      typeof data.name !== "string" ||
      !(typeof data.expectedHash === "string" || data.expectedHash === null)
    )
      throw new StudioError(400, "Invalid scenario save");
    return send(
      await studio.saveScenario(
        service,
        data.name,
        data.scenario,
        data.expectedHash,
      ),
    );
  }
  if (req.method === "POST" && url.pathname === "/api/format") {
    const data = await body(req);
    if (
      !object(data) ||
      typeof data.text !== "string" ||
      typeof data.file !== "string"
    )
      throw new StudioError(400, "Expected source text and path");
    return send({
      text: formatSource(
        await studio.path(service, data.file, true),
        data.text,
      ),
    });
  }
  if (req.method === "POST" && url.pathname === "/api/report") {
    const value = await body(req);
    const schema = JSON.parse(
      await readFile(
        fileURLToPath(
          new URL("../../docs/report.schema.json", import.meta.url),
        ),
        "utf8",
      ),
    ) as object;
    const validate = new Ajv({ allErrors: true }).compile(schema);
    if (!validate(value)) throw new StudioError(400, "Invalid report schema");
    return send(value);
  }
  return false;
}
