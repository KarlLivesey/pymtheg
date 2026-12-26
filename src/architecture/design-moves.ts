// SPDX-License-Identifier: MIT
/** A record under another ID on one side of a comparison (design-together.ts),
 * with all that leads to it there: as if it had had that ID from the start. */
import {
  isVersion,
  orderFile,
  recordFile,
  recordsIn,
  type OneSide,
} from "./design-belongs.js";
import { fileDigest } from "./design-folder.js";
import { fileName, recordText, type DesignText } from "./design-text.js";
import { renameInGates, reviewGateFolder } from "./review-gate.js";
import type { PlanItem } from "./schema.js";

export interface Move {
  /** The file of the ID it had. */
  path: string;
  name: string;
  to: string;
  /** All the IDs it had, for one that was renamed. A new record that gives way
   * to another with its ID was not: it would later be taken for that one, so
   * only the history says which ID it had. */
  previousIds?: string[] | undefined;
}

const documents = "documents/",
  gates = documents + reviewGateFolder;
export const recordName = (path: string) =>
  /^plan\/records\/(.+)\.json$/.exec(path)?.[1];

/** `side` with its record under the new ID, and all that leads to it in the
 * files `isOwn` says are to be looked at. A version that is finished keeps the
 * ID it was finished with, as after any rename. */
export function moveRecord(
  side: OneSide,
  { path, name, to, previousIds }: Move,
  isOwn: (path: string, digest: string) => boolean,
  /** Whether the text of a file is known. */
  isKnown: (path: string, digest: string) => boolean = () => true,
): OneSide {
  const [from, into] = [fileName(name), fileName(to)];
  const texts: DesignText = new Map(),
    gone = new Set<string>([path]);
  const isIt = (id: unknown) => id === "plan:" + name;
  const record = (text: string) => {
    const item = JSON.parse(text) as PlanItem,
      { parent, links } = item,
      { ["plan:" + name]: reviewed, ...others } = item.linkBaselines ?? {};
    const next: PlanItem = {
      ...(item.id !== name
        ? item
        : { ...item, id: to, ...(previousIds ? { previousIds } : {}) }),
      ...(isIt(parent) ? { parent: "plan:" + to } : {}),
      links: links.map((link) =>
        isIt(link.target) ? { ...link, target: "plan:" + to } : link,
      ),
      // What was last reviewed of it goes with it, as in any rename.
      ...(reviewed === undefined
        ? {}
        : { linkBaselines: { ...others, ["plan:" + to]: reviewed } }),
    };
    return recordText(next);
  };
  texts.set(recordFile(into), record(side.textOf(path)));
  const finished = new Set(
    [...side.digests].flatMap(([at, digest]) =>
      isVersion(at) &&
      isKnown(at, digest) &&
      (JSON.parse(side.textOf(at)) as { status?: unknown }).status ===
        "finished"
        ? [at.slice(0, at.lastIndexOf("/"))]
        : [],
    ),
  );
  for (const [at, digest] of side.digests) {
    if (at === path || !isOwn(at, digest)) continue;
    if (at.startsWith(gates)) {
      const text = side.textOf(at),
        [gate] = renameInGates(
          [{ path: at.slice(documents.length), text }],
          [{ from: name, to }],
        );
      if (gate && gate.text !== text) texts.set(at, gate.text);
      continue;
    }
    if (!recordsIn(at, side).includes(from)) continue;
    const text = side.textOf(at);
    if (at.startsWith("plan/records/")) texts.set(at, record(text));
    else if (at.startsWith("versions/")) {
      if (finished.has(at.split("/", 2).join("/"))) continue;
      gone.add(at);
      texts.set(
        at.slice(0, at.lastIndexOf("/") + 1) + into + ".json",
        JSON.stringify({ ...(JSON.parse(text) as object), item: to }) + "\n",
      );
    } else {
      const link = JSON.parse(text) as { key: string; body: object };
      const [, ...symbol] = JSON.parse(link.key) as unknown[];
      texts.set(
        at,
        JSON.stringify(
          {
            ...link,
            key: JSON.stringify(["plan:" + to, ...symbol]),
            body: { ...link.body, record: "plan:" + to },
          },
          null,
          2,
        ) + "\n",
      );
    }
  }
  const order = side.digests.get(orderFile);
  if (order !== undefined && isKnown(orderFile, order))
    texts.set(
      orderFile,
      side
        .textOf(orderFile)
        .split("\n")
        .map((line) => (line === from ? into : line))
        .join("\n"),
    );
  const digests = new Map(
    [...side.digests].filter(([at]) => !gone.has(at) || texts.has(at)),
  );
  for (const [at, text] of texts) digests.set(at, fileDigest(text));
  return {
    digests,
    textOf: (at: string) => texts.get(at) ?? side.textOf(at),
  };
}
