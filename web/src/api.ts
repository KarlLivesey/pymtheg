// SPDX-License-Identifier: MIT
import { lastPlanHeader } from "../../src/shared/last-plan";
import { noteLastPlan } from "./last-plan-said";
import { session } from "./session";
import { countSaving, isChange } from "./ui/saving";
import { workspaceSchema } from "../../src/shared/workspace";
import { readRecipeFormDraft } from "../../src/editing/recipes";
import { readInterfaceDraft } from "../../src/editing/interface-data";
import { isCallableShape } from "../../src/studio/shapes";
import { projectConfig } from "../../src/shared/config";
import validateReport from "./generated/report.js";
import { isSpan, object as record } from "../../src/shared/guards";
import {
  runBuffersHeader,
  type ProjectView,
  type StudioRun,
  type StudioEvent,
  type StudioFile,
} from "../../src/studio/protocol";

export { isSpan } from "../../src/shared/guards";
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
    (value.loaded !== undefined && typeof value.loaded !== "boolean") ||
    typeof value.seen !== "number"
  )
    throw Error("Invalid source file response");
  return value as unknown as StudioFile;
}
export async function fetchSource(path: string, signal?: AbortSignal) {
  return sourceFile(
    await api("source?file=" + encodeURIComponent(path), undefined, signal),
  );
}

/** Whether a save was refused as the file was changed on disk meanwhile. */
export const isChangedOnDisk = (error: unknown) =>
  error instanceof ApiError && error.conflictKind === "source-file";
/** When the server saw that the file `error` is about is not there. */
export const goneAt = (error: unknown) =>
  error instanceof ApiError ? error.goneAt : undefined;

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
        typeof f.seen === "number" &&
        (f.loaded === undefined || typeof f.loaded === "boolean"),
    ) ||
    typeof value.filesSeen !== "number" ||
    !Array.isArray(value.runs)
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
/** What went wrong in the words it was said with: `String(error)` puts no
 * "Error:" before them. */
class SaidError extends Error {
  override toString() {
    return this.message;
  }
}
/** Studio was not reached: nothing is known of what it did. */
export class NoAnswer extends SaidError {
  constructor() {
    super("Studio did not answer. Check that it is still running.");
  }
}
/** It never left: this computer had no connection when it was to be sent. */
export class NotSent extends NoAnswer {
  override message = "This computer has no connection.";
}
/** Whether that says anything of the way to Studio: one on this computer needs
 * no network. */
const isElsewhere = !/^(localhost|127\.|\[::1\])/.test(location.hostname);
const unknown = "It is not known whether that was kept: Studio did not answer.";
/** Nor could it be found out since. */
export class NotKnown extends SaidError {
  constructor() {
    super(unknown);
  }
}
/** The same of a change that was sent, before anybody has looked: it may have
 * come and be done, and only its answer is lost. */
export class MaybeDone extends NoAnswer {
  override message = `${unknown} Look before you do it again.`;
}
export const isNotKnown = (error: unknown) =>
  error instanceof NotKnown || error instanceof MaybeDone;
/** Why something is `not` done ("Not sent"), or that nobody can say whether it
 * is: `then` is what to do about that, where it is not to look first. */
export function whyNot(not: string, error: unknown, then?: string) {
  if (isNotKnown(error)) return then ? `${unknown} ${then}` : String(error);
  return `${not}: ${error instanceof Error ? error.message : String(error)}`;
}
export const notKept = (error: unknown) => whyNot("Not kept", error);
/** Studio sends a sign of life every 15 seconds (server.ts). After so long
 * without any it is away, also where nobody said that the connection broke: a
 * computer slept, a tunnel ended. */
const longestSilence = 60_000;
/** Everything asked of Studio since it was last heard of anew. */
let asked = new AbortController();
/** It is not there: what was asked of it gets no answer any more. */
function endAsked() {
  const before = asked;
  asked = new AbortController();
  before.abort(new NoAnswer());
}
async function reach(path: string, { signal, ...options }: RequestInit) {
  const ends = asked.signal,
    isOff = isElsewhere && !navigator.onLine;
  try {
    const response = await fetch(path, {
      ...options,
      signal: signal ? AbortSignal.any([signal, ends]) : ends,
    });
    noteLastPlan(response.headers.get(lastPlanHeader));
    return response;
  } catch (error) {
    if (isOff && error instanceof TypeError) throw new NotSent();
    // The browser's own words for it differ and say less.
    throw error instanceof TypeError || (ends.aborted && !signal?.aborted)
      ? new NoAnswer()
      : error;
  }
}
/** The workspace's events come in: Studio is there. */
let isConnected = false;
/** The reads that wait until it is. */
const waiting = new Set<() => void>();
const pauses = [250, 500, 1000];

/** After a pause, or as soon as Studio is there again; without a pause only
 * then. While nobody sees the page it waits until somebody does. */
function nextChance(pause: number | undefined, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    let isDue = false;
    const end = () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", seen);
      waiting.delete(go);
      signal.removeEventListener("abort", stop);
    };
    const go = () => {
      isDue = true;
      if (document.hidden) return;
      end();
      resolve();
    };
    const seen = () => {
      if (isDue) go();
    };
    const stop = () => {
      end();
      reject(signal.reason as Error);
    };
    const timer = pause === undefined ? undefined : setTimeout(go, pause);
    waiting.add(go);
    document.addEventListener("visibilitychange", seen);
    signal.addEventListener("abort", stop);
    if (signal.aborted) stop();
  });
}
/** Reads something the page shows, and asks again by itself where no answer
 * came, as the network changed or Studio was away. While it is away the page
 * says so in one place; where it is there and still does not answer, this
 * fails as `api` does.
 *
 * An answer can come long after it was asked for. Whoever calls this promises
 * to end the read by `signal` as soon as they ask for something newer, or go
 * away: an effect with a controller of its own, ended in its clean-up, and
 * with all the answer depends on among its dependencies. Others use `api`. */
export async function readUntilAnswered(path: string, signal: AbortSignal) {
  for (let tries = 0; ; tries++) {
    try {
      return await api(path, undefined, signal);
    } catch (error) {
      const isLast = isConnected && tries >= pauses.length;
      if (!(error instanceof NoAnswer) || isLast) throw error;
    }
    await nextChance(pauses[tries], signal);
  }
}
const conflictKinds = [
  "architecture",
  "design-files",
  "document",
  "source-file",
  "request",
  "code-behind",
] as const;
type ConflictKind = (typeof conflictKinds)[number];
export class ApiError extends SaidError {
  constructor(
    readonly status: number,
    message: string,
    /** Of a 409: what it is about was changed (`document`: the text of the
     * document that was sent), the design files cannot be loaded, a source
     * file was changed on disk, the request cannot be done now, or
     * not before the code is read again (`code-behind`). */
    readonly conflictKind?: ConflictKind | undefined,
    /** The file it is about is not there: when the server saw that. */
    readonly goneAt?: number | undefined,
    /** Of a 404: the ID that more than one was given, and none has alone. */
    readonly several?: string | undefined,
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
  const answer = apiJson(
    path,
    data === undefined ? undefined : { body: JSON.stringify(data) },
    signal,
    progress,
  );
  // With a key of its own (`once`) whoever sent it asks what became of it.
  const isLost =
    data !== undefined &&
    (isChange(path) || path === "preferences") &&
    !(record(data) && "once" in data);
  return isLost
    ? answer.catch((error: unknown) => {
        throw error instanceof NoAnswer && !(error instanceof NotSent)
          ? new MaybeDone()
          : error;
      })
    : answer;
}

/** What is no JSON: a photo's bytes. */
export async function bytesOf(path: string): Promise<Blob> {
  const response = await reach("/api/" + path, {
    headers: { Authorization: "Bearer " + session },
  });
  if (response.ok) return response.blob();
  const value: unknown = await response.json().catch(() => undefined);
  throw new ApiError(
    response.status,
    record(value) && typeof value.error === "string"
      ? value.error
      : "The photo could not be read.",
  );
}

/** Send a GET or a POST with an already serialized JSON body. What is sent
 * counts as being saved until it is answered (ui/saving.ts). */
export function apiJson(
  path: string,
  post: { body: string } | undefined,
  signal?: AbortSignal,
  progress?: (message: string) => void,
): Promise<unknown> {
  const answer = ask(path, post, signal, progress);
  return post && isChange(path) ? countSaving(answer) : answer;
}
async function ask(
  path: string,
  post: { body: string } | undefined,
  signal?: AbortSignal,
  progress?: (message: string) => void,
): Promise<unknown> {
  const response = await reach("/api/" + path, {
    method: post ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + session,
      ...(path === "project" || path === "run"
        ? { [runBuffersHeader]: "omit" }
        : {}),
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
  const value: unknown = await response.json().catch((error: unknown) => {
    // It broke off within the answer.
    throw error instanceof TypeError ? new NoAnswer() : error;
  });
  if (!response.ok)
    throw new ApiError(
      response.status,
      response.status === 401
        ? "This Studio session has ended."
        : record(value) && typeof value.error === "string"
          ? value.error
          : `Request failed (${response.status})`,
      record(value)
        ? conflictKinds.find((kind) => kind === value.conflictKind)
        : undefined,
      record(value) && typeof value.goneAt === "number"
        ? value.goneAt
        : undefined,
      record(value) && typeof value.several === "string"
        ? value.several
        : undefined,
    );
  return value;
}
export async function events(
  onEvent: (event: StudioEvent) => void,
  signal: AbortSignal,
  onConnected: () => Promise<void>,
): Promise<void> {
  let heard = performance.now(),
    timer: ReturnType<typeof setTimeout> | undefined;
  const listen = () => {
    const left = heard + longestSilence - performance.now();
    if (left <= 0) endAsked();
    else timer = setTimeout(listen, left);
  };
  listen();
  try {
    const response = await reach("/api/events", {
      // Firefox can queue another tab's GET behind this never-ending one
      // before it sees the server's no-store response.
      cache: "no-store",
      headers: {
        Authorization: "Bearer " + session,
        [runBuffersHeader]: "omit",
      },
      signal,
    });
    if (!response.ok || !response.body)
      throw new ApiError(
        response.status,
        "Could not connect to the workspace event stream.",
      );
    // It is read as it comes, also while what came before is still worked on:
    // a sign of life counts when it is there. What waits has an end: past it
    // nothing more is read, and after the silence all is begun anew.
    const heardOf = new TransformStream<Uint8Array, Uint8Array>(
      {
        transform(part, on) {
          heard = performance.now();
          on.enqueue(part);
        },
      },
      undefined,
      new ByteLengthQueuingStrategy({ highWaterMark: 16 * 1024 * 1024 }),
    );
    await eventsFrom(
      response.body.pipeThrough(heardOf),
      onEvent,
      onConnected,
      signal,
    );
  } finally {
    clearTimeout(timer);
    isConnected = false;
  }
}
async function eventsFrom(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: StudioEvent) => void,
  onConnected: () => Promise<void>,
  signal: AbortSignal,
) {
  for await (const value of lines(body)) {
    if (record(value) && value.kind === "connected") {
      isConnected = true;
      for (const read of [...waiting]) read();
      await onConnected();
    } else if (record(value) && value.kind === "run")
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
      typeof value.file.hash === "string" &&
      typeof value.file.seen === "number"
    )
      onEvent(value as unknown as StudioEvent);
    else if (
      record(value) &&
      value.kind === "designs" &&
      record(value.known) &&
      Array.isArray(value.known.designs) &&
      Array.isArray(value.known.clean) &&
      record(value.known.changed)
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
      onEvent({
        kind: "code",
        revision: value.revision,
        unfinished: value.unfinished !== false,
      });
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
