// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useRef, type RefObject } from "react";
import type { Level } from "./code-graph-draw";

export function GraphBreadcrumbs({
  level,
  passed,
  graph,
  ready,
  setLevel,
  isTitled,
}: {
  level: Level;
  /** Folders with nothing to choose from: a way back to one leads here again. */
  passed: ReadonlySet<string>;
  graph: RefObject<HTMLElement | null>;
  ready: boolean;
  setLevel: (level: Level) => void;
  /** The page has the last of them as its title. */
  isTitled: boolean;
}) {
  const crumbs = useMemo(() => crumbsOf(level), [level]);
  // A breadcrumb disappears on arrival. Hand focus to its child unless
  // the user moved elsewhere while the folder was loading.
  const pendingCrumb = useRef<Level | null>(null);
  useEffect(() => {
    if (pendingCrumb.current !== level || !ready) return;
    pendingCrumb.current = null;
    if (
      level.type === "folder" &&
      level.anchor &&
      graph.current === document.activeElement
    )
      graph.current
        ?.querySelector<
          HTMLElement | SVGElement
        >(`[data-row="${CSS.escape(level.anchor)}"], [data-node="${CSS.escape(level.anchor)}"]`)
        ?.focus();
  }, [graph, level, ready]);
  return (
    <nav
      aria-label="Graph level"
      // With no way back there is nothing to see that the title does not say.
      className={`code-graph-crumbs ${isTitled && crumbs.length === 1 ? "sr-only" : ""}`.trim()}
    >
      {crumbs.map((crumb, i) => (
        <span key={i}>
          {i > 0 && " / "}
          {i === crumbs.length - 1 ? (
            <strong aria-current="location">{crumb.label}</strong>
          ) : crumb.level.type === "folder" && passed.has(crumb.level.dir) ? (
            crumb.label
          ) : (
            <button
              className="text-link"
              onClick={() => {
                graph.current?.focus({ preventScroll: true });
                pendingCrumb.current = crumb.level;
                setLevel(crumb.level);
              }}
            >
              {crumb.label}
            </button>
          )}
        </span>
      ))}
    </nav>
  );
}

/** The path above the graph: folders, the file, and what is focused. */
function crumbsOf(level: Level): { label: string; level: Level }[] {
  const path =
    level.type === "folder"
      ? level.dir
      : level.type === "file"
        ? level.path
        : level.type === "plan"
          ? ""
          : level.file;
  const parts = path ? path.split("/") : [];
  const folder = (depth: number): Level => {
    const dir = parts.slice(0, depth).join("/");
    const anchor = parts[depth];
    return { type: "folder", dir, ...(anchor ? { anchor } : {}) };
  };
  const list: { label: string; level: Level }[] = [
    { label: "Project", level: folder(0) },
    ...parts.map((part, i): { label: string; level: Level } => ({
      label: part,
      level:
        level.type !== "folder" && i === parts.length - 1
          ? { type: "file", path }
          : folder(i + 1),
    })),
  ];
  if (level.type === "focus")
    list.push({
      label:
        level.direction === "out"
          ? `what ${level.name} uses`
          : `who uses ${level.name}`,
      level,
    });
  if (level.type === "path")
    list.push({ label: `call path from ${level.name}`, level });
  if (level.type === "plan")
    list.push({ label: `inside planned ${level.title}`, level });
  return list;
}
