// SPDX-License-Identifier: MIT
// One-command coverage and speed scoreboard: sweeps the pinned corpus with a
// build in the modes every report uses, exports each run and prints Level 2 per
// pin, per language and overall, with each pin's cold index wall time and peak
// memory. Go is source-only. TypeScript is scored from the
// installed graph when that finished, else from the source-only graph. Rust is
// reported in both modes. Every run reads one fixed private CARGO_HOME, because
// Rust results depend on the crate cache. Every pin runs to completion unless
// --wall-minutes is given, so the score does not depend on machine speed.
//   node scripts/sweep/scoreboard.mjs --build <built checkout> --out <dir> [--manifest sweep/repos.json]
//     [--parallel 4] [--wall-minutes N] [--cargo-home <dir>] [--score-only]
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { libraryScore } from "./coverage-rules.mjs";

const here = dirname(new URL(import.meta.url).pathname);
const { values } = parseArgs({ options: {
  build: { type: "string" }, out: { type: "string" }, manifest: { type: "string", default: "sweep/repos.json" },
  parallel: { type: "string", default: "4" }, "wall-minutes": { type: "string", default: "none" }, "cargo-home": { type: "string" }, "score-only": { type: "boolean" },
} });
if (!values.build || !values.out) throw Error("Use --build <built checkout> and --out <dir>");
const out = resolve(values.out);
const build = resolve(values.build);
mkdirSync(out, { recursive: true });

// Runs: the default run (every language, source-only), then each alternate mode.
const runs = [
  { name: "source", flags: [] },
  { name: "installed", flags: ["--installed"] },
  { name: "rust-toolchain", flags: ["--rust-toolchain"] },
];

if (!values["score-only"]) {
  const cargoHome = values["cargo-home"] ? resolve(values["cargo-home"]) : join(out, "cargo-home");
  if (!values["cargo-home"] && !existsSync(cargoHome)) {
    // A fixed copy of the user's crate cache, so a fetch elsewhere cannot change the results.
    const user = process.env.CARGO_HOME || join(homedir(), ".cargo");
    for (const part of ["registry", "git", "config.toml", "config"])
      if (existsSync(join(user, part))) cpSync(join(user, part), join(cargoHome, part), { recursive: true });
  }
  const env = { ...process.env, CARGO_HOME: cargoHome };
  // An unfinished pin is a row of the scoreboard, so a run's exit status only gets logged.
  await Promise.all(runs.map(({ name, flags }) => new Promise((done) => {
    const child = spawn(process.execPath, [join(here, "run.mjs"), "--manifest", values.manifest, "--local-build", build,
      "--parallel", values.parallel, "--wall-minutes", values["wall-minutes"], "--scratch", join(out, name), "--output", join(out, `${name}-run.json`), ...flags],
    { env, stdio: ["ignore", "inherit", "inherit"] });
    child.on("exit", (code) => { if (code) console.error(`${name} run exited ${code}`); done(); });
  })));
  // The exporter reads the build as an installed package, with typescript beside it.
  const modules = join(out, "metadata/node_modules");
  mkdirSync(modules, { recursive: true });
  for (const [link, target] of [["pymtheg", build], ["typescript", join(build, "node_modules/typescript")]])
    if (!existsSync(join(modules, link))) symlinkSync(target, join(modules, link));
  for (const { name } of runs)
    execFileSync(process.execPath, ["--max-old-space-size=16384", join(here, "coverage-export.mjs"),
      "--results", join(out, `${name}-run.json`), "--output", join(out, `${name}-export.json`),
      "--scratch", join(out, name), "--metadata-root", join(modules, "pymtheg")], { env, stdio: ["ignore", "ignore", "inherit"] });
}

const exported = Object.fromEntries(runs.map(({ name }) =>
  [name, new Map(JSON.parse(readFileSync(join(out, `${name}-export.json`), "utf8")).repos.map((repo) => [repo.id, repo]))]));
// The cold index of each attempt (the speed board): its wall time and peak memory.
const records = Object.fromEntries(runs.map(({ name }) =>
  [name, new Map(JSON.parse(readFileSync(join(out, `${name}-run.json`), "utf8")).repos.map((repo) => [repo.id, repo]))]));
const score = (name, id, module) => {
  const repo = exported[name].get(id);
  const cold = records[name].get(id)?.cold;
  const speed = { coldSeconds: cold?.wallSeconds ?? null, peakMiB: cold?.peakRssKiB ? Math.round(cold.peakRssKiB / 1024) : null };
  if (repo?.outcome !== "finished") return { outcome: repo?.outcome ?? "missing", links: 0, level2: 0, ...speed };
  const s = libraryScore(repo.breakdown ?? [], (language) => language === module);
  return { outcome: "finished", links: s.total, level2: s.resolved + s.symbol, ...speed };
};
const pins = JSON.parse(readFileSync(values.manifest, "utf8"));
const rows = [];
for (const pin of pins) {
  const source = (module) => score("source", pin.id, module);
  if (pin.language === "go") rows.push({ id: pin.id, language: "go", mode: "source", ...source("go") });
  if (pin.language === "typescript") {
    const installed = score("installed", pin.id, "typescript");
    rows.push({ id: pin.id, language: "typescript", ...(installed.outcome === "finished"
      ? { mode: "installed", ...installed } : { mode: "source", ...source("typescript") }) });
  }
  if (pin.language === "rust") {
    rows.push({ id: pin.id, language: "rust", mode: "source", ...source("rust") });
    // Like TypeScript: an unfinished toolchain run is scored from the source-only graph.
    const toolchain = score("rust-toolchain", pin.id, "rust");
    rows.push({ id: pin.id, language: "rust", ...(toolchain.outcome === "finished"
      ? { mode: "toolchain", ...toolchain } : { mode: "toolchain, else source", ...source("rust") }) });
  }
}
const percent = (level2, links) => (links ? `${(100 * level2 / links).toFixed(2)}%` : "–");
const minutes = (seconds) => (seconds == null ? "–" : `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`);
const mib = (value) => (value == null ? "–" : `${value.toLocaleString("en")} MiB`);
const slowest = (list) => ({ slowestColdSeconds: Math.max(0, ...list.map((row) => row.coldSeconds ?? 0)),
  largestPeakMiB: Math.max(0, ...list.map((row) => row.peakMiB ?? 0)) });
const total = (list) => list.reduce((sum, row) => ({ links: sum.links + row.links, level2: sum.level2 + row.level2 }), { links: 0, level2: 0 });
const groups = [["go", "source"], ["typescript", null], ["rust", "source"], ["rust", "toolchain"]];
const inMode = (row, mode) => !mode || row.mode.startsWith(mode);
const summary = groups.map(([language, mode]) => {
  const list = rows.filter((row) => row.language === language && inMode(row, mode));
  return { language, mode: language === "typescript" ? "installed, else source" : mode === "toolchain" ? "toolchain, else source" : mode, pins: list.length,
    finished: list.filter((row) => row.outcome === "finished").length, ...total(list), ...slowest(list) };
});
const overall = (rustMode) => total(rows.filter((row) => row.language !== "rust" || inMode(row, rustMode)));
const lines = ["| Language | Mode | Finished | Links | Level 2 | Slowest cold index | Largest peak |",
  "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
  ...summary.map((s) => `| ${s.language} | ${s.mode} | ${s.finished}/${s.pins} | ${s.links.toLocaleString("en")} | ${percent(s.level2, s.links)} | ${minutes(s.slowestColdSeconds)} | ${mib(s.largestPeakMiB)} |`),
  ...["source", "toolchain"].map((mode) => { const o = overall(mode); return `| **overall** | Rust ${mode} | | ${o.links.toLocaleString("en")} | **${percent(o.level2, o.links)}** | | |`; }),
  "", "| Repository | Language | Mode | Outcome | Links | Level 2 | Cold index | Peak memory |",
  "| --- | --- | --- | --- | ---: | ---: | ---: | ---: |",
  ...rows.map((r) => `| ${r.id} | ${r.language} | ${r.mode} | ${r.outcome} | ${r.links.toLocaleString("en")} | ${percent(r.level2, r.links)} | ${minutes(r.coldSeconds)} | ${mib(r.peakMiB)} |`)];
writeFileSync(join(out, "scoreboard.json"), `${JSON.stringify({ summary, rows }, null, 1)}\n`);
writeFileSync(join(out, "scoreboard.md"), `${lines.join("\n")}\n`);
console.log(lines.join("\n"));
