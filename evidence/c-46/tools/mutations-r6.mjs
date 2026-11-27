// SPDX-License-Identifier: MIT
// C-46 review 6: each fix undone, the build-output test it belongs to must
// fail. Undoes one fix, builds, runs the named test, prints its outcome,
// then restores the sources. Run from the repository root on a scratch
// copy: `node evidence/c-46/tools/mutations-r6.mjs`.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const TEST = "test/graph-typescript-build-output.test.mjs";
const MUTATIONS = [
  {
    name: "a routed-only file that declares beyond itself does not send every file through (review 6)",
    file: "src/graph/languages/typescript/index.ts",
    edits: [["              (file) => !withoutWorkspace.files.has(file),", "              (file) => false && !withoutWorkspace.files.has(file),"]],
    pattern: "by /// <reference>",
  },
  {
    name: "a /// <reference path> is not an importer edge",
    file: "src/graph/languages/typescript/index.ts",
    edits: [["    for (const reference of file.referencedFiles)\n      edge(", "    for (const reference of [] as ts.FileReference[])\n      edge("]],
    pattern: "by /// <reference>",
  },
  {
    name: "a failed package config is not counted unread",
    file: "src/graph/languages/typescript/project.ts",
    edits: [["    if (group.failure) incompleteConfigs.add(toVirtual(config.path));", ""]],
    pattern: "missing base or a syntax error|a syntax error beside a readable one",
  },
  {
    name: "no rule for a package under an unread root config",
    file: "src/graph/languages/typescript/workspace-entries.ts",
    edits: [
      ["    if (\n      ![...allConfigs.keys()].some((path) => packageOf(path) === root) &&", "    if (\n      false &&\n      ![...allConfigs.keys()].some((path) => packageOf(path) === root) &&"],
    ],
    pattern: "no config of its own under a root config|a package with none under a root config",
  },
  {
    name: "a config taking its entry from a shared config is read as data",
    file: "src/graph/languages/typescript/entry-convention.ts",
    edits: [
      ["      )\n        opaque = true;\n    }\n    if (ts.isObjectLiteralExpression(node)) {", "      )\n        opaque = opaque;\n    }\n    if (ts.isObjectLiteralExpression(node)) {"],
      ["      if (exported && !literal(exported)) opaque = true;", ""],
    ],
    pattern: "takes its entry from a shared config",
  },
  {
    name: "an entry source declaring globals itself is not checked",
    file: "src/graph/languages/typescript/index.ts",
    edits: [["    if (declaresBeyondItself(file)) return undefined;", ""]],
    pattern: "itself declares globals or augments a module",
  },
  {
    name: "an unreadable roll-up config does not block the twin",
    file: "src/graph/languages/typescript/entry-convention.ts",
    edits: [["    if (unreadableRollup.has(root)) return \"conflicting\";", ""]],
    pattern: "extends a rig package blocks the twin",
  },
];
const build = () => spawnSync("npx", ["tsc", "-p", "."], { stdio: "ignore" });
for (const { name, file, edits, pattern } of MUTATIONS) {
  const original = readFileSync(file, "utf8");
  try {
    let text = original;
    for (const [from, to] of edits) {
      if (text.split(from).length !== 2) throw Error(`${name}: anchor`);
      text = text.replace(from, to);
    }
    writeFileSync(file, text);
    build();
    const result = spawnSync("node", ["--test", `--test-name-pattern=${pattern}`, TEST], { encoding: "utf8" });
    const assertion = result.stdout.split("\n").find((line) => /AssertionError|expected|!==/.test(line));
    console.log(`## ${name}: ${result.status === 0 ? "PASSES" : "FAILS"}${assertion ? `\n  ${assertion.trim()}` : ""}`);
  } finally {
    writeFileSync(file, original);
  }
}
build();
