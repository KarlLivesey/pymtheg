// SPDX-License-Identifier: MIT
// The stored body of a graph link (schema 6). A link row's columns hold its
// id, file, module, origin and source symbol, and its target, candidates,
// library targets, class and statuses come from their own rows and joins;
// the body holds only the rest, the link's draft (kind, target name, range,
// source key, data). Before schema 6 the body held the whole link, about
// half of it what the columns already hold (on microsoft/TypeScript, 889 MB
// of link bodies in a 4.1 GB store). A reader gets back the same link in
// the same key order either way.
import type { GraphLink } from "./types.js";

/** A link's stored body: its own fields (not the row's), in their order. */
export function linkBody(link: GraphLink): string {
  const {
    id: _id,
    file: _file,
    module: _module,
    origin: _origin,
    sourceId: _sourceId,
    targetId: _targetId,
    targetStatus: _targetStatus,
    sourceStatus: _sourceStatus,
    candidates: _candidates,
    resolution: _resolution,
    libraries: _libraries,
    ...draft
  } = link;
  void [_id, _file, _module, _origin, _sourceId, _targetId, _targetStatus];
  void [_sourceStatus, _candidates, _resolution, _libraries];
  return JSON.stringify(draft);
}

/** The columns a link is read back with. */
export interface LinkColumns {
  id: string;
  file: string;
  module: string;
  origin: "parse" | "analysis";
  source: string | null;
}

/**
 * A stored link as written: the body's fields, then the row's, in the order
 * its writer made them (`fileFacts` for parsed links, `resolutionFacts` for
 * added ones). The caller sets the target, candidates, class and statuses
 * from their rows; until then they read as written, unresolved. A body from
 * before schema 6 already holds every field, which keeps its place.
 */
export function linkFromBody(body: string, row: LinkColumns): GraphLink {
  const draft = JSON.parse(body) as GraphLink;
  const { id, file, module, origin } = row;
  const sourceId = row.source;
  return origin === "analysis"
    ? {
        ...draft,
        id,
        file,
        module,
        origin,
        sourceId,
        targetId: null,
        targetStatus: null,
        sourceStatus: draft.sourceStatus,
        candidates: [],
        resolution: "unresolved",
      }
    : {
        ...draft,
        id,
        file,
        module,
        origin,
        sourceStatus: draft.sourceStatus,
        targetStatus: null,
        candidates: [],
        sourceId,
        targetId: null,
        resolution: "unresolved",
      };
}
