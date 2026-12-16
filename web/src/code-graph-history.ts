// SPDX-License-Identifier: MIT
import { useState } from "react";
import type { Level } from "./code-graph-draw";

// Keep only locations in this view. Revisiting a level uses the normal graph
// and plan reads, so history never owns a second copy of their results.
interface Visit {
  level: Level;
  selected: string | null;
}
const MAX_VISITS = 50;

export type GraphStart = "project" | { file: string; id: string };

export function useGraphHistory(start: GraphStart = "project") {
  const [{ visits, index }, setHistory] = useState<{
    visits: Visit[];
    index: number;
  }>({
    visits: [
      start === "project"
        ? { level: { type: "folder", dir: "" }, selected: null }
        : {
            level: { type: "file", path: start.file, anchor: start.id },
            selected: start.id,
          },
    ],
    index: 0,
  });
  const current = visits[index]!;

  function setSelected(selected: string | null) {
    // A plan edit can finish after the user has left its level.
    setHistory((old) => {
      if (old.visits[old.index] !== current) return old;
      const next = old.visits.slice();
      next[old.index] = { level: current.level, selected };
      return { visits: next, index: old.index };
    });
  }

  function setLevel(level: Level, selected: string | null = null) {
    // Only a jump requests the page containing a declaration. Selecting
    // another node on that page must not trigger another file read.
    if (level.type === "file" && selected?.startsWith("symbol:"))
      level = { type: "file", path: level.path, anchor: selected };
    if (level.type === "focus") selected = level.id;
    if (level.type === "path") selected = level.from;
    // Enter selects a node and opens it in one event. Keep that selection
    // on the visit Back will return to.
    setHistory((old) => {
      const previous = old.visits[old.index]!;
      const same = JSON.stringify(level) === JSON.stringify(previous.level);
      if (same && selected === previous.selected) return old;
      const next = old.visits.slice(
        Math.max(0, old.index + 2 - MAX_VISITS),
        old.index + 1,
      );
      // A jump within the same file can reuse the loaded level.
      next.push({ level: same ? previous.level : level, selected });
      return { visits: next, index: next.length - 1 };
    });
  }

  return {
    ...current,
    setSelected,
    setLevel,
    back: index > 0 ? () => setHistory({ visits, index: index - 1 }) : null,
    forward:
      index + 1 < visits.length
        ? () => setHistory({ visits, index: index + 1 })
        : null,
  };
}
