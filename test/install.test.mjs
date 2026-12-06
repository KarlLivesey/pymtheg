// SPDX-License-Identifier: MIT
// `pymtheg install` / `uninstall` on a scratch HOME: entries are added next to
// other servers without changing them, a second run changes nothing,
// --refresh touches only configured agents, uninstall removes only Pymtheg's
// entries, and a server registered without a directory serves the project
// the agent is opened in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve, join } from "node:path";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const cli = resolve("dist/cli/main.js");

test("install adds, keeps, refreshes and removes only Pymtheg's entries", () => {
  const home = mkdtempSync(join(tmpdir(), "pym-install-"));
  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    PATH: "",
  };
  let cwd = home;
  const run = (...args) => {
    const r = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return r.stdout;
  };
  const read = (path) => readFileSync(join(home, path), "utf8");
  try {
    // Existing configuration with another server, in each agent's own style.
    const claude =
      '{\n    "mcpServers": {\n        "other": { "command": "x" }\n    },\n    "theme": "dark"\n}\n';
    const codex = '# mine\nmodel = "m"\n\n[mcp_servers.other]\ncommand = "x"\n';
    writeFileSync(join(home, ".claude.json"), claude);
    mkdirSync(join(home, ".codex"));
    writeFileSync(join(home, ".codex/config.toml"), codex);
    mkdirSync(join(home, ".gemini"));

    // -y: every detected agent, globally; the rest are named as skipped.
    const first = run("install", "-y");
    assert.match(first, /✓ Claude Code: added to ~\/\.claude\.json/);
    assert.match(first, /✓ Codex CLI: added to ~\/\.codex\/config\.toml/);
    assert.match(first, /✓ Gemini CLI: added to ~\/\.gemini\/settings\.json/);
    assert.match(first, /- Cursor: not detected, skipped/);
    assert.match(first, /Next: cd your-project && pymtheg init/);
    const added = JSON.parse(read(".claude.json"));
    assert.deepEqual(added.mcpServers.other, { command: "x" });
    assert.equal(added.theme, "dark");
    assert.equal(added.mcpServers.pymtheg.args.at(-1), "mcp");
    assert.match(read(".claude.json"), /^ {4}"mcpServers"/m);
    assert.ok(read(".codex/config.toml").startsWith(codex));
    assert.match(read(".codex/config.toml"), /\[mcp_servers\.pymtheg\]/);
    assert.deepEqual(
      JSON.parse(read(".claude/settings.json")).permissions.allow,
      ["mcp__pymtheg__*"],
    );
    assert.equal(read(".claude.json.pymtheg-backup"), claude);

    // Twice: nothing changes.
    const again = run("install", "-y");
    assert.doesNotMatch(again, /✓/);
    assert.match(again, /= Claude Code: already present/);

    // --refresh: only agents already configured, never new ones.
    mkdirSync(join(home, ".cursor"));
    const refreshed = run("install", "--refresh", "-l", "global");
    assert.match(refreshed, /= Codex CLI: already present/);
    assert.doesNotMatch(refreshed, /Cursor/);

    // --print-config writes nothing.
    assert.match(
      run("install", "--print-config", "codex"),
      /# Add to .*config\.toml\n\n\[mcp_servers\.pymtheg\]\ncommand = /,
    );

    // uninstall asks first; with no terminal and no --yes nothing goes.
    const unasked = spawnSync(process.execPath, [cli, "uninstall"], {
      cwd: home,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.notEqual(unasked.status, 0);
    assert.match(unasked.stderr, /pass --yes/);
    assert.match(read(".codex/config.toml"), /mcp_servers\.pymtheg/);
    // uninstall --yes: only Pymtheg's entries go; project data stays.
    const removed = run("uninstall", "--yes");
    assert.match(removed, /✓ Codex CLI: removed from/);
    assert.match(removed, /- Cursor: not configured/);
    assert.match(removed, /\.pymtheg\/ folders\) is never touched/);
    assert.equal(read(".codex/config.toml"), codex);
    const after = JSON.parse(read(".claude.json"));
    assert.deepEqual(Object.keys(after.mcpServers), ["other"]);
    assert.deepEqual(
      JSON.parse(read(".claude/settings.json")).permissions.allow,
      [],
    );

    // A project's own file reached through a link out of the project.
    cwd = join(home, "project");
    mkdirSync(cwd);
    symlinkSync(join(home, ".cursor"), join(cwd, ".cursor"));
    const local = spawnSync(
      process.execPath,
      [cli, "install", "-t", "cursor", "-l", "local"],
      { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    assert.equal(local.status, 3, local.stdout + local.stderr);
    assert.match(local.stdout, /✗ Cursor: .*symbolic link/);
    assert.deepEqual(readdirSync(join(home, ".cursor")), []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("pymtheg mcp without a directory serves the client's root, else its working folder", async () => {
  const project = realpathSync(mkdtempSync(join(tmpdir(), "pym-roots-")));
  const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "pym-cwd-")));
  writeFileSync(join(project, "main.pym"), "type Id = Nat;\n");
  const serve = async (cwd, roots) => {
    const client = new Client(
      { name: "roots", version: "1" },
      roots ? { capabilities: { roots: {} } } : {},
    );
    if (roots)
      client.setRequestHandler("roots/list", async () => ({
        roots: [{ uri: pathToFileURL(project).href, name: "project" }],
      }));
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [cli, "mcp"],
        cwd,
        stderr: "pipe",
      }),
    );
    try {
      const r = await client.callTool({ name: "project_info", arguments: {} });
      return r.structuredContent ?? JSON.parse(r.content[0].text);
    } finally {
      await client.close();
    }
  };
  try {
    const fromRoots = await serve(elsewhere, true);
    assert.deepEqual(
      fromRoots.files.map((f) => f.path),
      ["main.pym"],
    );
    const fromCwd = await serve(project, false);
    assert.deepEqual(
      fromCwd.files.map((f) => f.path),
      ["main.pym"],
    );
  } finally {
    rmSync(project, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  }
});
