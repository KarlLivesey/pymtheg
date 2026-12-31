// SPDX-License-Identifier: MIT
// `pymtheg fmt`: canonical output that keeps every token and comment, and
// located errors that leave a malformed file untouched.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatSource } from "../dist/language/format.js";
import { aboutDesign } from "../dist/language/about.js";
import { lex } from "../dist/language/lexer.js";

const tokens = (source) => lex("x.pym", source).tokens.map((t) => t.text);

test("shipped examples are formatter-canonical", () => {
  for (const file of readdirSync("examples/mvp").filter((f) =>
    f.endsWith(".pym"),
  )) {
    const source = readFileSync("examples/mvp/" + file, "utf8");
    assert.equal(formatSource(file, source), source, file);
  }
});

test("a design says what it is about in the comment it begins with", () => {
  for (const [source, about] of [
    [
      "// Paying by card. What\n// comes later is open.\nop a();",
      "Paying by card.",
    ],
    ["// It goes on\n// here, e.g. twice.\n", "It goes on here, e.g. twice."],
    [
      "// SPDX-License-Identifier: MIT\r\n//\r\n// ----\r\n// Prices.\r\n",
      "Prices.",
    ],
    ["\uFEFF\n/// A\n\n// Another\n", "A"],
    ["op a();\n// Of the next.\nop b();", undefined],
    ["// ---\nop a();", undefined],
    [
      "// Copyright 2026 Corner Shop\n// Licensed under MIT.\n\n// Prices.\n",
      "Prices.",
    ],
    ["// Licensed under MIT.\nop a();", undefined],
    ["// This file is licensed under MIT.\n\n// Prices.\n", "Prices."],
    [
      "// A picture licensed under a plan ends with it.\n",
      "A picture licensed under a plan ends with it.",
    ],
    [
      "// Copyright of a picture stays with whoever took it.\n",
      "Copyright of a picture stays with whoever took it.",
    ],
    ["", undefined],
  ])
    assert.equal(aboutDesign(source), about, JSON.stringify(source));
});

test("formatting indents, collapses blank runs and keeps every token and comment", () => {
  for (const [source, expected] of [
    [
      'flow main() -> String {\nreturn "} // example";\n}\n',
      'flow main() -> String {\n  return "} // example";\n}\n',
    ],
    [
      "type Failure =\n// provider outage\nUnavailable |\nDeclined(String);\n",
      "type Failure =\n  // provider outage\n  Unavailable |\n  Declined(String);\n",
    ],
    [
      "flow example() -> Unit {\r\n\r\n\r\n// Keep this note\r\n\r\n\r\nreturn unit;\r\n}\r\n",
      "flow example() -> Unit {\n\n  // Keep this note\n\n  return unit;\n}\n",
    ],
  ]) {
    assert.equal(formatSource("x.pym", source), expected);
    assert.equal(formatSource("x.pym", expected), expected);
    assert.deepEqual(tokens(source), tokens(expected));
  }
});

test("fmt reports the first syntax error by line and never writes a malformed file", () => {
  const root = mkdtempSync(join(tmpdir(), "pym-format-error-"));
  const fmt = (file, flag) =>
    spawnSync(process.execPath, ["dist/cli/main.js", "fmt", file, flag], {
      encoding: "utf8",
    });
  try {
    const file = join(root, "bad.pym");
    for (const newline of ["\n", "\r\n"]) {
      const source = ["// 🔎", "flow bad( {", "}"].join(newline);
      writeFileSync(file, source);
      for (const flag of ["--check", "--write"]) {
        const run = fmt(file, flag);
        assert.equal(run.status, 1, run.stderr);
        assert.equal(run.stdout, "");
        assert.match(run.stderr, /bad.pym:2:\d+ P002:/);
        assert.equal(readFileSync(file, "utf8"), source);
      }
    }
    const main = join(root, "main.pym");
    writeFileSync(main, "flow main() -> Unit { return unit; }");
    const run = fmt(main, "--check");
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stdout + run.stderr, /line 1;/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
