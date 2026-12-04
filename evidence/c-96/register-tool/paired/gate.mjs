// SPDX-License-Identifier: MIT
// Prepare a copied exact-pin build. Never use this probe for ordinary indexing.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [build, checkout, list] = process.argv.slice(2);
const packageManager = "pnpm/crates/package-manager/src/lib.rs";
const files = list
  ? readFileSync(list, "utf8").trim().split("\n")
  : [packageManager];
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const guard = 'dylint_lib = "perfectionist"';
const pair = `#![cfg_attr(${guard}, feature(register_tool))]
#![cfg_attr(${guard}, register_tool(perfectionist))]`;
const rust = resolve(build, "dist/graph/languages/rust");
const { parseRust } = await import(pathToFileURL(join(rust, "parse.js")));
const proofs = [];
const withheld = [];
assert.equal(files.length, new Set(files).size);
for (const file of files) {
  const match =
    /^(pnpm\/(?:crates|tasks)\/[a-z0-9_-]+)\/src\/(lib|main)\.rs$/.exec(file);
  assert.ok(match, "Use a confined captured library or binary root");
  const source = readFileSync(join(checkout, file), "utf8");
  const sha256 = digest(source);
  if (file === packageManager)
    assert.equal(
      sha256,
      "c825926794239bf33e6beefec645738806a548b3d51a8011e5bf7f95fe0d35ca",
    );
  if (
    source.split(pair).length !== 2 ||
    source.match(/\bregister_tool\b/g)?.length !== 2
  ) {
    withheld.push({ file, reason: "written-form" });
    continue;
  }
  const result = await parseRust({ path: file, text: source });
  if (result.status !== "clean") {
    withheld.push({ file, reason: "parse-status" });
    continue;
  }
  const registrations = result.data.opaqueAttributes.filter(
    (a) => a.name === "register_tool",
  );
  assert.equal(registrations.length, 1);
  const [attribute] = registrations;
  assert.equal(attribute.raw, "#[register_tool(perfectionist)]");
  assert.equal(attribute.scope, "");
  assert.equal(attribute.module, "");
  assert.deepEqual(attribute.conditions, ['dylint_lib="perfectionist"']);
  assert.equal(attribute.start, source.indexOf("register_tool(perfectionist)"));
  assert.equal(
    result.data.opaqueAttributes.filter((a) => a.start === attribute.start)
      .length,
    1,
  );
  assert.ok(
    result.symbols
      .find((s) => s.key === "file")
      ?.data.opaqueItemAttributes.includes("register_tool"),
  );
  proofs.push({
    file,
    sha256,
    manifest: match[1] + "/Cargo.toml",
    kind: match[2] === "lib" ? "lib" : "bin",
    registration: attribute.raw,
    conditions: attribute.conditions,
    offset: attribute.start,
    resultDigest: digest(JSON.stringify(result)),
  });
}
assert.ok(proofs.some((proof) => proof.file === packageManager));

const index = join(rust, "index.js");
const code = readFileSync(index, "utf8");
const anchor = "        const roots = crateRoots(contextFiles, files);";
assert.equal(code.split(anchor).length, 2);
writeFileSync(
  index,
  'import { createHash as c96PairHash } from "node:crypto";\n' +
    code
      .replace(
        anchor,
        `${anchor}
        if (toolchain || scope) throw Error("C-96 requires a full source-only request");
        const c96PairAdmitted = [];
        const c96PairWithheld = ${JSON.stringify(withheld)};
        for (const { kind, resultDigest, ...proof } of ${JSON.stringify(proofs)}) {
            const crate = roots.get(proof.file);
            const result = files.find(f => f.path === proof.file)?.result;
            if (crate?.manifest !== proof.manifest || crate.kind !== kind || crate.edition !== "2024" ||
                !result || c96PairHash("sha256").update(JSON.stringify(result)).digest("hex") !== resultDigest) {
                c96PairWithheld.push({ file: proof.file, reason: "captured-facts" });
                continue;
            }
            result.data.opaqueAttributes = result.data.opaqueAttributes.filter(a => a.start !== proof.offset);
            let symbolPresenceRecords = 0;
            for (const symbol of result.symbols) {
                const attributes = symbol.data?.opaqueItemAttributes;
                if (attributes?.includes("register_tool")) {
                    symbol.data.opaqueItemAttributes = attributes.filter(a => a !== "register_tool");
                    symbolPresenceRecords++;
                }
            }
            c96PairAdmitted.push({ ...proof, originsSuppressed: 1, symbolPresenceRecords });
        }
        if (!c96PairAdmitted.some(proof => proof.file === ${JSON.stringify(packageManager)}))
            throw Error("C-96 requires the captured package-manager crate root");
        c96PairOwners(c96PairAdmitted.map(proof => proof.file));
        console.error(JSON.stringify({
            probe: "c96-paired-exemption", admitted: c96PairAdmitted, withheld: c96PairWithheld,
        }));
`,
      )
      .replace(
        'import { resolveRust } from "./resolve.js";',
        'import { resolveRust, c96PairOwners } from "./resolve.js";',
      ),
);
assert.ok(
  readFileSync(index, "utf8").includes("import { resolveRust, c96PairOwners }"),
);

const resolver = join(rust, "resolve.js");
const resolverCode = readFileSync(resolver, "utf8");
const ownersAnchor = "    const ownerCache = new Map();";
assert.equal(resolverCode.split(ownersAnchor).length, 2);
writeFileSync(
  resolver,
  `let c96PairAdmitted;
export function c96PairOwners(files) {
    c96PairAdmitted = files;
}
` +
    resolverCode.replace(
      ownersAnchor,
      `    for (const file of c96PairAdmitted) {
        const owners = placesByScope.get(file + "|") ?? [];
        if (owners.length !== 1 || owners[0].crate.root !== file || owners[0].scope !== "" ||
            owners[0].parent !== null || owners[0].uncertain)
            throw Error("C-96 paired registration has an unsupported owner: " + file);
    }
    console.error(JSON.stringify({ probe: "c96-paired-owner", owners: c96PairAdmitted.length }));
${ownersAnchor}`,
    ),
);
