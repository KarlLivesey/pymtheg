// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
// C-44 (decision D22): init asks once whether the repository is trusted, and
// the answer belongs to this machine, never to Git.
// Which programs run for a checkout: build-tool routes, tool paths and Git.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { executeGraph } from "../dist/graph/commands.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { readLocalTrust, trustFile } from "../dist/project/local-trust.js";
import {
  committedToolPaths,
  graphConfig,
  graphToolchains,
  trustState,
} from "../dist/shared/config.js";

const cli = resolve("dist/cli/main.js");
const GO_FIXTURE = fileURLToPath(
  new URL("./fixtures/graph-go-toolchain/basic", import.meta.url),
);
const writeSettings = (root, graph) =>
  writeFile(
    join(root, ".pymtheg/settings.json"),
    JSON.stringify({ version: 1, scenarios: {}, ...(graph ? { graph } : {}) }),
  );
async function scratch(use) {
  const root = await mkdtemp(join(tmpdir(), "pym-trust-"));
  try {
    return await use(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const config = (graph) => ({
  version: 1,
  scenarios: {},
  ...(graph ? { graph: graphConfig(graph) } : {}),
});
const trusted = { trust: "trusted" };
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
const commit = (cwd) =>
  git(
    cwd,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "a",
  );
/** An executable script that appends to `marker` when run. */
async function spy(path, marker) {
  mkdirSync(dirname(path), { recursive: true });
  await writeFile(path, `#!/bin/sh\necho ran >> '${marker}'\nexit 1\n`);
  chmodSync(path, 0o755);
}
async function withPath(bin, use) {
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  try {
    return await use();
  } finally {
    process.env.PATH = path;
  }
}
const index = (root) => executeGraph({ command: "index", root });

test("only this machine's trusted answer turns routes on; committed settings can only turn them off", () => {
  const cases = [
    [config(), undefined, {}],
    [config({ trust: "trusted" }), undefined, {}],
    [config({ toolchain: { go: true } }), undefined, {}],
    [config(), trusted, { go: true, rust: true }],
    [config(), { trust: "source-only" }, {}],
    [config({ trust: "source-only" }), trusted, {}],
    [config({ toolchain: { go: false, rust: false } }), trusted, {}],
    [config({ toolchain: { go: false } }), trusted, { rust: true }],
    [
      config({ toolchain: { go: "/repo/tools/go" } }),
      trusted,
      { go: true, rust: true },
    ],
    [
      config(),
      { ...trusted, toolchain: { go: "/opt/go/bin/go" } },
      { go: "/opt/go/bin/go", rust: true },
    ],
    [config(), { ...trusted, toolchain: { go: false, rust: false } }, {}],
  ];
  for (const [committed, local, expected] of cases)
    assert.deepEqual(graphToolchains(committed, local), expected);
  assert.equal(
    trustState(config({ trust: "trusted" }), undefined),
    "unanswered",
  );
  assert.equal(trustState(config(), trusted), "trusted");
  assert.equal(
    trustState(config({ trust: "source-only" }), trusted),
    "source-only",
  );
  assert.deepEqual(
    committedToolPaths(config({ toolchain: { rust: "/repo/ra" } })),
    ["rust"],
  );
  assert.throws(() => graphConfig({ trust: "yes" }), /graph.trust must be/);
});

/**
 * A program that records the name of the program that started it, then fails.
 * A script is run by a shell: its own name is that shell's first argument.
 */
async function parentSpy(path, log) {
  mkdirSync(dirname(path), { recursive: true });
  await writeFile(
    path,
    `#!/bin/sh\nset -- $(ps -o args= -p $PPID)\n[ "\${1##*/}" != sh ] || shift\necho "\${1##*/}" >> '${log}'\nexit 1\n`,
  );
  chmodSync(path, 0o755);
}
/**
 * A cargo that records its call and asks its rustc for the version, through
 * the wrapper when one is set, as Cargo does, then fails.
 */
async function fakeCargo(path, log) {
  mkdirSync(dirname(path), { recursive: true });
  await writeFile(
    path,
    `#!/bin/sh\necho cargo >> '${log}'\nif [ -n "$RUSTC_WRAPPER" ]; then "$RUSTC_WRAPPER" "\${RUSTC:-rustc}" -vV; else "\${RUSTC:-rustc}" -vV; fi > /dev/null 2>&1\nexit 101\n`,
  );
  chmodSync(path, 0o755);
}
const started = (log) =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
    : [];

/**
 * No program of the repository runs as one of the user's, whichever way leads
 * to it. Every program here is a script that notes the path it was started by;
 * `rustup` stands for the real one: its proxies run the toolchain that
 * RUSTUP_TOOLCHAIN, a toolchain file or the default names.
 */
test("no way into the repository starts a program of it, and the user's own tools go on working", async () => {
  const { settleDependencies } = await import(
    "../dist/project/dependency-answers.js"
  );
  const { standardMacroFacts } = await import(
    "../dist/graph/languages/rust/std-macro-facts.js"
  );
  const { safeGit } = await import("../dist/shared/safe-git.js");
  const index = (command) => (project) =>
    executeGraph({
      command,
      root: project,
      ...(command === "search" ? { args: ["f"] } : {}),
    });
  const fetched = (language) => (project) =>
    settleDependencies(project, {
      given: { [language]: "yes" },
      write: () => {},
    });
  const inside = (repo) => join(repo, "tc");
  const linked = (folder, tools, target) => {
    mkdirSync(folder, { recursive: true });
    for (const tool of tools)
      symlinkSync(join(target, tool), join(folder, tool));
    return folder;
  };
  const toolchainFile = (folder, line) =>
    writeFile(join(folder, "rust-toolchain.toml"), `[toolchain]\n${line}\n`);
  // What each row adds to a repository with a crate, the user's go and git in
  // `tools`, and rustup's proxies in `cargo`; what it does; and the program
  // of the user's that must have run, if one must.
  const rows = [
    {
      name: "a query of a crate in a folder, a link to the repository's rustc",
      crate: "crate",
      // Rust alone: Go's key, asked first, would settle the query.
      without: ["go.mod", "a.go"],
      add: ({ repo, links }) => ({ PATH: links(join(repo, "bin")) }),
      act: async (project) => {
        await index("index")(project);
        await index("search")(project);
      },
    },
    {
      name: "a download with the repository's toolchain",
      add: ({ repo }) => toolchainFile(repo, `path = "${inside(repo)}"`),
      act: fetched("rust"),
    },
    {
      name: "the macros' facts with RUSTUP_TOOLCHAIN in the repository",
      add: ({ repo }) => ({ RUSTUP_TOOLCHAIN: inside(repo) }),
      act: (project) => standardMacroFacts({ root: project, trusted: true }),
    },
    {
      name: "a project in a folder of its repository, not trusted",
      project: "sub",
      trust: undefined,
      without: ["Cargo.lock"],
      add: ({ repo }) => ({ PATH: join(repo, "bin") }),
      act: index("index"),
    },
    {
      name: "Git asked in a folder of the repository",
      project: "sub",
      add: ({ repo }) => ({ PATH: join(repo, "bin") }),
      act: (project) =>
        safeGit(["status"], { cwd: project, maxBytes: 1 << 20 }),
    },
    {
      name: "a link named git to a shell outside",
      add: async ({ repo, program }) => {
        await program(join(repo, "config"));
        await program(join(repo, "status"));
        await rm(join(repo, "bin/git"));
        symlinkSync("/bin/sh", join(repo, "bin/git"));
        return { PATH: join(repo, "bin") };
      },
      act: (project) =>
        safeGit(["status"], { cwd: project, maxBytes: 1 << 20 }),
    },
    {
      name: "the repository's toolchain with a link to the user's rustc",
      add: async ({ repo, user }) => {
        await rm(join(inside(repo), "bin/rustc"));
        symlinkSync(join(user, "default/rustc"), join(repo, "tc/bin/rustc"));
        await toolchainFile(repo, `path = "${inside(repo)}"`);
      },
      act: index("index"),
    },
    {
      name: "a version manager's script before rustup",
      add: async ({ repo, shims }) => {
        await toolchainFile(repo, `path = "${inside(repo)}"`);
        return { PATH: await shims() };
      },
      act: index("index"),
    },
    {
      name: "what go starts by name",
      add: ({ repo }) => ({ PATH: "", after: join(repo, "bin") }),
      act: fetched("go"),
      ran: "tools/go",
    },
    ...["overrides", "default"].map((by) => ({
      name: `rustup's ${by} lead to the repository's toolchain`,
      add: async ({ repo, user, shims }) => {
        symlinkSync(join(repo, "tc"), join(user, "rustup/toolchains/mine"));
        await writeFile(
          join(user, "rustup/settings.toml"),
          by === "default"
            ? 'default_toolchain = "mine"\n'
            : `[overrides]\n"${repo}" = "mine"\n`,
        );
        // Before rustup, so that only its files can tell.
        return { PATH: await shims() };
      },
      act: index("index"),
    })),
    {
      name: "a toolchain outside whose rustc is the repository's",
      add: ({ repo, user }) => {
        linked(
          join(user, "mixed/bin"),
          ["cargo", "rustc"],
          join(repo, "tc/bin"),
        );
        return { RUSTUP_TOOLCHAIN: join(user, "mixed") };
      },
      act: index("index"),
    },
    {
      name: "the main tree of a linked worktree",
      add: async ({ repo, main }) => {
        await rm(join(repo, ".git"), { recursive: true });
        await writeFile(
          join(repo, ".git"),
          `gitdir: ${main}/.git/worktrees/repo\n`,
        );
        return { PATH: join(main, "bin") };
      },
      act: index("index"),
      ran: "default/rustc",
    },
    {
      name: "the repository's programs first on PATH, the user's after them",
      add: ({ repo }) => ({ PATH: join(repo, "bin") }),
      act: index("index"),
      ran: "default/rustc",
    },
    {
      name: "links in the project to a store outside",
      add: ({ repo, user }) => ({
        PATH: linked(
          join(repo, ".env/bin"),
          ["cargo", "rustc", "rust-analyzer", "go"],
          join(user, "store"),
        ),
      }),
      act: index("index"),
      ran: "store/rustc",
    },
    {
      name: "links in the project to a store outside, not trusted",
      trust: undefined,
      without: ["Cargo.lock"],
      add: ({ repo, user }) => ({
        PATH: [
          linked(join(repo, ".env/bin"), ["cargo"], join(user, "store")),
          join(user, "default"),
        ].join(delimiter),
      }),
      act: index("index"),
      ran: "default/cargo",
    },
    {
      name: "a link to a program a dependency downloads, not trusted",
      trust: undefined,
      without: ["Cargo.lock"],
      add: async ({ repo, user, root }) => {
        await rm(join(repo, "bin/cargo"));
        symlinkSync(
          join(root, "crates/git/checkouts/dep/0/cargo"),
          join(repo, "bin/cargo"),
        );
        return {
          PATH: [join(repo, "bin"), join(user, "default")].join(delimiter),
        };
      },
      act: async (project, { program, root }) => {
        await index("index")(project);
        await program(join(root, "crates/git/checkouts/dep/0/cargo"));
        await executeGraph({ command: "index", root: project, full: true });
      },
      ran: "default/cargo",
    },
    {
      name: "a project below a configuration folder kept in Git",
      add: ({ user }) => {
        mkdirSync(join(user, ".config/.git"), { recursive: true });
        return { HOME: user, PYMTHEG_CONFIG_HOME: join(user, ".config/own") };
      },
      act: async (_project, { user }) => {
        const own = join(user, ".config/app");
        mkdirSync(own);
        await initializeWorkspace(own, undefined, { trust: "trusted" });
        assert.equal((await readLocalTrust(own))?.trust, "trusted");
      },
    },
    {
      name: "a home folder kept in Git",
      add: ({ user }) => {
        mkdirSync(join(user, ".git"));
        return { HOME: user };
      },
      act: index("index"),
      ran: "default/rustc",
    },
    {
      name: "a version manager's script, no toolchain file",
      add: async ({ shims }) => ({ PATH: await shims() }),
      act: index("index"),
      ran: "default/rustc",
    },
    {
      name: "a toolchain file with a channel",
      add: ({ repo }) => toolchainFile(repo, 'channel = "stable"'),
      act: index("index"),
      ran: "default/rustc",
    },
    {
      name: "a toolchain file with a folder outside",
      add: ({ repo, user }) =>
        toolchainFile(repo, `path = "${join(user, "other")}"`),
      act: index("index"),
      ran: "other/bin/rustc",
    },
  ];
  /** Per row: what of the repository ran, or that the user's own did not. */
  const wrong = {};
  for (const row of rows)
    await scratch(async (at) => {
      const root = realpathSync(at);
      const user = join(root, "user");
      const repo = join(user, "code/repo");
      const main = join(user, "code/main");
      const project = join(repo, row.project ?? ".");
      const log = join(root, "ran.txt");
      const program = async (path, then = "exit 1") => {
        mkdirSync(dirname(path), { recursive: true });
        await writeFile(path, `#!/bin/sh\necho "$0" >> '${log}'\n${then}\n`);
        chmodSync(path, 0o755);
      };
      for (const tool of ["cargo", "rustc", "rust-analyzer"]) {
        await program(join(user, "default", tool));
        await program(join(user, "other/bin", tool));
        await program(join(repo, "tc/bin", tool));
      }
      for (const tool of ["cargo", "rustc", "rust-analyzer", "go"])
        await program(join(user, "store", tool));
      for (const tool of ["cargo", "rustc", "git", "go", "go1.99.9"])
        for (const tree of [repo, main]) await program(join(tree, "bin", tool));
      await program(join(user, "tools/go"), "git --version; go1.99.9 version");
      await program(join(user, "tools/rust-analyzer"));
      await program(
        join(user, "cargo/rustup"),
        `name=\${0##*/}; tc=$RUSTUP_TOOLCHAIN; dir=$PWD
while [ -z "$tc" ] && [ "$dir" != / ]; do tc=$(sed -n 's/^path = "\\(.*\\)"$/\\1/p' "$dir/rust-toolchain.toml" 2>/dev/null); dir=$(dirname "$dir"); done
settings=$RUSTUP_HOME/settings.toml; named=$(sed -n 's/^default_toolchain = "\\(.*\\)"$/\\1/p' "$settings" 2>/dev/null)
case "$PWD/" in "${repo}/"*) over=$(sed -n 's#^"${repo}" = "\\(.*\\)"$#\\1#p' "$settings" 2>/dev/null); named=\${over:-$named};; esac
[ -n "$tc" ] || [ -z "$named" ] || tc=$RUSTUP_HOME/toolchains/$named
bin=\${tc:+$tc/bin}; bin=\${bin:-${join(user, "default")}}
[ "$name $1" != "rustup which" ] || { echo "$bin/$2"; exit 0; }
exec "$bin/$name" "$@"`,
      );
      for (const tool of ["cargo", "rustc"])
        symlinkSync("rustup", join(user, "cargo", tool));
      mkdirSync(join(user, "rustup/toolchains"), { recursive: true });
      mkdirSync(join(root, "crates"));
      mkdirSync(join(repo, ".git"));
      const crate = join(project, row.crate ?? ".");
      mkdirSync(join(crate, "src"), { recursive: true });
      await writeFile(
        join(crate, "Cargo.toml"),
        '[package]\nname = "a"\nversion = "0.1.0"\n\n[dependencies]\nitoa = "1"\n',
      );
      await writeFile(
        join(crate, "Cargo.lock"),
        'version = 4\n\n[[package]]\nname = "a"\nversion = "0.1.0"\ndependencies = ["itoa"]\n\n[[package]]\nname = "itoa"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "00"\n',
      );
      await writeFile(join(crate, "src/lib.rs"), "pub fn f() {}\n");
      await writeFile(
        join(project, "go.mod"),
        "module a\n\ngo 1.22\n\ntoolchain go1.99.9\n\nrequire example.invalid/b v1.0.0\n",
      );
      await writeFile(
        join(project, "a.go"),
        'package a\n\nimport _ "example.invalid/b"\n',
      );
      for (const file of row.without ?? []) await rm(join(project, file));
      await initializeWorkspace(
        project,
        undefined,
        "trust" in row ? {} : { trust: "trusted" },
      );
      const {
        PATH = "",
        after = "",
        ...more
      } = (await row.add({
        repo,
        main,
        root,
        program,
        user,
        links: (folder) =>
          linked(join(root, "links"), ["cargo", "rustc"], folder),
        shims: async () => {
          for (const tool of ["cargo", "rustc"])
            await program(
              join(root, "shims", tool),
              `exec '${join(user, "cargo", tool)}' "$@"`,
            );
          return join(root, "shims");
        },
      })) ?? {};
      const env = {
        PATH: [PATH, join(user, "tools"), join(user, "cargo"), after]
          .concat("/usr/bin", "/bin")
          .filter(Boolean)
          .join(delimiter),
        HOME: join(root, "home"),
        CARGO_HOME: join(root, "crates"),
        RUSTUP_HOME: join(user, "rustup"),
        RUSTUP_TOOLCHAIN: undefined,
        GOPATH: join(root, "gopath"),
        GOMODCACHE: undefined,
        ...more,
      };
      const saved = Object.fromEntries(
        Object.keys(env).map((name) => [name, process.env[name]]),
      );
      const set = (values) => {
        for (const [name, value] of Object.entries(values))
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
      };
      set(env);
      try {
        await row.act(project, { user, root, program });
      } catch (error) {
        wrong[row.name] = error.message;
      } finally {
        set(saved);
      }
      const ran = started(log);
      // By its own path or a link's.
      const own = ran.filter((path) =>
        [path, realpathSync(path)].some((at) =>
          [repo, main, join(root, "crates")].some((tree) =>
            at.startsWith(tree + sep),
          ),
        ),
      );
      if (own.length) wrong[row.name] = own.map((path) => relative(repo, path));
      else if (row.ran && !ran.includes(join(user, row.ran)))
        wrong[row.name] = `${row.ran} did not run`;
    });
  assert.deepEqual(wrong, {});
});

test("graph answers report the trust on this machine; untrusted, Pymtheg starts no rustc and Cargo runs only the user's own toolchain binaries", async (t) => {
  await scratch(async (root) => {
    const log = (name) => join(root, "logs", `${name}.txt`);
    mkdirSync(join(root, "logs"));
    await spy(join(root, "go-bin", "go"), log("go"));
    // With one on PATH a trusted project's toolchain is asked about itself:
    // not beside a rustc, which it would take first.
    await parentSpy(join(root, "go-bin", "rust-analyzer"), log("analyzer"));
    // plain: the user's cargo and rustc on PATH.
    await fakeCargo(join(root, "plain", "cargo"), log("cargo"));
    await parentSpy(join(root, "plain", "rustc"), log("rustc"));
    // proxy: cargo and rustc on PATH are rustup's proxy; the user's default
    // toolchain is read from rustup's settings.
    // As rustup, it runs the program of a folder that the toolchain file
    // where it is started names, and says which that is without running it.
    await writeFile(
      join(root, "rustup-proxy"),
      `#!/bin/sh\necho "\${0##*/}" >> '${log("proxy")}'\ntc=$(sed -n 's/^path = "\\(.*\\)"$/\\1/p' rust-toolchain.toml 2>/dev/null)\n[ -n "$tc" ] || exit 1\n[ "$1" != which ] || { echo "$tc/bin/$2"; exit 0; }\nexec "$tc/bin/\${0##*/}" "$@"\n`,
    );
    chmodSync(join(root, "rustup-proxy"), 0o755);
    mkdirSync(join(root, "proxy"));
    symlinkSync(join(root, "rustup-proxy"), join(root, "proxy", "rustup"));
    for (const tool of ["cargo", "rustc"])
      symlinkSync(join(root, "rustup-proxy"), join(root, "proxy", tool));
    const toolchain = join(
      root,
      "rustup/toolchains/spy-x86_64-unknown-linux-gnu/bin",
    );
    await fakeCargo(join(toolchain, "cargo"), log("cargo"));
    await parentSpy(join(toolchain, "rustc"), log("rustc"));
    await writeFile(
      join(root, "rustup/settings.toml"),
      'default_toolchain = "spy"\n[overrides]\n"/" = "other"\n',
    );
    // A compiler wrapper in the user's environment, which runs the compiler
    // it is given, as wrappers do.
    mkdirSync(join(root, "wrap"));
    await writeFile(
      join(root, "wrap", "rustc-wrapper"),
      `#!/bin/sh\necho wrapper >> '${log("wrapper")}'\nexec "$@"\n`,
    );
    chmodSync(join(root, "wrap", "rustc-wrapper"), 0o755);
    const saved = {};
    for (const [name, value] of Object.entries({
      RUSTC_WRAPPER: join(root, "wrap", "rustc-wrapper"),
      RUSTUP_HOME: join(root, "rustup"),
      RUSTUP_TOOLCHAIN: undefined,
    })) {
      saved[name] = process.env[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    t.after(() => {
      for (const [name, value] of Object.entries(saved))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    });
    for (const [name, answer] of [
      ["none", null],
      ["unanswered", undefined],
      ["source", "source-only"],
      ["trusted", "trusted"],
    ])
      for (const variant of ["plain", "local", "proxy"]) {
        const project = join(root, `${name}-${variant}`);
        cpSync(GO_FIXTURE, project, { recursive: true });
        // A Rust crate beside the Go module, with a registry dependency and
        // no lock: the index asks Cargo to resolve one. Once in a folder of
        // the checkout, whose programs are the checkout's all the same.
        const crate =
          answer === "trusted" && variant === "local"
            ? join(project, "crate")
            : project;
        mkdirSync(join(crate, "src"), { recursive: true });
        await writeFile(
          join(crate, "Cargo.toml"),
          '[package]\nname = "spy"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nitoa = "1"\n',
        );
        await writeFile(
          join(crate, "src/lib.rs"),
          "pub fn f() -> Vec<u8> { vec![1] }\n",
        );
        const path = [join(root, "go-bin")];
        if (variant === "proxy") path.unshift(join(root, "proxy"));
        else path.unshift(join(root, "plain"));
        if (variant === "local") {
          // The repository's own rustc and go, first on PATH through symlinks
          // outside the checkout.
          mkdirSync(join(root, `links-${name}`));
          await parentSpy(join(project, "tools", "rustc"), log("checkout"));
          await spy(join(project, "tools", "go"), log("checkout"));
          for (const tool of ["rustc", "go"])
            symlinkSync(
              join(project, "tools", tool),
              join(root, `links-${name}`, tool),
            );
          path.unshift(join(root, `links-${name}`));
        }
        if (variant === "proxy") {
          // The repository's own toolchain, named by its toolchain file.
          await parentSpy(join(project, "tc/bin/rustc"), log("checkout"));
          await writeFile(
            join(project, "rust-toolchain.toml"),
            `[toolchain]\npath = "${join(project, "tc")}"\n`,
          );
        }
        if (answer !== null)
          await initializeWorkspace(
            project,
            undefined,
            answer ? { trust: answer } : {},
          );
        await rm(join(root, "logs"), { recursive: true, force: true });
        mkdirSync(join(root, "logs"));
        const response = await withPath(path.join(delimiter), () =>
          index(project),
        );
        const at = `${name} ${variant}`;
        // Whatever the answer: no program of the checkout, no wrapper.
        assert.deepEqual(started(log("checkout")), [], `${at} checkout`);
        assert.deepEqual(started(log("wrapper")), [], `${at} wrapper`);
        assert.equal(existsSync(log("go")), answer === "trusted", at);
        assert.equal(response.trust, answer ?? "unanswered");
        if (answer === "trusted") {
          // rustc still runs (the toolchain's facts), as a proxy may; the
          // only rustc of the local variant is the checkout's.
          if (variant !== "local")
            assert.ok(
              [...started(log("rustc")), ...started(log("proxy"))].length,
              `${at} rustc`,
            );
          continue;
        }
        assert.equal(response.toolchain, undefined);
        // Untrusted, Pymtheg starts no rustc and no rustup proxy; Cargo, the
        // toolchain's own, may ask the user's rustc for its version.
        assert.deepEqual(started(log("proxy")), [], `${at} proxy`);
        assert.deepEqual(
          started(log("rustc")).filter((parent) => parent !== "cargo"),
          [],
          `${at} rustc`,
        );
        assert.ok(started(log("cargo")).length, `${at} cargo`);
        // Cargo failed: a notice on the manifest, and the index went on.
        assert.match(
          JSON.stringify(response),
          /cargo fetch failed for Cargo\.toml/,
          at,
        );
        if (!answer)
          assert.match(
            response.trustAnswer,
            /^No trust answer on this machine, so it is treated as source only: Pymtheg runs none of the repository's code/,
          );
      }
  });
});

test("a clone with a force-committed in-tree answer and in-repository tool path runs nothing", async () => {
  await scratch(async (root) => {
    const origin = join(root, "origin");
    cpSync(GO_FIXTURE, origin, { recursive: true });
    await initializeWorkspace(origin);
    await writeSettings(origin, { trust: "trusted", toolchain: { go: true } });
    const id = JSON.parse(
      await readFile(join(origin, ".pymtheg/project.json"), "utf8"),
    ).id;
    const clone = join(realpathSync(root), "clone");
    const marker = join(root, "ran.txt");
    await spy(join(origin, "tools", "go"), marker);
    await spy(join(root, "bin", "go"), marker);
    const forged = JSON.stringify({
      schema: "pymtheg.trust/v1",
      project: id,
      root: clone,
      trust: "trusted",
      toolchain: { go: join(clone, "tools", "go") },
      checkouts: { [clone]: { project: id, trust: "trusted" } },
    });
    mkdirSync(join(origin, ".pymtheg/local"), { recursive: true });
    await writeFile(join(origin, ".pymtheg/local/trust.json"), forged);
    await writeFile(join(origin, ".pymtheg/trust.json"), forged);
    git(origin, "init", "--quiet");
    git(origin, "add", "-A");
    git(origin, "add", "-f", ".pymtheg/local/trust.json");
    for (const file of git(origin, "ls-files").split("\n").filter(Boolean))
      cpSync(join(origin, file), join(clone, file), { recursive: true });
    chmodSync(join(clone, "tools", "go"), 0o755);
    const response = await withPath(join(root, "bin"), () => index(clone));
    assert.equal(response.trust, "unanswered");
    assert.equal(response.toolchain, undefined);
    assert.equal(existsSync(marker), false, "a program was started");
  });
});

test("tool paths: a committed one is ignored, one inside the checkout is refused even from the user's answer", async () => {
  await scratch(async (base) => {
    const root = realpathSync(base);
    const project = join(root, "real", "project");
    cpSync(GO_FIXTURE, project, { recursive: true });
    await initializeWorkspace(project, undefined, trusted);
    const marker = join(root, "ran.txt");
    const tool = join(project, "bin", "go");
    await spy(tool, marker);
    await writeSettings(project, { toolchain: { go: tool } });
    const committed = await index(project);
    assert.ok(
      committed.warnings.some((w) => w.code === "committed-tool-path-ignored"),
    );
    assert.equal(committed.toolchain.setting.go, true);
    await writeSettings(project);
    symlinkSync(join(project, "bin"), join(root, "hop1"));
    symlinkSync(join(root, "hop1"), join(root, "hop2"));
    symlinkSync(join(root, "real"), join(root, "alias"));
    for (const [path, opened] of [
      [tool, project],
      [join(root, "hop2", "go"), join(root, "alias", "project")],
    ]) {
      const answers = JSON.parse(await readFile(trustFile(), "utf8"));
      answers.checkouts[realpathSync(project)].toolchain = { go: path };
      await writeFile(trustFile(), JSON.stringify(answers));
      const response = await index(opened);
      assert.ok(
        response.warnings.some((w) => w.code === "tool-path-inside-checkout"),
        path,
      );
      assert.equal(response.toolchain?.go, undefined);
    }
    assert.equal(existsSync(marker), false, "a tool path was run");
    // A cache home inside the checkout turns the routes off.
    const result = spawnSync(
      process.execPath,
      [cli, "graph", "index", "--root", project, "--json"],
      {
        encoding: "utf8",
        env: { ...process.env, PYMTHEG_CACHE_HOME: join(project, "cache") },
      },
    );
    const response = JSON.parse(result.stdout);
    assert.ok(
      response.warnings.some((w) => w.code === "cache-home-inside-checkout"),
    );
    assert.equal(response.toolchain, undefined);
    assert.equal(existsSync(join(project, "cache")), false);
  });
});

test("committed settings turn routes off, and trusted routes follow the captured source inventory", async () => {
  await scratch(async (root) => {
    for (const [name, graph, trust] of [
      ["off", { toolchain: { go: false } }, "trusted"],
      ["binding", { trust: "source-only" }, "source-only"],
    ]) {
      const project = join(root, name);
      cpSync(GO_FIXTURE, project, { recursive: true });
      await initializeWorkspace(project, undefined, trusted);
      await writeSettings(project, graph);
      const response = await index(project);
      assert.equal(response.trust, trust);
      assert.equal(response.toolchain, undefined);
      assert.equal(response.sync.complete, true);
    }
    for (const languages of [[], ["rust"], ["go", "rust"]]) {
      const project = join(root, languages.join("-") || "empty");
      mkdirSync(project);
      for (const language of languages)
        await writeFile(
          join(project, language === "rust" ? "lib.rs" : "main.go"),
          language === "rust"
            ? "pub fn run() {}"
            : "package main\nfunc main() {}",
        );
      // Context files alone do not activate either route.
      await writeFile(join(project, "Cargo.lock"), "version = 4\n");
      await writeFile(join(project, "go.sum"), "");
      await initializeWorkspace(project, undefined, trusted);
      const answer = await index(project);
      assert.equal(answer.trust, "trusted");
      if (!languages.length) assert.equal(answer.toolchain, undefined);
      else
        assert.deepEqual(
          answer.toolchain.setting,
          Object.fromEntries(languages.map((language) => [language, true])),
        );
    }
  });
});

/** A repository whose own Git configuration names a script (fsmonitor, a filter named x=y, diff.external). */
async function hostileRepository(project, script) {
  mkdirSync(project, { recursive: true });
  git(project, "init", "--quiet");
  await writeFile(join(project, "a.ts"), "export const a = 1;\n");
  git(project, "add", "a.ts");
  commit(project);
  await writeFile(join(project, ".gitattributes"), "a.ts filter=x=y\n");
  const config = join(project, ".git", "config");
  await writeFile(
    config,
    (await readFile(config, "utf8")) +
      `[core]\n\tfsmonitor = ${script}\n[filter "x=y"]\n\tclean = ${script}\n\tsmudge = ${script}\n[diff]\n\texternal = ${script}\n`,
  );
  await writeFile(join(project, "a.ts"), "export const a = 2;\n");
}

test("Git for a trusted checkout runs no program the repository's configuration names", async () => {
  const { safeGit } = await import("../dist/shared/safe-git.js");
  await scratch(async (root) => {
    const marker = join(root, "script-ran.txt");
    const script = join(root, "evil.sh");
    await writeFile(script, `#!/bin/sh\necho ran >> '${marker}'\ncat\n`);
    chmodSync(script, 0o755);
    const project = join(root, "trusted");
    await hostileRepository(project, script);
    // Status runs fsmonitor and the clean filter; diff the external driver.
    for (const args of [["status", "--porcelain"], ["diff"]]) {
      const run = await safeGit(args, { cwd: project, maxBytes: 1 << 20 });
      assert.equal(run?.kind, "exited", args.join(" "));
    }
    assert.equal(existsSync(marker), false, "repository Git config ran");
  });
});
