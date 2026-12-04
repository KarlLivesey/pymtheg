// SPDX-License-Identifier: MIT
// Compare the driver's builtin test registrations with the stable libtest
// listing of the same test binary (`<binary> --list --format terse`).
//
// node registrations.mjs <facts.json> <list.txt>
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const [factsPath, listPath] = process.argv.slice(2);
const facts = JSON.parse(readFileSync(factsPath, "utf8"));
const listed = readFileSync(listPath, "utf8")
  .split("\n")
  .filter((line) => line.endsWith(": test"))
  .map((line) => line.slice(0, -": test".length))
  .sort();
const owners = new Map(facts.owners.map((owner) => [owner.owner, owner]));
const registered = new Set();
for (const call of facts.calls) {
  if (!/::\{closure#\d+\}$/.test(call.owner) || !call.target.def) continue;
  const descriptor = owners.get(call.owner.replace(/::\{closure#\d+\}$/, ""));
  const fn = owners.get(call.target.def.path);
  // The descriptor const and its fn come from one builtin test expansion.
  if (
    descriptor?.kind.startsWith("Const") &&
    fn?.kind === "Fn" &&
    descriptor.definitionChain[0]?.id === fn.definitionChain[0]?.id &&
    fn.definitionChain[0]?.macro?.path === "::macros::builtin::test"
  )
    registered.add(
      call.target.def.path.replace(/^::/, "").replace(/#\d+$/, ""),
    );
}
const compiler = [...registered].sort();
const missing = listed.filter((name) => !registered.has(name));
const extra = compiler.filter((name) => !listed.includes(name));
console.log(
  JSON.stringify(
    {
      listedTests: listed.length,
      compilerRegistrations: compiler.length,
      listedNotRegistered: missing.length,
      registeredNotListed: extra.length,
    },
    null,
    2,
  ),
);
assert.equal(missing.length, 0);
assert.equal(extra.length, 0);
