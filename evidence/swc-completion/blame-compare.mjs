// blame-compare.mjs AFFECTED_REGEX BASE.json VARIANT.json...
// Compares blame-run.mjs outputs with the baseline. For each variant it
// reports:
// - programs built;
// - files that newly fail and files that recover;
// - per-site outcome deltas on files analysed in both runs, counting
//   resolved sites (any checkout target) and library sites;
// - every site that had exactly one checkout target in either run and
//   changed. It is "affected" when its target name matches AFFECTED_REGEX
//   (the flagged merged export's owner) or a target is in a file that only
//   one run failed. Any other such change is a blocker;
// - the outcome of every affected-binding site in recovered files: withheld
//   (no target) or bound, with the targets.
import { readFileSync } from "node:fs";
const [pattern, basePath, ...variantPaths] = process.argv.slice(2);
const affectedName = new RegExp(pattern);
const load = (path) => JSON.parse(readFileSync(path, "utf8"));
const base = load(basePath);
const failed = (run, path) => run.files[path]?.status === "failed";
const key = (site) => `${site.site}\0${site.name}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const definite = (site) => site?.targets.length === 1 && site.library.length === 0;
const tally = (run) => {
  let resolved = 0;
  let library = 0;
  for (const file of Object.values(run.files))
    for (const site of file.sites) {
      if (site.targets.length) resolved++;
      else if (site.library.length) library++;
    }
  return { resolved, library };
};
const report = { baseline: { programs: base.programs, ...tally(base) }, variants: [] };
for (const variantPath of variantPaths) {
  const run = load(variantPath);
  const paths = [...new Set([...Object.keys(base.files), ...Object.keys(run.files)])].sort();
  const newlyFailed = paths.filter((path) => !failed(base, path) && failed(run, path));
  const recovered = paths.filter((path) => failed(base, path) && !failed(run, path));
  const toggled = new Set([...newlyFailed, ...recovered]);
  const touchesToggled = (site) =>
    site?.targets.some((target) => toggled.has(target.split("#")[0]));
  const affected = (site) => affectedName.test(site?.name ?? "") || touchesToggled(site);
  const changes = { sites: 0, affected: [], blockers: [] };
  for (const path of paths) {
    if (failed(base, path) || failed(run, path)) continue;
    const before = new Map((base.files[path]?.sites ?? []).map((site) => [key(site), site]));
    const after = new Map((run.files[path]?.sites ?? []).map((site) => [key(site), site]));
    for (const siteKey of new Set([...before.keys(), ...after.keys()])) {
      const a = before.get(siteKey);
      const b = after.get(siteKey);
      if (same(a, b)) continue;
      changes.sites++;
      if (!definite(a) && !definite(b)) continue;
      const entry = { path, site: (a ?? b).site, name: (a ?? b).name, before: a ?? null, after: b ?? null };
      (affected(a) || affected(b) ? changes.affected : changes.blockers).push(entry);
    }
  }
  const recoveredBindings = recovered.flatMap((path) =>
    run.files[path].sites
      .filter((site) => affectedName.test(site.name) && site.site.split("@")[0] !== "contains")
      .map((site) => ({
        path,
        site: site.site,
        name: site.name,
        withheld: site.targets.length === 0 && site.library.length === 0,
        targets: site.targets,
        reason: site.reason,
      })),
  );
  report.variants.push({
    variant: variantPath.split("/").pop(),
    failedByExperiment: run.failed.length,
    programs: run.programs,
    ...tally(run),
    newlyFailed: newlyFailed.map((path) => `${path}: ${(run.files[path].diagnostic ?? "").slice(0, 120)}`),
    recovered,
    stillFailedWithAssertion: paths.filter(
      (path) => failed(run, path) && /Unhandled declaration kind/.test(run.files[path].diagnostic ?? ""),
    ),
    changedSitesOnFilesAnalysedInBoth: changes.sites,
    affectedDefiniteChanges: changes.affected,
    blockerDefiniteChanges: changes.blockers,
    recoveredBindings,
  });
}
console.log(JSON.stringify(report, null, 1));
