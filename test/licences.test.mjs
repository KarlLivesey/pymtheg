// SPDX-License-Identifier: MIT
// R1-H: the checked-in licence inventory and notices match what the package
// ships, nothing shipped carries a licence outside the allow-list or lacks its
// licence text, and Pymtheg's own MIT licence is declared and stated.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  generate,
  satisfiable,
  allowed,
  root,
  assess,
  blocking,
  uncoveredNotices,
  reviewEmbedded,
} from "../scripts/licences/inventory.ts";
import {
  bundleOrigins,
  explainUnmapped,
} from "../scripts/licences/bundle-origins.ts";

const generated = generate();

test("docs/licences.md and THIRD-PARTY-NOTICES are up to date with the lockfile and bundle", async () => {
  const { markdown, notices } = await generated;
  for (const text of [markdown, notices])
    assert.ok(
      !text.includes(root),
      "generated text must not contain local paths",
    );
  assert.equal(
    readFileSync("docs/licences.md", "utf8"),
    markdown,
    "docs/licences.md is stale: run node scripts/licences/inventory.ts --write",
  );
  assert.equal(
    readFileSync("THIRD-PARTY-NOTICES", "utf8"),
    notices,
    "THIRD-PARTY-NOTICES is stale: run node scripts/licences/inventory.ts --write",
  );
});
test("every shipped component has an allowed licence and its licence text", async () => {
  const { data } = await generated;
  assert.ok(data.components.length > 0);
  const kinds = new Set(data.components.map((c) => c.shipped.split(" (")[0]));
  for (const kind of ["dependency", "bundled in dist-web", "vendored"])
    assert.ok(
      [...kinds].some((k) => k.startsWith(kind)),
      kind,
    );
  for (const c of data.components) {
    assert.deepEqual(blocking(c), [], `${c.name}@${c.version}`);
    assert.ok(
      c.declared && satisfiable(c.declared),
      `${c.name}@${c.version}: licence ${c.declared ?? "not declared"} is outside the allow-list ${[...allowed].join(", ")}`,
    );
    assert.ok(
      !c.problems.includes("no licence text in the package"),
      `${c.name}@${c.version} ships no licence text`,
    );
  }
  assert.deepEqual(
    data.go.external,
    [],
    "golinks.go must use the Go standard library only",
  );
});
test("the tarball carries the notices and the inventory states Pymtheg's own licence", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.ok(pkg.files.includes("THIRD-PARTY-NOTICES"));
  assert.equal(pkg.license, "MIT");
  assert.match(readFileSync("LICENSE", "utf8"), /^MIT License/);
  const doc = readFileSync("docs/licences.md", "utf8");
  assert.match(doc, /\*\*Pymtheg is MIT licensed;\*\* see `LICENSE`\./);
  assert.match(
    doc,
    /All shipped third-party components are declared under MIT, Apache-2\.0, OFL-1\.1, (BSD-3-Clause, ISC|ISC, BSD-3-Clause) or Unicode-3\.0\./,
  );
});

test("every origin of code in the built bundle is in the inventory, judged from source maps", async () => {
  const { data } = await generated;
  const { origins, unmapped } = await bundleOrigins();
  const listed = new Set(
    data.components
      .filter((c) => /^(bundled|build-tool)/.test(c.shipped))
      .map((c) => c.name),
  );
  assert.deepEqual(
    data.components.filter((c) => c.unattributed).map((c) => c.name),
    [],
    "build-tool code with no known origin",
  );
  assert.deepEqual(
    [...origins.keys()].filter((o) => o.startsWith("other:")),
    [],
    "mapped code from a source that is neither ours nor an npm package",
  );
  const mappedPackages = [...origins.keys()]
    .filter((o) => o.startsWith("package:"))
    .map((o) => o.slice("package:".length));
  for (const name of mappedPackages)
    assert.ok(
      listed.has(name),
      `bundled code from ${name} is not in the inventory`,
    );
  for (const c of data.components.filter(
    (c) => c.shipped === "bundled in dist-web",
  ))
    assert.ok(
      mappedPackages.includes(c.name),
      `${c.name} is listed as bundled but no emitted code maps to it`,
    );
  assert.ok(
    unmapped.length > 0,
    "the build is expected to write some code of its own",
  );
  for (const piece of unmapped) {
    const { origins: found, unexplained } = explainUnmapped(piece.text);
    assert.equal(
      unexplained,
      null,
      `${piece.file}:${piece.line}:${piece.column}: emitted code with no source and no known origin`,
    );
    for (const origin of found)
      assert.ok(
        listed.has(origin),
        `${origin} writes code into the bundle but is not in the inventory`,
      );
  }
});

test("notices inside bundled source files must be covered by the package licence or reviewed", () => {
  const licence = [
    "MIT License\n\nCopyright (c) Meta Platforms, Inc. and affiliates.\n\nPermission is hereby granted, free of charge, to any person obtaining a copy",
  ];
  // React's @license headers name the holder in React's own LICENSE: covered.
  const react =
    "/**\n * @license React\n * react.production.js\n *\n * Copyright (c) Meta Platforms, Inc. and affiliates.\n *\n * This source code is licensed under the MIT license found in the\n * LICENSE file in the root directory of this source tree.\n */\nexport {};";
  assert.deepEqual(uncoveredNotices(react, licence), []);
  // "(c)" in an example is not a copyright line.
  assert.deepEqual(
    uncoveredNotices("/**\n * Examples\n * (c)\n * 'a'\n */", licence),
    [],
  );
  // Sabotage: a bundled module carrying someone else's notice fails.
  const foreign =
    "// Copyright (c) 2019 Someone Else\n// Permission is hereby granted, free of charge, to any person obtaining a copy\nexport const x = 1;";
  const [notice] = uncoveredNotices(foreign, licence);
  assert.ok(notice);
  const host = {
    name: "react",
    version: "19.2.0",
    location: "node_modules/react",
  };
  const { problem } = reviewEmbedded("react/cjs/extra.js", notice, host);
  assert.match(problem, /not covered by its licence file/);
  const sabotaged = assess({
    name: "react",
    version: "19.2.0",
    declared: "MIT",
    files: ["LICENSE"],
    texts: licence,
    preProblems: [problem],
  });
  assert.deepEqual(blocking(sabotaged), [problem]);
  // Documentation prose about deriving state is not a notice.
  assert.deepEqual(
    uncoveredNotices(
      "/** Use it when the new state isn't\n * derived from the old state. */",
      licence,
    ),
    [],
  );
  // A derivative-work notice is never covered by the host's licence alone.
  assert.equal(
    uncoveredNotices("// A derivative work based on: x.\nexport {};", licence)
      .length,
    1,
  );
});
