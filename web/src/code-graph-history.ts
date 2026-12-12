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

export function useGraphHistory() {
  const [{ visits, index }, setHistory] = useState<{
    visits: Visit[];
    index: number;
  }>({
    visits: [{ level: { type: "folder", dir: "" }, selected: null }],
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
    if (level.type === "focus") selected = level.id;
    if (level.type === "path") selected = level.from;
    // Jumping to another declaration in this file can reuse the loaded file.
    if (JSON.stringify(level) === JSON.stringify(current.level)) {
      if (selected === current.selected) return;
      level = current.level;
    }
    const next = visits.slice(Math.max(0, index + 2 - MAX_VISITS), index + 1);
    next.push({ level, selected });
    setHistory({ visits: next, index: next.length - 1 });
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
