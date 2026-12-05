// SPDX-License-Identifier: MIT
import { errorMessage } from "../shared/error-message.js";
import { ObservationInputError } from "../implementation/capture.js";
import { ZodError } from "zod";
import { ArchitectureConflict } from "../architecture/import-merge.js";
import { json } from "../shared/identity.js";
import { StudioError, type StudioService } from "./service.js";
import type { RunRequest } from "./protocol.js";
import { scenario } from "../shared/config.js";
import type { IncomingMessage, ServerResponse } from "node:http";
export interface StudioRoute {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  service: StudioService;
  send: (value: unknown, status?: number) => true;
}
export const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function request(value: unknown): RunRequest {
  if (
    !object(value) ||
    typeof value.clientId !== "string" ||
    value.clientId.length > 100 ||
    !Number.isSafeInteger(value.revision) ||
    Number(value.revision) < 0 ||
    typeof value.file !== "string" ||
    !object(value.buffers) ||
    !Object.values(value.buffers).every((v) => typeof v === "string") ||
    !["check", "simulate", "verify"].includes(String(value.kind)) ||
    typeof value.entry !== "string" ||
    typeof value.seed !== "string" ||
    !/^\d{1,18}$/.test(value.seed) ||
    !Number.isSafeInteger(value.maxSteps) ||
    Number(value.maxSteps) < 1 ||
    Number(value.maxSteps) > 10000 ||
    !Number.isSafeInteger(value.maxSamples) ||
    Number(value.maxSamples) < 1 ||
    Number(value.maxSamples) > 100000
  )
    throw new StudioError(400, "Invalid run request");
  const settings = scenario({
    file: value.file,
    entry: value.entry || "local",
    seed: value.seed,
    maxSteps: value.maxSteps,
    maxSamples: value.maxSamples,
    ...(value.timeoutMs !== undefined ? { timeoutMs: value.timeoutMs } : {}),
    ...(value.scope !== undefined ? { scope: value.scope } : {}),
  });
  return {
    ...value,
    scope: settings.scope,
    ...(settings.timeoutMs === undefined
      ? {}
      : { timeoutMs: settings.timeoutMs }),
  } as unknown as RunRequest;
}
export async function body(
  req: IncomingMessage,
  maxBytes = 8 * 1024 * 1024,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer | string>) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) throw new StudioError(413, "Request exceeds 8 MiB");
    chunks.push(buffer);
  }
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    ) as unknown;
  } catch {
    throw new StudioError(400, "Invalid JSON or UTF-8");
  }
}
// Cancels long work when the client disconnects before the response ends.
export function abortOnClose(res: ServerResponse): AbortController {
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) abort.abort();
  });
  return abort;
}
export function sendError(res: ServerResponse, error: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.statusCode =
    error instanceof StudioError || error instanceof ArchitectureConflict
      ? error.status
      : error instanceof ZodError || error instanceof ObservationInputError
        ? 400
        : error instanceof Error &&
            /database is locked|SQLITE_BUSY/i.test(error.message)
          ? 503
          : /Observed source file was not found|Use an offset|Invalid data:/.test(
                errorMessage(error),
              )
            ? 400
            : /64 MiB archive limit/.test(errorMessage(error))
              ? 413
              : 500;
  res.setHeader("Content-Type", "application/json");
  res.end(
    json({
      error:
        error instanceof ZodError
          ? "Invalid request: " +
            error.issues
              .slice(0, 4)
              .map(
                (issue) =>
                  `${issue.path.join(".") || "request"}: ${issue.message}`,
              )
              .join("; ")
          : res.statusCode === 503
            ? "The architecture store is busy with another writer. Retry after that operation finishes; your request was not saved."
            : errorMessage(error) +
              (res.statusCode === 413
                ? " Export an individual revision from the selected snapshot instead. Whole-history export has no revision-subset option; existing history is preserved."
                : ""),
      ...(res.statusCode === 409
        ? {
            conflictKind:
              error instanceof ArchitectureConflict
                ? "architecture"
                : "request",
          }
        : {}),
    }),
  );
}
