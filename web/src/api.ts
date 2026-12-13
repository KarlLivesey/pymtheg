// SPDX-License-Identifier: MIT
import { workspaceSchema } from "../../src/shared/workspace";
import { readRecipeFormDraft } from "../../src/studio/recipes";
import { readInterfaceDraft } from "../../src/studio/interface-data";
import { isCallableShape } from "../../src/studio/shapes";
import { projectConfig } from "../../src/shared/config";
import validateReport from "./generated/report.js";
import type { Report } from "../../src/reporting/report";
import type { Span } from "../../src/shared/identity";
import type {
  ProjectView,
  StudioRun,
  StudioEvent,
  StudioFile,
} from "../../src/studio/protocol";

const record = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);
export function report(value: unknown): Report {
  if (!validateReport(value))
    throw Error("This report does not match the Pymtheg evidence schema.");
  return value;
}
export const isSpan = (v: unknown): v is Span =>
  record(v) &&
  typeof v.file === "string" &&
  Number.isSafeInteger(v.start) &&
  Number.isSafeInteger(v.end) &&
  Number(v.start) >= 0 &&
  Number(v.end) >= Number(v.start);
const symbol = (v: unknown) =>
  record(v) &&
  typeof v.id === "string" &&
  typeof v.name === "string" &&
  typeof v.kind === "string" &&
  typeof v.signature === "string" &&
  isSpan(v.span) &&
  (v.headerEnd === undefined ||
    (Number.isSafeInteger(v.headerEnd) &&
      Number(v.headerEnd) >= v.span.start &&
      Number(v.headerEnd) <= v.span.end)) &&
  (v.visibleFrom === undefined ||
    (Array.isArray(v.visibleFrom) &&
      v.visibleFrom.every((file) => typeof file === "string"))) &&
  (v.callable === undefined || isCallableShape(v.callable)) &&
  (v.machineDomains === undefined ||
    (record(v.machineDomains) &&
      Object.values(v.machineDomains).every((v) => typeof v === "string"))) &&
  (!v.states ||
    (Array.isArray(v.states) &&
      v.states.every((s) => typeof s === "string"))) &&
  (!v.terminal ||
    (Array.isArray(v.terminal) &&
      v.terminal.every((s) => typeof s === "string"))) &&
  (!v.transitions ||
    (Array.isArray(v.transitions) &&
      v.transitions.every(
        (t) =>
          record(t) && typeof t.from === "string" && typeof t.to === "string",
      )));
export function run(value: unknown): StudioRun {
  if (
    !record(value) ||
    typeof value.id !== "string" ||
    !Number.isSafeInteger(value.sequence) ||
    !["running", "completed", "cancelled", "superseded", "failed"].includes(
      String(value.status),
    ) ||
    !record(value.request) ||
    typeof value.request.file !== "string" ||
    typeof value.request.clientId !== "string" ||
    typeof value.request.revision !== "number" ||
    !Array.isArray(value.symbols) ||
    !value.symbols.every(symbol) ||
    typeof value.phase !== "string" ||
    !(value.error === null || typeof value.error === "string") ||
    !(value.report === null || validateReport(value.report))
  )
    throw Error("Invalid run response.");
  return value as unknown as StudioRun;
}
export function sourceFile(value: unknown): StudioFile {
  if (
    !record(value) ||
    typeof value.path !== "string" ||
    typeof value.text !== "string" ||
    typeof value.hash !== "string" ||
    (value.loaded !== undefined && typeof value.loaded !== "boolean")
  )
    throw Error("Invalid source file response");
  return value as unknown as StudioFile;
}
export function project(value: unknown): ProjectView {
  if (
    !record(value) ||
    typeof value.root !== "string" ||
    (value.inventoryWarnings !== undefined &&
      (!Array.isArray(value.inventoryWarnings) ||
        !value.inventoryWarnings.every((v) => typeof v === "string"))) ||
    (value.architectureAvailable !== undefined &&
      typeof value.architectureAvailable !== "boolean") ||
    (value.outputTargets !== undefined &&
      (!Array.isArray(value.outputTargets) ||
        !value.outputTargets.every(
          (t) =>
            record(t) &&
            typeof t.id === "string" &&
            typeof t.label === "string" &&
            typeof t.builtin === "boolean",
        ))) ||
    !Array.isArray(value.files) ||
    !value.files.every(
      (f) =>
        record(f) &&
        typeof f.path === "string" &&
        typeof f.text === "string" &&
        typeof f.hash === "string" &&
        (f.loaded === undefined || typeof f.loaded === "boolean"),
    ) ||
    !Array.isArray(value.runs) ||
    !record(value.agentConnection) ||
    typeof value.agentConnection.command !== "string" ||
    !Array.isArray(value.agentConnection.args) ||
    !value.agentConnection.args.every((a) => typeof a === "string")
  )
    throw Error("Invalid project response.");
  if (
    !record(value.recovery) ||
    !Number.isSafeInteger(value.recovery.revision) ||
    !Array.isArray(value.recovery.drafts) ||
    !value.recovery.drafts.every(
      (d) =>
        record(d) &&
        typeof d.path === "string" &&
        typeof d.text === "string" &&
        (typeof d.baseHash === "string" || d.baseHash === null),
    ) ||
    typeof value.recovery.enabled !== "boolean"
  )
    throw Error("Invalid recovery response");
  if (
    record(value.recovery.context) &&
    value.recovery.context.interfaceDraft != null
  )
    readInterfaceDraft(value.recovery.context.interfaceDraft);
  if (
    record(value.recovery.context) &&
    value.recovery.context.newDesign != null
  )
    readRecipeFormDraft(value.recovery.context.newDesign);
  if (value.workspace !== undefined && value.workspace !== null)
    workspaceSchema.parse(value.workspace);
  value.runs.forEach(run);
  projectConfig(value.config);
  return value as unknown as ProjectView;
}
const viewKey = "pymtheg-view";
/** Remembers the screen this tab shows, for a reload; with `address`, in
 * the address too (`#view=`), so the two never disagree. */
export function rememberView(
  view: string,
  address = false,
  state: unknown = null,
) {
  try {
    sessionStorage.setItem(viewKey, view);
  } catch {
    // Storage refused: the address keeps it.
  }
  if (!address) return;
  try {
    history.replaceState(
      state,
      "",
      location.pathname + location.search + "#view=" + view,
    );
  } catch {
    // A browser can throttle history writes during rapid navigation.
  }
}
const addressView = new URLSearchParams(location.hash.slice(1)).get("view");
// Kept at once: a reload before the first render shows the same screen.
if (addressView) rememberView(addressView);
/** The screen the page was opened on: the address's (`#view=editor`,
 * `architecture`, `design-graph` or `code-graph`, read before `token` clears
 * it), else the last screen in this tab, else the Overview. */
export const openingView =
  addressView ??
  (() => {
    try {
      return sessionStorage.getItem(viewKey);
    } catch {
      return null;
    }
  })() ??
  "overview";
export function token(): string {
  const value = new URLSearchParams(location.hash.slice(1)).get("token");
  if (value) {
    sessionStorage.setItem("pymtheg-session", value);
    history.replaceState(null, "", location.pathname);
  }
  return value ?? sessionStorage.getItem("pymtheg-session") ?? "";
}
const session = token();
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly conflictKind?: "architecture" | "request" | undefined,
  ) {
    super(message);
  }
}
export async function api(
  path: string,
  data?: unknown,
  signal?: AbortSignal,
  progress?: (message: string) => void,
): Promise<unknown> {
  return apiJson(
    path,
    data === undefined ? undefined : { body: JSON.stringify(data) },
    signal,
    progress,
  );
}

/** Send a GET or a POST with an already serialized JSON body. */
export async function apiJson(
  path: string,
  post: { body: string } | undefined,
  signal?: AbortSignal,
  progress?: (message: string) => void,
): Promise<unknown> {
  const response = await fetch("/api/" + path, {
    method: post ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + session,
      ...(progress ? { Accept: "application/x-ndjson" } : {}),
      ...(post ? { "Content-Type": "application/json" } : {}),
    },
    ...(post ? { body: post.body } : {}),
    ...(signal ? { signal } : {}),
  });
  if (
    progress &&
    response.body &&
    response.headers.get("content-type")?.startsWith("application/x-ndjson")
  ) {
    for await (const part of lines(response.body)) {
      if (!record(part)) break;
      if (typeof part.progress === "string") progress(part.progress);
      else if ("result" in part) return part.result;
      else if (
        typeof part.error === "string" &&
        typeof part.status === "number"
      )
        throw new ApiError(part.status, part.error);
      else break;
    }
    throw Error("The planning check ended before it returned a result.");
  }
  const value: unknown = await response.json();
  if (!response.ok)
    throw new ApiError(
      response.status,
      record(value) && typeof value.error === "string"
        ? value.error
        : `Request failed (${response.status})`,
      record(value) &&
      (value.conflictKind === "architecture" ||
        value.conflictKind === "request")
        ? value.conflictKind
        : undefined,
    );
  return value;
}
export async function events(
  onEvent: (event: StudioEvent) => void,
  signal: AbortSignal,
  onConnected: () => Promise<void>,
): Promise<void> {
  const response = await fetch("/api/events", {
    // Firefox can queue another tab's GET behind this never-ending one
    // before it sees the server's no-store response.
    cache: "no-store",
    headers: { Authorization: "Bearer " + session },
    signal,
  });
  if (!response.ok || !response.body)
    throw new ApiError(
      response.status,
      "Could not connect to the workspace event stream.",
    );
  for await (const value of lines(response.body)) {
    if (record(value) && value.kind === "connected") await onConnected();
    else if (record(value) && value.kind === "run")
      onEvent({ kind: "run", run: run(value.run) });
    else if (
      record(value) &&
      value.kind === "recovery" &&
      Number.isSafeInteger(value.revision) &&
      (value.owner === null || typeof value.owner === "string")
    )
      onEvent(value as unknown as StudioEvent);
    else if (
      record(value) &&
      value.kind === "saved" &&
      record(value.file) &&
      typeof value.file.path === "string" &&
      typeof value.file.text === "string" &&
      typeof value.file.hash === "string"
    )
      onEvent(value as unknown as StudioEvent);
    else if (
      record(value) &&
      value.kind === "planning" &&
      (value.revision === null || typeof value.revision === "string")
    )
      onEvent({ kind: "planning", revision: value.revision });
    else if (
      record(value) &&
      value.kind === "code" &&
      typeof value.revision === "number"
    )
      onEvent({ kind: "code", revision: value.revision });
  }
  if (!signal.aborted) throw Error("The workspace event stream ended.");
}

async function* lines(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<unknown> {
  const reader = body.getReader(),
    decoder = new TextDecoder();
  let pending = "";
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      pending += decoder.decode(next.value, { stream: true });
      let newline: number;
      while ((newline = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (!line) continue;
        yield JSON.parse(line) as unknown;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
