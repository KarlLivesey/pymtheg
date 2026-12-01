// SPDX-License-Identifier: MIT
// Definition facts recorded by the driver in each defining crate's own
// library compilation (`<crate>.definitions.json`).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

export function loadDefinitions(dir, checkout) {
  const crates = new Map();
  const digests = new Map();
  const md5 = (file) => {
    if (!digests.has(file))
      digests.set(
        file,
        createHash("md5")
          .update(readFileSync(join(checkout, file)))
          .digest("hex"),
      );
    return digests.get(file);
  };
  return function proven(target, kind = "Fn") {
    const crate = target.def?.crate;
    if (!crate) return false;
    if (!crates.has(crate)) {
      const path = join(dir, `${crate}.definitions.json`);
      if (!existsSync(path)) crates.set(crate, null);
      else {
        const facts = JSON.parse(readFileSync(path, "utf8"));
        const files = new Map();
        for (const { file, hash } of facts.files) {
          const bytes = /value: \[([0-9, ]+)\]/
            .exec(hash)[1]
            .split(", ")
            .map(Number);
          files.set(
            posix.normalize(file),
            Buffer.from(bytes.slice(0, 16)).toString("hex"),
          );
        }
        const owners = new Map(facts.owners.map((o) => [o.owner, o]));
        crates.set(crate, { files, owners, test: facts.test });
      }
    }
    const facts = crates.get(crate);
    const owner = facts?.owners.get(target.def.path);
    const ident = owner?.ident;
    return Boolean(
      facts &&
        !facts.test &&
        owner?.kind === kind &&
        owner.definitionChain.length === 0 &&
        ident?.root &&
        posix.normalize(ident.file) === target.ident.file &&
        ident.lo === target.ident.lo &&
        ident.hi === target.ident.hi &&
        facts.files.get(target.ident.file) === md5(target.ident.file),
    );
  };
}
