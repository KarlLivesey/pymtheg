// SPDX-License-Identifier: MIT
import { implementationCheckOptionsSchema } from "../contracts/implementation-check.js";
import {
  isScaffoldBodyMode,
  isOutputMode,
  defaultScaffoldBodyMode,
} from "../shared/outputs.js";
import { outputRegistryTargets } from "../contracts/registry.js";
import { StudioError } from "./service.js";
import { object, body, abortOnClose, type StudioRoute } from "./server-http.js";
import * as studio from "./service.js";
// Implementation graphs, observations, links, checks and scaffolds.
export async function implementationRoutes({
  req,
  res,
  url,
  service,
  send,
}: StudioRoute): Promise<boolean> {
  if (req.method === "GET" && url.pathname === "/api/implementation/versions")
    return send(
      await studio.implementationVersions(
        service,
        Number(url.searchParams.get("offset") ?? 0),
        Number(url.searchParams.get("limit") ?? 50),
        Object.fromEntries(
          ["query", "category", "selectedId", "catalogHash"].flatMap((key) =>
            url.searchParams.has(key) ? [[key, url.searchParams.get(key)]] : [],
          ),
        ),
      ),
    );
  if (req.method === "POST" && url.pathname === "/api/implementation") {
    const abort = abortOnClose(res);
    return send(
      await studio.implementationGraph(service, await body(req), abort.signal),
    );
  }
  if (req.method === "POST" && url.pathname === "/api/implementation/compare") {
    const abort = abortOnClose(res);
    return send(
      await studio.implementationComparison(
        service,
        await body(req),
        abort.signal,
      ),
    );
  }
  if (req.method === "POST" && url.pathname === "/api/implementation/files") {
    const abort = abortOnClose(res);
    return send(
      await studio.implementationFiles(service, await body(req), abort.signal),
    );
  }
  if (
    req.method === "POST" &&
    [
      "/api/implementation/observe",
      "/api/implementation/link",
      "/api/implementation/unlink",
    ].includes(url.pathname)
  ) {
    const abort = abortOnClose(res);
    const data = await body(req);
    return send(
      url.pathname.endsWith("/observe")
        ? await studio.storageHooks.observeImplementation(
            service,
            data,
            abort.signal,
          )
        : url.pathname.endsWith("/unlink")
          ? await studio.unlinkImplementation(service, data, abort.signal)
          : await studio.linkImplementation(service, data, abort.signal),
    );
  }
  if (req.method === "POST" && url.pathname === "/api/implementation-check") {
    const data = await body(req);
    if (!object(data) || typeof data.id !== "string")
      throw new StudioError(400, "Choose a checked design.");
    const options = implementationCheckOptionsSchema.parse(data.options);
    const abort = abortOnClose(res);
    return send(
      await studio.implementationCheck(service, data.id, options, abort.signal),
    );
  }
  if (req.method === "POST" && url.pathname === "/api/scaffold") {
    const data = await body(req);
    if (
      !object(data) ||
      typeof data.id !== "string" ||
      typeof data.target !== "string" ||
      !outputRegistryTargets(service.outputRegistry).some(
        (t) => t.id === data.target,
      ) ||
      (data.body !== undefined && !isScaffoldBodyMode(data.body)) ||
      (data.mode !== undefined && !isOutputMode(data.mode))
    )
      throw new StudioError(400, "Choose a supported scaffold target");
    const abort = abortOnClose(res);
    return send(
      await studio.scaffold(
        service,
        data.id,
        data.target,
        isScaffoldBodyMode(data.body) ? data.body : defaultScaffoldBodyMode,
        abort.signal,
        isOutputMode(data.mode) ? data.mode : "stubs",
      ),
    );
  }
  return false;
}
