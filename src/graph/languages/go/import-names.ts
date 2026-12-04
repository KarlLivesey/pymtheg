// SPDX-License-Identifier: MIT
/** Package name a non-project import is conventionally referred to by (only used to recognise qualifiers). */
export function conventionalName(path: string): string {
  const parts = path.split("/");
  let last = parts.at(-1) ?? path;
  if (/^v\d+$/.test(last) && parts.length > 1) last = parts.at(-2)!;
  last = last.replace(/\.v\d+$/, "");
  if (last.startsWith("go-")) last = last.slice(3);
  return last.replace(/[.-]/g, "_");
}

/**
 * The names an unnamed import of a package whose clause is not in the
 * checkout may bind (C-14): the last path element, or the one before a
 * `/vN` suffix, without a `.vN` suffix, a `go-` prefix or a `-go` or
 * `.go` suffix, with hyphens dropped or written as underscores.
 */
export function plausibleNames(path: string): string[] {
  const parts = path.split("/");
  const last = parts.at(-1) ?? path;
  const bases = [last];
  if (/^v\d+$/.test(last) && parts.length > 1) bases.push(parts.at(-2)!);
  const seen = new Set<string>();
  const queue = [...bases];
  while (queue.length) {
    const name = queue.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    for (const next of [
      name.replace(/\.v\d+$/, ""),
      name.replace(/^go-/, ""),
      name.replace(/(-go|\.go)$/, ""),
    ])
      if (next && next !== name) queue.push(next);
  }
  const out = new Set<string>();
  for (const name of seen)
    for (const form of [name, name.replace(/-/g, ""), name.replace(/-/g, "_")])
      if (/^[\p{L}_][\p{L}\p{N}_]*$/u.test(form)) out.add(form);
  return [...out].sort();
}
