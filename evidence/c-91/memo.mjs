// SPDX-License-Identifier: MIT
// Change only memo retention in a scratch copy of the compiled Rust module.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const [file, mode] = process.argv.slice(2);
assert.ok(file.endsWith("/dist/graph/languages/rust/lookup-memo.js"));
assert.ok(["8", "16", "recent"].includes(mode));

const input = readFileSync(file, "utf8");
const capacity = "if (variants.length === 4)";
const lookup = `        return this.entries
            .get(key)
            ?.find((entry) => entry.trace.matches(seen, expansions));`;
const recent = `        const variants = this.entries.get(key);
        if (!variants) return undefined;
        const index = variants.findIndex((entry) => entry.trace.matches(seen, expansions));
        if (index < 0) return undefined;
        const hit = variants[index];
        if (index < variants.length - 1) {
            variants.splice(index, 1);
            variants.push(hit);
        }
        return hit;`;
const [anchor, replacement] = mode === "recent"
  ? [lookup, recent]
  : [capacity, `if (variants.length === ${mode})`];
assert.equal(input.split(anchor).length, 2);
writeFileSync(file, input.replace(anchor, replacement));
