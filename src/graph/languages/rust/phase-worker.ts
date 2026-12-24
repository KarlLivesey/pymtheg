// SPDX-License-Identifier: MIT
import "../../../shared/quiet-warnings.js";
import { parentPort, workerData } from "node:worker_threads";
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
import type { AnalyzedFile } from "../../types.js";
import type {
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
          const list = (context[name] ??= []);
          for (const item of items) list.push(item);
        }
      });
    })
  : undefined;
await prepareDependencyParser();
await arrived;
const send = (message: PhaseMessage) => parentPort!.postMessage(message);
try {
  const result =
    request.phase === "analyze"
      ? rustPhases.analyze(
          request.context,
          request.reportLinks
            ? (done, total) => send({ kind: "links", done, total })
            : undefined,
        )
      : request.phase === "analyzeScoped"
        ? rustPhases.analyzeScoped(request.context)
        : rustPhases.resolve(request.context);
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
