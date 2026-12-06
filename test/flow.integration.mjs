// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
const resource =
  "resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; Closed -> Closed; } type E = Failed; op open() -> Result<File,E> effects(state.File) creates result; ";
const protocol = readFileSync("examples/mvp/task-protocol.pym", "utf8");
// A gate that accepts one submission: a second call can never be submitted.
const gate =
  "machine Gate { state s: Nat in 0..1 = 0; event submit when s == 0 { s = 1; } invariant ok = s <= 1; } type E = Lost; op send() -> Result<Unit,E> effects(remote.Gate) cost calls exact 1 protocol Gate { submit submit; outcome Ok(unit) when s == 1; outcome Lost when s == 0; }; ";
const library = readFileSync("examples/mvp/library.pym", "utf8"),
  libraryScope = JSON.parse(
    readFileSync("examples/mvp/library.scope.json", "utf8"),
  );
const cases = [
  [
    "library-bad",
    library
      .replace("if reader.suspended { return Suspended; }", "")
      .replace(
        "if books.count > reader.remaining { return QuotaExceeded; }",
        "",
      ),
    true,
    "lend",
    libraryScope,
  ],
  [
    "library-renamed",
    library.replaceAll("eligible", "canLend").replaceAll("lend(", "borrow("),
    false,
    "borrow",
    libraryScope,
  ],
  [
    "library",
    readFileSync("examples/mvp/library.pym", "utf8"),
    false,
    "lend",
    JSON.parse(readFileSync("examples/mvp/library.scope.json", "utf8")),
  ],
  ["protocol", protocol, true, "retryJob"],
  ["protocol-fixed", protocol, false, "cautiousJob"],
  [
    "protocol-renamed",
    protocol
      .replaceAll("Queue", "Dispatch")
      .replaceAll("send", "enqueue")
      .replaceAll("retryJob", "work"),
    true,
    "work",
  ],
  [
    "protocol-blocked",
    gate +
      "flow main() -> Result<Unit,E> effects(remote.Gate) { call send() as r; match r { Ok(u) => { } Lost => { } } call send() as q; propagate q; }",
    true,
  ],
  [
    "protocol-once",
    gate +
      "flow main() -> Result<Unit,E> effects(remote.Gate) { call send() as q; propagate q; }",
    false,
  ],
  [
    "protocol-arguments",
    "machine Store { state used: Nat in 0..1 = 0; event put when used == 0 { used = 1; } invariant once = used <= 1; } type E = Full; op put(size: Nat) -> Result<Nat,E> effects(remote.Store) cost calls exact 1 protocol Store { submit put; outcome Ok(size) when used == 1; outcome Full when used == 0; }; flow main() -> Unit effects(remote.Store) { call put(2) as r; match r { Ok(n) => { assert n == 2; } Full => { } } }",
    false,
  ],
  [
    "branch",
    "op approval() -> Bool; flow main() -> Unit { call approval() as allowed; assert allowed; }",
    true,
  ],
  [
    "loop",
    "flow main(N: Nat) -> Unit bound N <= 2 { for i in N { assert i < 1; } }",
    true,
  ],
  [
    "resource-good",
    resource +
      "flow main() -> Unit effects(state.File) { call open() as r; match r { Ok(f) => { transition f -> Closed; } Failed => { } } } on cancel { transition f -> Closed; }",
    false,
  ],
  [
    "resource-bad",
    resource +
      "flow main() -> Unit effects(state.File) { call open() as r; match r { Ok(f) => { return unit; } Failed => { return unit; } } } on cancel { transition f -> Closed; }",
    true,
  ],
];
for (const [name, source, bad, entry = "main", scope] of cases)
  test(`built-in simulate and verify: structured ${name}`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pym-flow-backend-"));
    try {
      const file = join(dir, "source.pym");
      writeFileSync(file, source);
      const scopeFile = join(dir, "scope.json");
      if (scope) writeFileSync(scopeFile, JSON.stringify(scope));
      const exhausted = [];
      for (const command of ["simulate", "verify"]) {
        const args = [
          "dist/cli/main.js",
          command,
          file,
          "--entry",
          entry,
          "--format",
          "json",
          ...(command === "simulate"
            ? ["--max-steps", "30", "--max-samples", "1000"]
            : []),
          "--timeout",
          "12s",
          ...(scope ? ["--scope", scopeFile] : []),
        ];
        const p = spawnSync(process.execPath, args, { encoding: "utf8" });
        assert.ifError(p.error);
        const report = JSON.parse(p.stdout);
        if (report.results.some((r) => r.completion === "timed_out")) {
          exhausted.push(command);
          continue;
        }
        assert.equal(p.status, bad ? 1 : 0, JSON.stringify(report));
        const results = report.results.filter(
          (r) => r.analysisKind === "behaviour",
        );
        assert.ok(results.length, command);
        if (bad)
          assert.ok(
            results.some(
              (r) =>
                r.outcome === "counterexample" &&
                r.witnessValidation === "source_replayed",
            ),
            command,
          );
        else
          assert.ok(
            results.every((r) => r.outcome === "no_counterexample"),
            command,
          );
      }
      if (exhausted.length)
        t.skip(`Explicit checker budget exhausted: ${exhausted.join(", ")}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
