// SPDX-License-Identifier: MIT
import { relative } from "node:path";
import type { ProjectIR } from "../semantic/core.js";
import { shellWord } from "./explain.js";

/** Show the shortest unambiguous selector for each flow or machine. */
export function entryChoices(ir: ProjectIR): string[] {
  const entries = ir.declarations.filter(
    (d) => d.kind === "flow" || d.kind === "machine",
  );
  const counts = new Map<string, number>();
  for (const d of entries) {
    for (const key of [d.name, d.id])
      counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const root = ir.snapshot.root;
  return (
    entries
      // Duplicate declarations in the same file cannot be selected even by ID.
      .filter((d) => counts.get(d.id) === 1)
      .map((d) => {
        if (counts.get(d.name) === 1) return d.name;
        const file = relative(root ?? process.cwd(), d.span.file);
        const id = file + "#" + d.name;
        // Studio and MCP use project IDs. The CLI accepts a shell argument
        // relative to the working directory, unless it looks like an option.
        if (root) return id;
        return shellWord(id.startsWith("--") ? "./" + id : id);
      })
  );
}
