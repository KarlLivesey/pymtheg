// SPDX-License-Identifier: MIT
// C-50 review (third Sol review): a write error other than a closed reader
// is a failure. With stdout on a full device, `--help` and `trust --list`
// exit nonzero and say why on stderr; before, every write error was
// swallowed and both exited 0. A closed reader stays quiet with the
// command's own code (test/graph-cli-stop.test.mjs).
import "./isolated-config.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli/main.js", import.meta.url));
const skip = !existsSync("/dev/full") && "needs /dev/full";

for (const args of [["--help"], ["trust", "--list", "--format", "json"]])
  test(
    `${args.join(" ")} with stdout on a full device exits nonzero and says why`,
    { skip },
    () => {
      const full = openSync("/dev/full", "w");
      try {
        const result = spawnSync(process.execPath, [cli, ...args], {
          stdio: ["ignore", full, "pipe"],
          encoding: "utf8",
          env: process.env,
          timeout: 180_000,
          killSignal: "SIGKILL",
        });
        assert.equal(result.signal, null);
        assert.notEqual(result.status, 0, result.stderr);
        assert.match(result.stderr, /ENOSPC|no space/i);
      } finally {
        closeSync(full);
      }
    },
  );
