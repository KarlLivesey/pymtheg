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

// Third Sol review: a command that writes only to stdout is not failed by a
// full stderr. The drain writes nothing to a stream with nothing buffered:
// `--help 2>/dev/full` exits 0 with the whole help.
test(
  "--help with stderr on a full device exits 0 with the whole help",
  { skip },
  () => {
    const full = openSync("/dev/full", "w");
    try {
      const result = spawnSync(process.execPath, [cli, "--help"], {
        stdio: ["ignore", "pipe", full],
        encoding: "utf8",
        env: process.env,
        timeout: 180_000,
        killSignal: "SIGKILL",
      });
      assert.equal(result.signal, null);
      assert.equal(result.status, 0);
      const whole = spawnSync(process.execPath, [cli, "--help"], {
        encoding: "utf8",
        env: process.env,
        timeout: 180_000,
        killSignal: "SIGKILL",
      });
      assert.equal(whole.status, 0);
      assert.equal(result.stdout, whole.stdout);
    } finally {
      closeSync(full);
    }
  },
);
