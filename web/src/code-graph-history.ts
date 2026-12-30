// SPDX-License-Identifier: MIT
// Where one is in the code graph: a level and what is selected on it. The
// browser's history keeps the way there; a level come back to is read again
// as any other, so history never owns a second copy of a result.
import { useEffectEvent, useLayoutEffect, useState } from "react";
import { writeAddress, type Address } from "./address";
import { MOST_USES_LISTED } from "../../src/shared/graph-pages";
import type { Level } from "./code-graph-draw";
import type { Ask } from "./useAddress";

export interface GraphPlace {
  level: Level;
  selected: string | null;
  /** A file or a folder is drawn, not listed. */
  isDrawn?: boolean;
  /** How much of a list of users is shown, where it is not the usual. */
  listed?: Listed;
}
export interface Listed {
  rows?: number;
  /** Of those in tests; 0 is folded. */
  tests?: number;
  /** 1 where the calls that only share the name are unfolded. */
  named?: number;
}
const listedIn = ({ rows, tests, named }: Address): Listed => {
  const number = (said: string | undefined) =>
    said !== undefined && /^\d+$/.test(said) && +said <= MOST_USES_LISTED
      ? +said
      : undefined;
  const [all, some, same] = [rows, tests, named].map(number);
  return {
    ...(all ? { rows: all } : {}),
    ...(some === undefined ? {} : { tests: some }),
    ...(same ? { named: same } : {}),
  };
};
export type GraphStart = "project" | { file: string; id: string } | GraphPlace;

const depth = (said: string | undefined, most: number) =>
  Math.min(most, Math.max(1, Number(said) || 1));

/** The level an address names; the project's own for one it cannot read. */
export function codeLevel(address: Address): GraphPlace {
  const { graph, id, name = "", file = "" } = address;
  const selected = address.selected ?? null;
  const page = Number(address.page) > 0 ? { page: Number(address.page) } : {};
  const anchor = address.at ? { anchor: address.at } : {};
  if (graph === "file" && file)
    return {
      level: {
        type: "file",
        path: file,
        ...page,
        ...anchor,
        ...(Number(address.line) > 0 ? { line: Number(address.line) } : {}),
      },
      selected,
      ...(address.drawn ? { isDrawn: true } : {}),
    };
  if (graph === "focus" && id)
    return {
      level: {
        type: "focus",
        id,
        name,
        file,
        direction: address.direction === "in" ? "in" : "out",
        depth: depth(address.depth, 4),
        ...(address.under ? { under: address.under } : {}),
      },
      selected,
      listed: listedIn(address),
    };
  if (graph === "path" && id && address.to)
    return {
      level: {
        type: "path",
        from: id,
        to: address.to,
        name,
        file,
        depth: depth(address.depth, 10),
      },
      selected,
    };
  if (graph === "plan" && id)
    return { level: { type: "plan", item: id, title: name || id }, selected };
  return {
    level: { type: "folder", dir: address.folder ?? "", ...page, ...anchor },
    selected,
    ...(address.drawn ? { isDrawn: true } : {}),
  };
}

export function codeAddress({
  level,
  selected,
  listed,
  isDrawn,
}: GraphPlace): Address {
  const small = {
    ...(selected ? { selected } : {}),
    ...("page" in level && level.page ? { page: String(level.page) } : {}),
  };
  switch (level.type) {
    case "folder":
      return {
        view: "code",
        folder: level.dir,
        ...(level.anchor ? { at: level.anchor } : {}),
        ...(isDrawn ? { drawn: "1" } : {}),
        ...small,
      };
    case "file":
      return {
        view: "code",
        graph: "file",
        file: level.path,
        ...(level.anchor ? { at: level.anchor } : {}),
        ...(level.line ? { line: String(level.line) } : {}),
        ...(isDrawn ? { drawn: "1" } : {}),
        ...small,
      };
    case "focus":
      return {
        view: "code",
        graph: "focus",
        id: level.id,
        name: level.name,
        file: level.file,
        direction: level.direction,
        depth: String(level.depth),
        ...(level.under ? { under: level.under } : {}),
        ...Object.fromEntries(
          Object.entries(listed ?? {}).map(([name, n]) => [name, String(n)]),
        ),
        ...small,
      };
    case "path":
      return {
        view: "code",
        graph: "path",
        id: level.from,
        to: level.to,
        name: level.name,
        file: level.file,
        depth: String(level.depth),
        ...small,
      };
    case "plan":
      return {
        view: "code",
        graph: "plan",
        id: level.item,
        name: level.title,
        ...small,
      };
  }
}

export function startPlace(start: GraphStart): GraphPlace {
  if (start === "project")
    return { level: { type: "folder", dir: "" }, selected: null };
  if ("level" in start) return start;
  return {
    level: { type: "file", path: start.file, anchor: start.id },
    selected: start.id,
  };
}

export function useGraphPlace(
  start: GraphStart,
  ask: Ask,
  onShown: (address: Address) => void,
) {
  const [current, setCurrent] = useState(() => startPlace(start));
  // Back, Forward or a typed address while the graph is shown.
  const [asked, setAsked] = useState(ask.count);
  if (asked !== ask.count) {
    setAsked(ask.count);
    if (ask.address.view === "code") setCurrent(codeLevel(ask.address));
  }
  const said = writeAddress(codeAddress(current));
  const say = useEffectEvent(() => onShown(codeAddress(current)));
  useLayoutEffect(() => say(), [said]);

  function setSelected(selected: string | null) {
    // A plan edit can finish after the user has left its level.
    setCurrent((old) => (old === current ? { ...old, selected } : old));
  }
  function setLevel(level: Level, selected: string | null = null) {
    // Only a jump requests the page containing a declaration. Selecting
    // another node on that page must not trigger another file read.
    if (level.type === "file" && selected?.startsWith("symbol:"))
      level = {
        type: "file",
        path: level.path,
        anchor: selected,
        ...(level.line ? { line: level.line } : {}),
      };
    if (level.type === "focus") selected = level.id;
    if (level.type === "path") selected = level.from;
    // A jump within the same file can reuse the loaded level.
    setCurrent((old) => ({
      level:
        JSON.stringify(level) === JSON.stringify(old.level) ? old.level : level,
      selected,
    }));
  }
  return {
    ...current,
    setSelected,
    setDrawn: (isDrawn: boolean) => setCurrent((old) => ({ ...old, isDrawn })),
    setListed: (listed: Listed) => setCurrent((old) => ({ ...old, listed })),
    setLevel,
    /** Before going in from a node: Back comes back to it. */
    goingInto: (id: string) =>
      onShown(codeAddress({ ...current, selected: id })),
  };
}
