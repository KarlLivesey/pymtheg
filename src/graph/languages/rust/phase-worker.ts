// SPDX-License-Identifier: MIT
import "../../../shared/quiet-warnings.js";
import { parentPort, workerData } from "node:worker_threads";
import { rustPhases } from "./index.js";
import { prepareDependencyParser } from "./dependency-facts.js";
import { DECISION_PAGE, decisionGroups } from "./decision-groups.js";
import type { AddedLink, LinkResolution } from "../../types.js";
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
  // A result whose files go back a page at a time: the receiving thread
  // never decodes them all at once.
  const files = (result as { files?: unknown[] }).files;
  const decided = (
    result as {
      result?: { resolutions?: LinkResolution[]; links?: AddedLink[] };
    }
  ).result;
  if (
    request.pagedDecisions &&
    Array.isArray(decided?.resolutions) &&
    Array.isArray(decided.links)
  ) {
    // The decisions go back grouped by file, a page of files at a time.
    const links =
      (request.context as { links?: { id: string; file: string }[] }).links ??
      [];
    const groups = decisionGroups(links, decided.resolutions, decided.links);
    for (let start = 0; start < groups.length; start += DECISION_PAGE)
      send({
        kind: "decisions",
        groups: groups.slice(start, start + DECISION_PAGE),
      });
    send({
      kind: "done",
      result: {
        ...result,
        result: { ...decided, resolutions: [], links: [] },
      } as unknown as typeof result,
    });
  } else if (request.pagedFiles && Array.isArray(files)) {
    for (let start = 0; start < files.length; start += FILE_PAGE)
      send({ kind: "files", files: files.slice(start, start + FILE_PAGE) });
    send({ kind: "done", result: { ...result, files: [] } as typeof result });
  } else send({ kind: "done", result });
} catch (error) {
  send({
    kind: "error",
    message: error instanceof Error ? error.message : String(error),
  });
}
