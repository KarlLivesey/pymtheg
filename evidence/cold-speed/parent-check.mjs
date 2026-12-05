// SPDX-License-Identifier: MIT
// node parent-check.mjs <tree dir> <dir>... : for every .rs file, every
// node's parent from a children walk equals web-tree-sitter's node.parent.
import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [tree, ...dirs] = process.argv.slice(2);
const require = createRequire(join(tree, "package.json"));
const { Parser, Language } = await import(require.resolve("web-tree-sitter"));
await Parser.init({ locateFile: () => require.resolve("web-tree-sitter/web-tree-sitter.wasm") });
const parser = new Parser();
parser.setLanguage(await Language.load(join(tree, "grammars/rust/tree-sitter-rust.wasm")));
const files = [];
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.name === ".git" || e.name === "node_modules") continue;
    const p = join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.isFile() && p.endsWith(".rs")) files.push(p);
  }
};
for (const d of dirs) walk(d);
let nodes = 0, mismatches = 0;
for (const file of files) {
  const t = parser.parse(readFileSync(file, "utf8"));
  const stack = [[t.rootNode, null]];
  while (stack.length) {
    const [n, parent] = stack.pop();
    nodes++;
    const native = n.parent;
    if ((native?.id ?? null) !== (parent?.id ?? null)) {
      mismatches++;
      if (mismatches < 5) console.log("mismatch", file, n.type, n.startIndex, native?.type, parent?.type);
    }
    for (const c of n.children) stack.push([c, n]);
  }
  t.delete();
}
console.log(JSON.stringify({ files: files.length, nodes, mismatches }));
