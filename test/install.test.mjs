// SPDX-License-Identifier: MIT
// `pymtheg install` / `uninstall` on a scratch HOME: entries are added next to
// other servers without changing them, a second run changes nothing,
// --refresh touches only configured agents, uninstall removes only Pymtheg's
// entries, and a server registered without a directory serves the project
// the agent is opened in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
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
const { olderVersion } = await import("../dist/install/entry.js"),
  { targets } = await import("../dist/install/targets.js");

test("install adds, keeps, refreshes and removes only Pymtheg's entries", () => {
  const home = mkdtempSync(join(tmpdir(), "pym-install-"));
  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    // As under npx: Pymtheg only in a node_modules/.bin, which is not an
    // install an agent started later can run.
    PATH: join(home, "node_modules", ".bin"),
  };
  mkdirSync(env.PATH, { recursive: true });
  writeFileSync(join(env.PATH, "pymtheg"), "");
  let cwd = home;
  const attempt = (...args) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const run = (...args) => {
    const r = attempt(...args);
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
    assert.match(first, /Next: cd your-project && npx pymtheg init/);
    const added = JSON.parse(read(".claude.json"));
    assert.deepEqual(added.mcpServers.other, { command: "x" });
    assert.equal(added.theme, "dark");
    assert.equal(added.mcpServers.pymtheg.command, "npx");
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

    // The command that Studio offers for an older one brings it up to date,
    // and changes nothing of what the agent may do without asking.
    const update = ["install", "--refresh", "--target", "claude"];
    const may = () =>
      existsSync(join(home, ".claude/settings.json"))
        ? read(".claude/settings.json")
        : null;
    for (const isLet of [false, true]) {
      rmSync(join(home, ".claude/settings.json"), { force: true });
      run(
        ...["install", "--target", "claude", "--location", "global"],
        ...(isLet ? [] : ["--no-permissions"]),
      );
      const now = read(".claude.json"),
        then = now.replace(/pymtheg@[\d.]+/, "pymtheg@0.0.1"),
        rule = may();
      assert.equal(!!rule && /mcp__pymtheg/.test(rule), isLet);
      writeFileSync(join(home, ".claude.json"), then);
      run(...update, "--location", "global");
      assert.deepEqual([read(".claude.json"), may()], [now, rule]);
    }
    // Settings that start an older one are known by the version they name.
    const at = { home, project: home, platform: "linux", onPath: () => false },
      olderIn = () =>
        ["claude", "codex", "gemini"].map((id) =>
          olderVersion(
            targets.find((one) => one.id === id),
            at,
          ),
        );
    assert.deepEqual(olderIn(), [null, null, null]);
    for (const file of [".claude.json", ".codex/config.toml"]) {
      const now = read(file);
      writeFileSync(
        join(home, file),
        now.replace(/pymtheg@[\d.]+/, "pymtheg@0.0.1"),
      );
      if (file === ".claude.json")
        assert.deepEqual(olderIn(), ["0.0.1", null, null]);
      else assert.deepEqual(olderIn(), [null, "0.0.1", null]);
      writeFileSync(join(home, file), now);
    }
    // --refresh: only agents already configured, never new ones; only
    // command and args change, and the user's own keys and tables stay.
    mkdirSync(join(home, ".cursor"));
    const refreshed = run("install", "--refresh", "-l", "global");
    assert.match(refreshed, /= Codex CLI: already present/);
    assert.doesNotMatch(refreshed, /Cursor/);
    const mine =
      '\nstartup_timeout_sec = 30\n\n[mcp_servers.pymtheg.env]\nKEEP = "yes"\n';
    writeFileSync(
      join(home, ".codex/config.toml"),
      read(".codex/config.toml").replace(/command = "npx"/, 'command = "old"') +
        mine,
    );
    assert.match(
      run("install", "--refresh", "-t", "codex", "-l", "global"),
      /✓ Codex CLI: updated in/,
    );
    assert.match(read(".codex/config.toml"), /command = "npx"/);
    assert.ok(read(".codex/config.toml").endsWith(mine));

    // Who said no to the rule is not given it by the next update.
    const rules = () =>
      JSON.parse(read(".claude/settings.json")).permissions.allow;
    assert.deepEqual(rules(), ["mcp__pymtheg__*"]);
    rmSync(join(home, ".claude/settings.json"));
    run("install", "-t", "claude", "-l", "global", "--no-permissions");
    run("install", "--refresh", "--yes");
    assert.ok(!existsSync(join(home, ".claude/settings.json")));
    run("install", "-t", "claude", "-l", "global");
    assert.deepEqual(rules(), ["mcp__pymtheg__*"]);

    // --print-config writes nothing.
    assert.match(
      run("install", "--print-config", "codex"),
      /# Add to .*config\.toml\n\n\[mcp_servers\.pymtheg\]\ncommand = /,
    );
    // It is what the command itself writes, in the form of each agent.
    const printed = (agent) =>
      run("install", "--print-config", agent).replace(/^# Add to .*\n\n/, "");
    assert.ok(read(".codex/config.toml").includes(printed("codex")));
    assert.deepEqual(
      JSON.parse(printed("claude")).mcpServers.pymtheg,
      JSON.parse(read(".claude.json")).mcpServers.pymtheg,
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

    // A file Claude Code's install or uninstall cannot edit stops it before
    // it writes either file; each of Pymtheg's entries goes on its own.
    cwd = join(home, "project");
    mkdirSync(join(cwd, ".claude"), { recursive: true });
    const settings = join(cwd, ".claude/settings.json");
    const mcp = join(cwd, ".mcp.json");
    writeFileSync(settings, "{ not json }\n");
    let partial = attempt("install", "-t", "claude", "-l", "local");
    assert.equal(partial.status, 3, partial.stdout + partial.stderr);
    assert.ok(!existsSync(mcp));
    const server = '{ "mcpServers": { "pymtheg": { "command": "x" } } }\n';
    writeFileSync(mcp, server);
    partial = attempt("uninstall", "-t", "claude", "-l", "local", "--yes");
    assert.equal(partial.status, 3, partial.stdout + partial.stderr);
    assert.equal(readFileSync(mcp, "utf8"), server);
    writeFileSync(
      settings,
      '{ "permissions": { "allow": ["mcp__pymtheg__*"] } }',
    );
    writeFileSync(mcp, '{ "mcpServers": {} }\n');
    assert.match(
      run("uninstall", "-t", "claude", "-l", "local", "--yes"),
      /✓ Claude Code: removed from .*settings\.json/,
    );
    assert.deepEqual(
      JSON.parse(readFileSync(settings, "utf8")).permissions.allow,
      [],
    );

    // A project's own file reached through a link out of the project.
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

// install.sh against a local download base, with small stand-in bundles that
// carry the installer, as real bundles do for `pymtheg upgrade`.
test(
  "install.sh installs a verified release, refuses a mismatch, upgrades with the system shell, keeps one version and uninstalls only its own folder",
  {
    skip:
      process.platform === "win32" && "install.ps1 is the Windows installer",
  },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "pym-install-sh-"));
    const os = process.platform === "darwin" ? "darwin" : "linux";
    const arch = process.arch === "arm64" ? "arm64" : "x64";
    const asset = `pymtheg-${os}-${arch}.tar.gz`;
    const release = (tag, version, sum) => {
      const stage = join(dir, "stage", tag);
      mkdirSync(join(stage, `pymtheg-${os}-${arch}`, "bin"), {
        recursive: true,
      });
      writeFileSync(
        join(stage, `pymtheg-${os}-${arch}`, "bin", "pymtheg"),
        `#!/bin/sh\necho ${version}\n`,
        { mode: 0o755 },
      );
      writeFileSync(
        join(stage, `pymtheg-${os}-${arch}`, "install.sh"),
        readFileSync("install.sh"),
      );
      const out = join(dir, "dl", tag);
      mkdirSync(out, { recursive: true });
      spawnSync("tar", [
        "-czf",
        join(out, asset),
        "-C",
        stage,
        `pymtheg-${os}-${arch}`,
      ]);
      const hash = createHash("sha256").update(readFileSync(join(out, asset)));
      writeFileSync(
        join(out, "SHA256SUMS"),
        `${sum ?? hash.digest("hex")}  ${asset}\n`,
      );
    };
    release("v1.0.0", "1.0.0");
    release("v1.1.0", "1.1.0");
    release("v9.0.0", "9.0.0", "0".repeat(64));
    writeFileSync(join(dir, "dl", "latest"), "v1.0.0\n");
    const home = join(dir, "home");
    mkdirSync(home);
    const env = { ...process.env, HOME: home };
    for (const name of [
      "XDG_DATA_HOME",
      "PYMTHEG_VERSION",
      "PYMTHEG_INSTALL_DIR",
      "PYMTHEG_BIN_DIR",
    ])
      delete env[name];
    env.PYMTHEG_DOWNLOAD_BASE = pathToFileURL(join(dir, "dl")).href;
    const sh = (extra, ...args) =>
      spawnSync("sh", [resolve("install.sh"), ...args], {
        env: { ...env, ...extra },
        encoding: "utf8",
      });
    const link = join(home, ".local", "bin", "pymtheg");
    const installed = join(home, ".local", "share", "pymtheg");
    const version = () => spawnSync(link, { encoding: "utf8" }).stdout.trim();
    try {
      let r = sh({});
      assert.equal(r.status, 0, r.stderr);
      assert.equal(version(), "1.0.0");
      r = sh({ PYMTHEG_VERSION: "v9.0.0" });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /does not match SHA256SUMS.*nothing installed/);
      assert.equal(version(), "1.0.0");
      // Upgrade runs the bundle's installer with the system shell, never a
      // project's `sh` earlier on PATH.
      const project = join(dir, "project");
      mkdirSync(join(project, "bin"), { recursive: true });
      writeFileSync(join(project, "bin", "sh"), "#!/bin/sh\nexit 73\n", {
        mode: 0o755,
      });
      r = spawnSync(process.execPath, [cli, "upgrade"], {
        cwd: project,
        env: {
          ...env,
          PATH: `${join(project, "bin")}:${env.PATH}`,
          PYMTHEG_BUNDLE: join(installed, "versions", "v1.0.0"),
          PYMTHEG_VERSION: "v1.1.0",
        },
        encoding: "utf8",
      });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(version(), "1.1.0");
      // The upgrading process ran v1.0.0, so it was kept; a prune keeps it
      // while a live process marks it, and a later install removes it once
      // its marks name processes that have ended.
      const marks = join(installed, ".in-use");
      assert.match(r.stdout, /Kept\s+v1\.0\.0: still in use/);
      assert.ok(!existsSync(join(marks, String(r.pid))));
      writeFileSync(join(marks, String(process.pid)), "v1.0.0\n");
      assert.equal(sh({}, "--prune").status, 0);
      assert.ok(existsSync(join(installed, "versions", "v1.0.0")));
      rmSync(join(marks, String(process.pid)));
      // A process from a release that writes no marks is found by the
      // version folder on its command line.
      const unmarked = spawn(
        "/bin/sh",
        [
          "-c",
          "read line",
          join(installed, "versions", "v1.0.0", "bin", "pymtheg"),
        ],
        { stdio: ["pipe", "ignore", "ignore"] },
      );
      assert.equal(sh({}, "--prune").status, 0);
      assert.ok(existsSync(join(installed, "versions", "v1.0.0")));
      const ended = new Promise((resolve) => unmarked.once("exit", resolve));
      unmarked.stdin.end("\n");
      await ended;
      writeFileSync(join(marks, String(r.pid)), "v1.0.0\n");
      r = sh({ PYMTHEG_VERSION: "1.1.0" });
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual(readdirSync(join(installed, "versions")), ["v1.1.0"]);
      // An install from before install records (0.2.0) is adopted.
      rmSync(join(installed, ".pymtheg-install"));
      r = sh({ PYMTHEG_VERSION: "1.1.0" });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(version(), "1.1.0");
      assert.deepEqual(readdirSync(join(installed, "versions")), ["v1.1.0"]);
      // A folder the installer did not make is never removed or pruned.
      const foreign = join(dir, "foreign");
      mkdirSync(join(foreign, "versions"), { recursive: true });
      writeFileSync(join(foreign, "versions", "data"), "");
      r = sh({ PYMTHEG_INSTALL_DIR: foreign }, "--uninstall");
      assert.equal(r.status, 1);
      assert.ok(existsSync(join(foreign, "versions", "data")));
      rmSync(join(foreign, "versions"), { recursive: true });
      mkdirSync(join(dir, "outside"));
      writeFileSync(join(dir, "outside", "data"), "");
      symlinkSync(join(dir, "outside"), join(foreign, "versions"));
      r = sh({ PYMTHEG_INSTALL_DIR: foreign });
      assert.equal(r.status, 1);
      assert.ok(existsSync(join(dir, "outside", "data")));
      // Two installs at once take turns on the install folder's lock (a stale
      // one is taken over) and the second reuses what the first installed.
      const race = join(dir, "race");
      mkdirSync(race);
      symlinkSync(String(r.pid), join(race, ".lock"));
      const both = await Promise.all(
        [1, 2].map(
          () =>
            new Promise((done) => {
              const child = spawn("sh", [resolve("install.sh")], {
                env: {
                  ...env,
                  PYMTHEG_INSTALL_DIR: race,
                  PYMTHEG_BIN_DIR: join(dir, "race-bin"),
                  PYMTHEG_VERSION: "v1.1.0",
                },
                stdio: "ignore",
              });
              child.once("exit", done);
            }),
        ),
      );
      assert.deepEqual(both, [0, 0]);
      assert.deepEqual(readdirSync(join(race, "versions")), ["v1.1.0"]);
      assert.equal(
        spawnSync(join(dir, "race-bin", "pymtheg"), {
          encoding: "utf8",
        }).stdout.trim(),
        "1.1.0",
      );
      assert.ok(!readdirSync(race).some((name) => name.startsWith(".lock")));
      // A second install folder never takes over another install's link.
      r = sh({ PYMTHEG_INSTALL_DIR: join(dir, "second") });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /is not a link into .*nothing changed/);
      assert.ok(!existsSync(join(dir, "second")));
      assert.equal(version(), "1.1.0");
      // A running session's version is never removed under it: uninstall
      // names the process and changes nothing; --force removes it anyway.
      writeFileSync(join(marks, String(process.pid)), "v1.1.0\n");
      r = sh({}, "--uninstall");
      assert.equal(r.status, 1);
      assert.match(
        r.stderr,
        new RegExp(`process ${process.pid} \\(v1\\.1\\.0\\)`),
      );
      assert.match(r.stderr, /nothing was removed/);
      assert.ok(
        existsSync(link) && existsSync(join(installed, "versions", "v1.1.0")),
      );
      r = sh({}, "--uninstall", "--force");
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!existsSync(link) && !existsSync(installed));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
