// SPDX-License-Identifier: MIT
// Loaded before every test file (npm test: node --import): the user's
// Pymtheg configuration, where trust answers live (D22, C-44), goes to a
// fresh temporary folder, so no test reads or writes the real one. Child
// processes inherit it, MCP test servers included.
import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { DEFAULT_INHERITED_ENV_VARS } from "@modelcontextprotocol/client/stdio";

process.env.PYMTHEG_TEST = "1";
// A run of rust-analyzer must not end for what else the machine holds.
process.env.PYMTHEG_TEST_LEAST_FREE = "0";
if (!process.env.PYMTHEG_CACHE_HOME) {
  process.env.PYMTHEG_CACHE_HOME = mkdtempSync(join(tmpdir(), "pym-cache-"));
  // The toolchain's standard macro facts are the same for every test file:
  // one shared folder, so rustc is asked once per test run, not per file.
  const shared = join(tmpdir(), "pym-test-rust-std-macros");
  mkdirSync(shared, { recursive: true });
  symlinkSync(
    shared,
    join(process.env.PYMTHEG_CACHE_HOME, "rust-std-macros"),
    "dir",
  );
  // So are the toolchain helpers built for an installation (the Go helper,
  // keyed by its source and the Go install): built once per test run.
  const tools = join(tmpdir(), "pym-test-toolchain-tools");
  mkdirSync(tools, { recursive: true, mode: 0o700 });
  mkdirSync(join(process.env.PYMTHEG_CACHE_HOME, "toolchain"));
  symlinkSync(
    tools,
    join(process.env.PYMTHEG_CACHE_HOME, "toolchain", "tools"),
    "dir",
  );
}
// A Cargo cache of the test's own: a project without Cargo.lock derives its
// dependency versions from it, which must not depend on the machine.
if (!process.env.PYM_CARGO_HOME)
  process.env.CARGO_HOME = mkdtempSync(join(tmpdir(), "pym-cargo-home-"));
// Cargo's own offline setting: a missing package is never downloaded by a test.
process.env.CARGO_NET_OFFLINE = "true";
if (!process.env.PYMTHEG_CONFIG_HOME)
  process.env.PYMTHEG_CONFIG_HOME = mkdtempSync(join(tmpdir(), "pym-config-"));
// No test server watches its project or starts a graph daemon unless the
// test asks for auto-sync: a daemon outlives the test that started it.
process.env.PYMTHEG_AUTO_SYNC ??= "0";

// MCP test servers start with the SDK's default environment, which lists
// the variables a child inherits; the isolated folder must be one of them.
// PYMTHEG_TEST goes with it, so a child that loses only the folder refuses to
// write (local-trust.ts) rather than touching the real file.
for (const name of [
  "PYMTHEG_CONFIG_HOME",
  "PYMTHEG_CACHE_HOME",
  "PYMTHEG_TEST",
  "PYMTHEG_TEST_LEAST_FREE",
  "PYMTHEG_AUTO_SYNC",
])
  if (!DEFAULT_INHERITED_ENV_VARS.includes(name))
    DEFAULT_INHERITED_ENV_VARS.push(name);

// No MCP request in a test has a deadline. The SDK fails a request after
// 60 s by default, so a correct answer on a slow or loaded machine would
// fail the test; a request that never answers is a hang, for the runner to
// report. Every request goes through this method (SDK 2.4); if it is
// renamed, this fails loudly rather than quietly keeping the deadline.
const NO_DEADLINE_MS = 2 ** 31 - 1; // the longest timer Node accepts
// The method is private to the SDK's types, so it is reached untyped.
const prototype = Client.prototype as unknown as {
  _requestWithSchemaViaCodec: (
    codec: unknown,
    request: unknown,
    schema: unknown,
    options?: object,
  ) => unknown;
};
const send = prototype._requestWithSchemaViaCodec;
if (typeof send !== "function")
  throw Error("the MCP client's request method moved: update isolated-config");
prototype._requestWithSchemaViaCodec = function (
  codec: unknown,
  request: unknown,
  schema: unknown,
  options?: object,
) {
  return send.call(this, codec, request, schema, {
    ...options,
    timeout: NO_DEADLINE_MS,
  });
};
