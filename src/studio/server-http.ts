// SPDX-License-Identifier: MIT
import { errorMessage, validationIssues } from "../shared/error-message.js";
import { ZodError } from "zod";
import { CodeLinkError } from "../architecture/code-links-types.js";
import { HistoryLimitError } from "../architecture/history-space.js";
import { sqliteFailure } from "../storage/sqlite-errors.js";
import {
  ArchitectureConflict,
  PlanRefused,
  DocumentChanged,
  DocumentRemoved,
} from "../architecture/import-merge.js";
import { json } from "../shared/identity.js";
import { StudioError, type StudioService } from "./service.js";
import { runBuffersHeader, type RunRequest } from "./protocol.js";
import { scenario } from "../shared/config.js";
import { parseIntegerJson } from "../shared/integer-json.js";
import type { IncomingMessage, ServerResponse } from "node:http";
export interface StudioRoute {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  service: StudioService;
  send: (value: unknown, status?: number) => true;
}
export function omitRunBuffers(req: IncomingMessage) {
  return req.headers[runBuffersHeader] === "omit";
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
    typeof value.maxSteps !== "number" ||
    typeof value.maxSamples !== "number"
  )
    throw new StudioError(400, "Invalid run request");
  // Run requests require explicit sampling settings. Use the same ranges
  // as saved scenarios and the command preview.
  let settings;
  try {
    settings = scenario({
      file: value.file,
      entry: value.entry || "local",
      seed: value.seed,
      maxSteps: value.maxSteps,
      maxSamples: value.maxSamples,
      ...(value.timeoutMs !== undefined ? { timeoutMs: value.timeoutMs } : {}),
      ...(value.scope !== undefined ? { scope: value.scope } : {}),
    });
  } catch (error) {
    throw new StudioError(400, errorMessage(error));
  }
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
  {
    maxBytes = 8 * 1024 * 1024,
    integersOnly = false,
    tooLarge,
  }: {
    maxBytes?: number;
    integersOnly?: boolean;
    /** What a person reads when it is more. */
    tooLarge?: string;
  } = {},
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer | string>) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    // It is read to its end all the same, and not kept: left in between, the
    // answer may not arrive, and the next request on the connection is lost.
    if (size > maxBytes) chunks.length = 0;
    else chunks.push(buffer);
  }
  if (size > maxBytes)
    throw new StudioError(
      413,
      tooLarge ?? `Request exceeds ${maxBytes / 2 ** 20} MiB`,
    );
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(chunks),
    );
    return integersOnly ? parseIntegerJson(text) : JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError)
      throw new StudioError(400, "Invalid JSON or UTF-8");
    throw new StudioError(400, errorMessage(error));
  }
}
const requests = new WeakMap<ServerResponse, AbortController>();
/** Cancels a request's long work when the client disconnects before the
 * response ends, or Studio closes (`cancelRequest`). */
export function abortOnClose(res: ServerResponse): AbortController {
  const known = requests.get(res);
  if (known) return known;
  const abort = new AbortController();
  requests.set(res, abort);
  res.on("close", () => {
    if (!res.writableEnded) abort.abort();
  });
  return abort;
}
/** Cancels it while the client can still be told so (`sendError`). */
export const cancelRequest = (res: ServerResponse): void =>
  abortOnClose(res).abort();
/** A browser can ask for progress followed by one result. Existing JSON
 * callers keep the same response body and HTTP status. */
export async function sendCheck(
  { req, res, send }: Pick<StudioRoute, "req" | "res" | "send">,
  read: (progress?: (message: string) => void) => Promise<unknown>,
): Promise<true> {
  if (req.headers.accept !== "application/x-ndjson") return send(await read());
  res.setHeader("Content-Type", "application/x-ndjson");
  const result = await read((progress) => {
    if (!res.destroyed && !res.writableNeedDrain)
      res.write(JSON.stringify({ progress }) + "\n");
  });
  res.end(JSON.stringify({ result }) + "\n");
  return true;
}

export function sendError(res: ServerResponse, error: unknown): void {
  const stream = res.getHeader("Content-Type") === "application/x-ndjson";
  if (res.headersSent && !stream) {
    res.end();
    return;
  }
  let status: number;
  let message: string;
  const { goneAt, several } =
    error instanceof StudioError
      ? error
      : { goneAt: undefined, several: undefined };
  if (error instanceof StudioError || error instanceof ArchitectureConflict) {
    status = error.status;
    message = errorMessage(error);
  } else if (
    requests.get(res)?.signal.aborted &&
    (error as Error | undefined)?.name === "AbortError"
  ) {
    status = 409;
    message = "Request cancelled: Studio is closing";
  } else if (error instanceof HistoryLimitError) {
    status = 507;
    message = errorMessage(error);
  } else if (error instanceof ZodError) {
    status = 400;
    message =
      "Invalid request: " +
      error.issues
        .slice(0, 4)
        .map(
          (issue) => `${issue.path.join(".") || "request"}: ${issue.message}`,
        )
        .join("; ");
  } else if (
    (error instanceof CodeLinkError && error.code === "locked") ||
    sqliteFailure(error) === "locked"
  ) {
    status = 503;
    message =
      "The architecture store is busy with another writer. Retry after that operation finishes; your request was not saved.";
  } else {
    message = errorMessage(error);
    status = validationIssues(error) ? 400 : 500;
  }
  const failure = {
    error: message,
    ...(goneAt === undefined ? {} : { goneAt }),
    ...(several === undefined ? {} : { several }),
    ...(status === 409
      ? {
          conflictKind:
            error instanceof ArchitectureConflict
              ? error.ofDesignFiles
                ? "design-files"
                : error instanceof DocumentChanged ||
                    error instanceof DocumentRemoved
                  ? "document"
                  : error instanceof PlanRefused
                    ? "request"
                    : "architecture"
              : (error instanceof StudioError && error.conflict) || "request",
        }
      : {}),
  };
  if (stream) {
    // Once progress has been sent the status is part of the final line.
    res.end(JSON.stringify({ status, ...failure }) + "\n");
    return;
  }
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(json(failure));
}

export function wholeNumber(
  url: URL,
  name: string,
  least: number,
  most: number,
  usual = least,
) {
  const value = Number(url.searchParams.get(name) ?? usual);
  if (!Number.isInteger(value) || value < least || value > most)
    throw new StudioError(
      400,
      `Choose a whole number of ${name} from ${least} to ${most}`,
    );
  return value;
}
