// SPDX-License-Identifier: MIT
import "../../../shared/quiet-warnings.js";
import {
  parentPort,
  receiveMessageOnPort,
  workerData,
} from "node:worker_threads";
import { rustPhases } from "./index.js";
import { prepareDependencyParser } from "./dependency-facts.js";
import {
  DECISION_PAGE,
  decisionGroups,
  linksOf,
  pagesOf,
  withoutDecisions,
  type ParsedLink,
} from "./decision-groups.js";
import type { AnalyzedFile, LinkDraft } from "../../types.js";
import type { TakeFile } from "./index-by-turn.js";
import type {
  DecisionGroup,
  PartMessage,
  PhaseMessage,
  PhaseRequest,
} from "./phase-runner.js";

const request = workerData as PhaseRequest;
/** Result files sent back per message, with `pagedFiles`. */
const FILE_PAGE = 256;
// A request sent in parts: each part's lists join the context's lists of
// the same names, in the order they arrive.
const arrived = request.parts
  ? new Promise<void>((resolve) => {
      const context = request.context as unknown as Record<string, unknown[]>;
      parentPort!.on("message", (message: PartMessage) => {
        if (message.kind === "end") return resolve();
        for (const [name, items] of Object.entries(message.part)) {
          // Records come as text, decoded as it arrives: none of it is held.
          const records = name === "records";
          const list = (context[records ? "files" : name] ??= []);
          for (const item of items)
            list.push(records ? JSON.parse(item as string) : item);
        }
      });
    })
  : undefined;
await prepareDependencyParser();
await arrived;
const send = (message: PhaseMessage) => parentPort!.postMessage(message);
/** One file's own links after the other, asked for a page at a time. */
function ownLinks({ port, arrived }: NonNullable<PhaseRequest["own"]>) {
  let page: string[] = [],
    start = 0;
  return (index: number) => {
    if (index >= start + page.length) {
      Atomics.store(arrived, 0, 0);
      send({ kind: "own", from: index });
      Atomics.wait(arrived, 0, 0);
      const { message } = receiveMessageOnPort(port) as { message: string[] };
      page = message;
      start = index;
    }
    return JSON.parse(page[index - start]!) as LinkDraft[];
  };
}
/** Hands files and their decisions back a page at a time. */
function handBack() {
  let files: AnalyzedFile[] = [],
    groups: DecisionGroup[] = [],
    turns = 0;
  const flush = () => {
    if (files.length) send({ kind: "files", files });
    if (groups.length) send({ kind: "decisions", groups });
    [files, groups, turns] = [[], [], 0];
  };
  const take: TakeFile = (file, path, { resolutions, links }) => {
    if (file) files.push(file);
    if (resolutions.length || links.length)
      groups.push({ file: path, resolutions, links });
    if (++turns === DECISION_PAGE) flush();
  };
  return { take, flush };
}
try {
  const reportLinks = request.reportLinks
    ? (done: number, total: number) => send({ kind: "links", done, total })
    : undefined;
  const back = handBack();
  const result =
    request.phase === "analyzeByTurn"
      ? rustPhases.analyzeByTurn(
          request.context,
          ownLinks(request.own!),
          back.take,
          reportLinks,
        )
      : request.phase === "analyze"
        ? rustPhases.analyze(request.context, reportLinks)
        : request.phase === "analyzeScoped"
          ? rustPhases.analyzeScoped(request.context)
          : rustPhases.resolve(request.context);
  back.flush();
  // A result whose files or decisions go back a page at a time: the
  // receiving thread never decodes them all at once.
  const files = (result as { files?: AnalyzedFile[] }).files;
  let rest: object = result;
  if (request.pagedDecisions && "resolution" in result && files) {
    for (const groups of pagesOf(
      decisionGroups(
        linksOf(request.context.projectId, files),
        result.resolution,
      ),
      DECISION_PAGE,
    ))
      send({ kind: "decisions", groups });
    rest = { ...rest, resolution: withoutDecisions(result.resolution) };
  } else if (request.pagedDecisions && "result" in result) {
    const links = (request.context as { links?: ParsedLink[] }).links ?? [];
    for (const groups of pagesOf(
      decisionGroups(links, result.result),
      DECISION_PAGE,
    ))
      send({ kind: "decisions", groups });
    rest = { ...rest, result: withoutDecisions(result.result) };
  }
  if (request.pagedFiles && files) {
    for (const page of pagesOf(files, FILE_PAGE))
      send({ kind: "files", files: page });
    rest = { ...rest, files: [] };
  }
  send({ kind: "done", result: rest as typeof result });
} catch (error) {
  send({
    kind: "error",
    message: error instanceof Error ? error.message : String(error),
  });
}
