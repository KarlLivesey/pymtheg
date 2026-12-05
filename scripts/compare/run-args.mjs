// SPDX-License-Identifier: MIT
// Command-line options and the repository list of a comparison run.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as pymtheg from "./adapters/pymtheg.mjs";
import * as codegraph from "./adapters/codegraph.mjs";
import * as graphify from "./adapters/graphify.mjs";
import { REPO_ID, repoDir } from "./lib/common.mjs";

export const ADAPTERS = { pymtheg, codegraph, graphify };

export function parseArgs(argv) {
  const o = {
    tools: "pymtheg,codegraph,graphify",
    jobs: 4,
    timeout: 1800,
    seed: 1,
    sample: 25,
    isolate: true,
    bins: {},
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => {
      if (i + 1 >= argv.length) throw usage(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--repos") o.repos = v();
    else if (a === "--out") o.out = v();
    else if (a === "--work") o.work = v();
    else if (a === "--tools") o.tools = v();
    else if (a === "--tools-dir") o.toolsDir = v();
    else if (a === "--only") o.only = v().split(",").filter(Boolean);
    else if (a === "--jobs")
      o.jobs = Math.max(1, Math.min(12, Number(v()) || 1));
    else if (a === "--timeout") o.timeout = Number(v());
    else if (a === "--seed") o.seed = Number(v());
    else if (a === "--sample") o.sample = Number(v());
    else if (a === "--force") o.force = true;
    else if (a === "--keep") o.keep = true;
    else if (a === "--renormalise") o.renormalise = true;
    else if (a === "--node-heap") o.nodeHeap = Number(v());
    else if (a === "--no-isolate") o.isolate = false;
    else if (a.startsWith("--bin-")) o.bins[a.slice(6)] = v();
    else if (a === "--help" || a === "-h") {
      process.stdout.write(
        readFileSync(fileURLToPath(import.meta.url), "utf8")
          .split("\n")
          .filter((l) => l.startsWith("//"))
          .join("\n") + "\n",
      );
      process.exit(0);
    } else throw usage(`unknown option ${a}`);
  }
  o.repos ??= "sweep/repos.json";
  o.out = resolve(
    o.out ??
      (process.env.PYM_SCRATCH
        ? join(process.env.PYM_SCRATCH, "compare")
        : "compare-out"),
  );
  o.work = resolve(o.work ?? join(o.out, "work"));
  o.tools = o.tools.split(",").filter(Boolean);
  for (const t of o.tools) if (!ADAPTERS[t]) throw usage(`unknown tool ${t}`);
  return o;
}

function usage(msg) {
  const e = new Error(msg);
  e.usage = true;
  return e;
}

/** Validate the `sweep/repos.json` format. Bad entries are reported, not fatal. */
export function loadRepos(text) {
  const list = JSON.parse(text);
  const items = Array.isArray(list)
    ? list
    : Array.isArray(list.repos)
      ? list.repos
      : null;
  if (!items)
    throw usage("repository list must be an array (or { repos: [...] })");
  const ok = [];
  const bad = [];
  const seen = new Set();
  const dirs = new Map();
  for (const r of items) {
    const problems = [];
    if (
      !r ||
      typeof r.id !== "string" ||
      !REPO_ID.test(r.id) ||
      r.id.includes("__")
    )
      problems.push("id");
    if (!["typescript", "go", "rust"].includes(r?.language))
      problems.push("language");
    if (typeof r?.url !== "string" || !/^https:\/\/[^\s]+$/.test(r.url))
      problems.push("url");
    if (typeof r?.commit !== "string" || !/^[0-9a-f]{40}$/.test(r.commit))
      problems.push("commit (full SHA)");
    if (r && seen.has(r.id)) problems.push("duplicate id");
    else if (typeof r?.id === "string" && dirs.has(repoDir(r.id)))
      problems.push(
        `folder name ${repoDir(r.id)} clashes with ${dirs.get(repoDir(r.id))}`,
      );
    if (
      r?.exclude != null &&
      (!Array.isArray(r.exclude) ||
        r.exclude.some(
          (p) =>
            typeof p !== "string" ||
            !p ||
            p.startsWith("/") ||
            p.split("/").includes("..") ||
            p.split("/").includes(".git"),
        ))
    )
      problems.push("exclude (relative paths inside the checkout)");
    if (problems.length)
      bad.push({ entry: r?.id ?? JSON.stringify(r).slice(0, 80), problems });
    else {
      seen.add(r.id);
      dirs.set(repoDir(r.id), r.id);
      ok.push(r);
    }
  }
  return { ok, bad };
}
