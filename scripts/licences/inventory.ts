// SPDX-License-Identifier: MIT
// Licence inventory of exactly what the published Pymtheg tarball installs or
// contains. No dependencies beyond Node and the project's own dev tools (Vite
// is used only to read the browser bundle's real module graph).
//
//   node scripts/licences/inventory.ts --write   regenerate docs/licences.md
//                                                 and THIRD-PARTY-NOTICES
//   node scripts/licences/inventory.ts --check   exit 1 if either is stale or
//                                                 a policy problem is found
//
// Needs `npm ci` (dev dependencies included: the bundle is computed by running
// the real Vite build in memory, written nowhere).
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assets,
  bundled,
  compiledIn,
  goHelper,
  vendored,
} from "./inventory-bundled.ts";
import {
  bundledInDist,
  copyrights,
  dependencies,
  noticeFile,
  root,
  type Assessed,
  type Component,
} from "./inventory-packages.ts";
import {
  allowed,
  classify,
  explanations,
  satisfiable,
  spdxIds,
} from "./inventory-policy.ts";
import { render, type Inventory } from "./inventory-render.ts";

export {
  embeddedNotices,
  reviewEmbedded,
  sourceNotices,
  uncoveredNotices,
} from "./inventory-embedded.ts";
export { injectedOrigins, root } from "./inventory-packages.ts";
export { allowed, classify, satisfiable, spdxIds } from "./inventory-policy.ts";
export { render } from "./inventory-render.ts";

/**
 * Problems of one component, from its declared licence and licence/notice
 * texts. The licence gate (`blocking`) and the test both use this.
 */
export function assess(c: Component & Partial<Assessed>): Assessed {
  const grant = c.texts.filter((_, i) => !noticeFile.test(c.files[i]!));
  // A notice file quotes other projects' licences; it is not the grant.
  c.found = [...new Set(grant.flatMap(classify))];
  // Every licence found anywhere in the package's licence or notice files.
  c.embedded = [...new Set(c.texts.flatMap(classify))];
  // Only the licence files' own copyright lines (a notice quotes other projects').
  c.copyright = copyrights(grant);
  const declared = spdxIds(c.declared);
  c.problems = [...(c.preProblems ?? [])];
  if (c.unattributed)
    c.problems.push("build-tool code in the bundle with no known origin");
  if (!c.files.some((f) => !noticeFile.test(f)))
    c.problems.push("no licence text in the package");
  if (!c.declared) c.problems.push("no declared licence");
  else if (!satisfiable(c.declared))
    c.problems.push(`declared ${c.declared} is outside the allow-list`);
  const extra = c.found.filter((id) => !declared.includes(id));
  if (c.found.length && extra.length)
    c.problems.push(
      `licence file reads as ${extra.join(", ")} but ${c.declared ?? "nothing"} is declared`,
    );
  const disallowed = c.found.filter((id) => !allowed.has(id));
  if (disallowed.length)
    c.problems.push(
      `licence file reads as ${disallowed.join(", ")}, outside the allow-list`,
    );
  if (c.files.length && !c.found.length)
    c.problems.push("licence file text not recognised");
  const reviewed = explanations[c.name];
  const grantHash = createHash("sha256").update(grant.join("")).digest("hex");
  c.explanation = undefined;
  if (c.problems.length && reviewed) {
    if (reviewed.sha256 !== grantHash)
      c.problems.push(
        "the reviewed explanation was written for a different licence text; review it again",
      );
    else c.explanation = reviewed.text;
  }
  c.allowedByReview =
    reviewed && reviewed.sha256 === grantHash ? reviewed.allows : [];
  return c as Assessed;
}
/**
 * Problems that block shipping: a licence outside the allow-list (declared, or
 * read from a licence file without a reviewed explanation), missing licence
 * text, or build-tool code with no known origin.
 */
export function blocking(c: Assessed): string[] {
  return c.problems.filter(
    (p) =>
      /no licence text|no known origin|no declared licence|^declared .* outside the allow-list/.test(
        p,
      ) ||
      /reviewed explanation was written for a different licence text|not covered by its licence file|embedded notice no longer matches/.test(
        p,
      ) ||
      (/^licence file reads as (.*), outside the allow-list$/.test(p) &&
        /^licence file reads as (.*), outside the allow-list$/
          .exec(p)![1]!
          .split(", ")
          .some((id) => !(c.allowedByReview ?? []).includes(id))),
  );
}
export async function collect(): Promise<Inventory> {
  const bundle = await bundled();
  // Every component is assessed in place just below.
  const components = [
    ...(await dependencies()),
    ...bundle.components,
    ...(await bundledInDist()),
    ...(await vendored()),
    ...(await compiledIn()),
  ] as Assessed[];
  for (const c of components) assess(c);
  components.sort((a, b) =>
    a.name === b.name
      ? a.version < b.version
        ? -1
        : 1
      : a.name < b.name
        ? -1
        : 1,
  );
  const provenance = bundle.provenance.sort((a, b) =>
    a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1,
  );
  return {
    components,
    provenance,
    go: await goHelper(),
    assets: await assets(),
  };
}

export async function generate(): Promise<
  { data: Inventory } & Awaited<ReturnType<typeof render>>
> {
  const data = await collect();
  return { data, ...(await render(data)) };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const mode = process.argv[2];
  const { data, markdown, notices } = await generate();
  const targets: [string, string][] = [
    [join(root, "docs/licences.md"), markdown],
    [join(root, "THIRD-PARTY-NOTICES"), notices],
  ];
  if (mode === "--write") {
    const { writeFile } = await import("node:fs/promises");
    for (const [file, text] of targets) await writeFile(file, text);
  } else if (mode === "--check") {
    let stale = false;
    for (const [file, text] of targets)
      if (!existsSync(file) || (await readFile(file, "utf8")) !== text) {
        console.error(
          `${relative(root, file)} is out of date; run node scripts/licences/inventory.ts --write`,
        );
        stale = true;
      }
    const blocked = data.components.filter((c) => blocking(c).length);
    for (const c of blocked)
      console.error(`${c.name}@${c.version}: ${blocking(c).join("; ")}`);
    process.exitCode = stale || blocked.length ? 1 : 0;
  } else {
    process.stdout.write(markdown);
  }
}
