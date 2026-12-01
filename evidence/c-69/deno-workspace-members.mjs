// SPDX-License-Identifier: MIT
// Run with Deno 2.9.8 on PATH. Fixtures contain no external imports.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "deno-workspace-discovery-"));
const cases = [
  ["absent", {}, 0, true],
  ["empty", { workspace: [] }, 0, true],
  ["other member", { workspace: ["./other"] }, 0, true],
  ["literal", { workspace: ["./packages/pkg"] }, 0, false],
  ["unprefixed", { workspace: ["packages/pkg"] }, 0, false],
  ["trailing slash", { workspace: ["./packages/pkg/"] }, 0, false],
  ["wildcard", { workspace: ["./packages/*"] }, 0, false],
  ["members object", { workspace: { members: ["./packages/pkg"] } }, 0, false],
  ["root exclusion", { exclude: ["packages/pkg/legacy"] }, 0, false],
  ["overlap", { workspace: ["./packages/pkg", "./packages/*"] }, 1, false],
  ["configless member", { workspace: ["./packages/pkg", "./empty"] }, 1, false],
  ["unmodelled workspace", { workspace: "packages/pkg" }, 1, false],
  ["named config only", { workspace: ["./packages/*"] }, 0, true, "named"],
  [
    "member manifest and named config",
    { workspace: ["./packages/*"] },
    0,
    true,
    "package",
  ],
  [
    "default and named configs",
    { workspace: ["./packages/*"] },
    0,
    false,
    "both",
  ],
  [
    "named config and direct exclusion",
    { workspace: ["./packages/*"], exclude: ["packages/pkg/legacy"] },
    0,
    false,
    "named",
  ],
];
try {
  for (const [
    index,
    [label, config, exit, discovered, member],
  ] of cases.entries()) {
    const root = join(scratch, String(index));
    for (const dir of ["packages/pkg/legacy", "other", "empty"])
      mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, "deno.json"), JSON.stringify(config));
    const exclusion = JSON.stringify({ exclude: ["legacy"] });
    if (!member || member === "both")
      writeFileSync(join(root, "packages/pkg/deno.json"), exclusion);
    if (member)
      writeFileSync(join(root, "packages/pkg/deno.browser.json"), exclusion);
    if (member === "package")
      writeFileSync(join(root, "packages/pkg/package.json"), '{"name":"pkg"}');
    writeFileSync(join(root, "other/deno.json"), "{}");
    for (const file of [
      "packages/pkg/legacy/main.ts",
      "packages/pkg/keep.ts",
      "other/keep.ts",
      "empty/keep.ts",
    ])
      writeFileSync(join(root, file), "export const value = 1;\n");
    const result = spawnSync("deno", ["check", "--no-lock"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, DENO_DIR: join(root, "cache"), NO_COLOR: "1" },
    });
    assert.ifError(result.error);
    const actual = {
      exit: result.status,
      discovered: /Check .*legacy\/main\.ts/.test(result.stderr),
    };
    assert.deepEqual(actual, { exit, discovered }, label);
    console.log(JSON.stringify({ label, ...actual }));
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
