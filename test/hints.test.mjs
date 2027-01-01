// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findingPresenter, shellWord } from "../dist/reporting/explain.js";

const cli = new URL("../dist/cli/main.js", import.meta.url).pathname;

function withModel(name, source, body) {
  const root = mkdtempSync(join(tmpdir(), "pym-hints-"));
  try {
    const file = join(root, name);
    writeFileSync(file, source);
    return body(file);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const run = (...args) =>
  spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });

// A minimal behaviourally broken machine: structurally
// clean, but an event lets the machine break its invariant.
const broken = `rule twice(a: Nat) -> Nat = a + a;
machine Dedup {
  state executions: Nat in 0..2 = 0;
  event admit(i in 2) when executions == i { executions = executions + 1; }
  invariant singleExecution = executions <= 1;
}
`;

test("check on a behaviourally broken machine says behaviour was not checked and points to verify", () =>
  withModel("broken.pym", broken, (file) => {
    const checked = run("check", file);
    assert.equal(checked.status, 0, checked.stderr);
    assert.match(
      checked.stdout,
      /Dedup\/types-effects-outcomes: its types fit together/,
    );
    assert.match(
      checked.stdout,
      /BEHAVIOUR NOT CHECKED: check covers types, effects and outcomes only/,
    );
    assert.match(checked.stdout, /not behavioural evidence/);
    assert.ok(
      checked.stdout.includes(
        `Dedup (1 invariant): pymtheg verify ${file} --entry Dedup`,
      ),
      checked.stdout,
    );
    // Never a pass of the behaviour.
    assert.doesNotMatch(
      checked.stdout,
      /no_counterexample|behaviour (passed|ok|established)/i,
    );
    assert.doesNotMatch(checked.stdout, /fix the errors above/);
    // The pointer leads somewhere real: verify finds the defect check did not.
    const verified = run("verify", file, "--entry", "Dedup");
    assert.match(
      verified.stdout,
      /Dedup\/invariant\/singleExecution: counterexample/,
    );
    const control = run(
      "control",
      file,
      "--entry",
      "Dedup",
      "--invariant",
      "singleExecution",
      "--event",
      "admit",
      "--format",
      "json",
    );
    assert.equal(control.status, 0, control.stderr);
    assert.deepEqual(JSON.parse(control.stdout).replay, [
      "admit(0)",
      "admit(1)",
    ]);
  }));

test("no behaviour notice when there is no machine to check", () =>
  withModel(
    "plain.pym",
    `type Decision = Accept | Reject;
rule small(n: Nat) -> Bool = n < 3;
flow decide(n: Nat) -> Decision {
  if small(n) { return Accept; }
  return Reject;
}
`,
    (file) => {
      const checked = run("check", file);
      assert.equal(checked.status, 0, checked.stderr);
      assert.doesNotMatch(checked.stdout, /BEHAVIOUR|verify/);
    },
  ));

test("behaviour notice asks for errors to be fixed first and stays out of JSON", () =>
  withModel(
    "errors.pym",
    `machine Counter {
  state n: Nat in 0..3 = 3;
  event dec when n < 3 { n = n - 1; }
  invariant ok = n <= 3;
}
`,
    (file) => {
      const checked = run("check", file);
      assert.equal(checked.status, 1);
      assert.match(checked.stdout, /BEHAVIOUR NOT CHECKED/);
      assert.match(
        checked.stdout,
        /To check behaviour, fix the errors above, then run verify/,
      );
      const asJson = run("check", file, "--format", "json");
      const report = JSON.parse(asJson.stdout);
      assert.equal(report.session.requested, "check");
      assert.doesNotMatch(asJson.stdout, /BEHAVIOUR NOT CHECKED/);
    },
  ));

const suggestion = (message) => /`([^`]+)`/.exec(message)?.[1];

test("Nat subtraction in machine state suggests a declaration that checks when pasted", () =>
  withModel(
    "machine.pym",
    `machine Counter {
  state n: Nat in 0..3 = 1 + 2;
  event dec when n > 0 { n = n - 1; }
  event bump when n < 2 { n = (n - 1) + 2; }
  state c: Nat in 0..2 = 1;
  event spend when n >= c { n = n - c; }
  event pay when true { n = if c <= n { n - c } else { n }; }
  event over when c >= n && n > 1 { n = n - c; }
  invariant ok = n <= 3;
}
machine Pool(w: Nat = 2) {
  state p[w]: Nat in 0..2 = 2;
  state t: Nat in 0..1 = 0;
  event dec(i in w) when p[i] > 0 { p[i] = p[i] - 1; }
  event take when Counter.n > 0 && t == 0 { Counter.n = Counter.n - 1; t = 1; }
  invariant ok(i in w) = p[i] <= 2;
}
`,
    (file) => {
      const checked = run("check", file, "--format", "json");
      const t002 = JSON.parse(checked.stdout).diagnostics.filter(
        (d) => d.code === "T002",
      );
      // `n - 1` under the guard `n > 0` stays Nat, also for an element
      // (`p[i]`) and another machine's state (`Counter.n`), and `n - c`
      // under `n >= c` or an enclosing `if c <= n`; only bump's and over's
      // (whose guard bounds `c - n`) are Int.
      assert.equal(t002.length, 2, checked.stdout);
      for (const d of t002)
        assert.equal(
          d.message,
          "Expected Nat, got Int. Subtracting from a Nat gives an Int, because the result may be below zero. Change Nat to Int in the declaration of n, keeping its range: `state n: Int in 0..3 = 1 + 2;`",
        );
      // Apply the suggestion literally: replace the whole declaration with it.
      const source = readFileSync(file, "utf8");
      const declaration = "state n: Nat in 0..3 = 1 + 2;";
      assert.ok(source.includes(declaration));
      writeFileSync(
        file,
        source.replace(declaration, suggestion(t002[0].message)),
      );
      const fixed = run("check", file);
      assert.equal(fixed.status, 0, fixed.stdout + fixed.stderr);
      assert.doesNotMatch(fixed.stdout, /error/);
      assert.match(
        fixed.stdout,
        /Counter\/types-effects-outcomes: its types fit together/,
      );
    },
  ));

test("Nat subtraction in a flow suggests Int; other Nat mismatches get no subtraction hint", () =>
  withModel(
    "flow.pym",
    `flow pred(x: Nat) -> Nat {
  return x - 1;
}
flow widen(x: Int) -> Nat {
  return x;
}
flow add(x: Nat) -> Nat {
  return x + 1;
}
flow lower(x: Int) -> Nat {
  return x - 1;
}
flow guarded(x: Nat) -> Nat requires x > 0 {
  if x >= 3 { return x - 3; }
  return x - 1;
}
flow short(x: Nat) -> Nat {
  if x > 0 { return x - 2; }
  return 0;
}
flow spend() -> Nat {
  let mut left: Nat = 5;
  let cost: Nat = 2;
  if left >= cost {
    left = left - cost;
    left = 0;
    return left - cost;
  }
  return 0;
}
`,
    (file) => {
      const checked = run("check", file, "--format", "json");
      const report = JSON.parse(checked.stdout);
      const t002 = report.diagnostics.filter((d) => d.code === "T002");
      // A guard holds until its local is assigned: spend's first
      // subtraction reads `left` before it changes, its second after.
      assert.equal(t002.length, 5, checked.stdout);
      const [pred, widen, lower, short] = [...t002].sort(
        (a, b) => a.span.start - b.span.start,
      );
      const advice =
        "If the value can go below zero, change Nat to Int in its declaration. For machine state, keep a finite range, for example `state count: Int in 0..3 = 0;`.";
      assert.equal(
        pred.message,
        `Expected Nat, got Int. Subtracting from a Nat gives an Int, because the result may be below zero. ${advice}`,
      );
      // The left side is already Int: do not claim it subtracted from a Nat.
      assert.equal(
        lower.message,
        `Expected Nat, got Int. The result of this subtraction is Int, and the target is Nat. ${advice}`,
      );
      assert.equal(widen.message, "Expected Nat, got Int");
      assert.match(short.message, /Subtracting from a Nat gives an Int/);
      const explain = findingPresenter(report);
      assert.equal(
        explain(pred).title,
        "Here a Nat is needed, and a subtraction gives an Int",
      );
      assert.equal(
        explain(lower).title,
        "Here a Nat is needed, and a subtraction gives an Int",
      );
      assert.match(explain(pred).nextStep, /change Nat to Int/);
      assert.equal(
        explain(widen).title,
        "Here a Nat is needed, and this is an Int",
      );
      // The example declaration in the advice is itself valid source.
      writeFileSync(
        file,
        `machine M {\n  ${suggestion(advice)}\n  event up when count < 3 { count = count + 1; }\n  invariant ok = count <= 3;\n}\n`,
      );
      const example = run("check", file);
      assert.equal(example.status, 0, example.stdout + example.stderr);
    },
  ));

test("printed verify command is one POSIX shell word per argument and runs as pasted", () => {
  const root = mkdtempSync(join(tmpdir(), "pym-hints-"));
  try {
    const dir = join(root, 'it\'s a $HOME `id` "dir"');
    mkdirSync(dir);
    const file = join(dir, "broken.pym");
    writeFileSync(file, broken);
    const checked = run("check", file);
    assert.equal(checked.status, 0, checked.stderr);
    const command = /^ {2}Dedup \(1 invariant\): (pymtheg verify .*)$/m.exec(
      checked.stdout,
    )?.[1];
    assert.ok(command, checked.stdout);
    assert.equal(shellWord(file), `'${file.replaceAll("'", "'\\''")}'`);
    const pasted = spawnSync(
      "sh",
      ["-c", command.replace(/^pymtheg /, '"$PYM_NODE" "$PYM_CLI" ')],
      {
        encoding: "utf8",
        env: { ...process.env, PYM_NODE: process.execPath, PYM_CLI: cli },
      },
    );
    assert.match(
      pasted.stdout,
      /Dedup\/invariant\/singleExecution: counterexample/,
      pasted.stdout + pasted.stderr,
    );
    assert.equal(shellWord("/plain/path.pym"), "/plain/path.pym");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Run every printed verify command as pasted; none may fail on its options.
function runPrinted(stdout) {
  const commands = [
    ...stdout.matchAll(
      /^ {2}(\w+) \(\d+ invariants?\): pymtheg (verify .*)$/gm,
    ),
  ];
  assert.ok(commands.length, stdout);
  return Object.fromEntries(
    commands.map(([, name, command]) => {
      const pasted = spawnSync(
        "sh",
        ["-c", `"$PYM_NODE" "$PYM_CLI" ${command}`],
        {
          encoding: "utf8",
          env: { ...process.env, PYM_NODE: process.execPath, PYM_CLI: cli },
        },
      );
      assert.ok(
        [0, 1].includes(pasted.status),
        `${command}\n${pasted.stdout}${pasted.stderr}`,
      );
      assert.match(
        pasted.stdout,
        new RegExp(
          `^${name}/invariant/\\w+: (counterexample|no_counterexample) \\(finite_model_check, complete\\)$`,
          "m",
        ),
        `${command}\n${pasted.stdout}${pasted.stderr}`,
      );
      return [name, command];
    }),
  );
}

function withScenario(source, scenario, body, extra = [], files = {}) {
  const root = mkdtempSync(join(tmpdir(), "pym-hints-"));
  try {
    const file = join(root, "mixed.pym");
    writeFileSync(file, source);
    for (const [name, text] of Object.entries(files))
      writeFileSync(join(root, name), text);
    mkdirSync(join(root, ".pymtheg"));
    writeFileSync(
      join(root, ".pymtheg", "settings.json"),
      JSON.stringify({
        version: 1,
        scenarios: { small: { file: "mixed.pym", ...scenario } },
      }),
    );
    const checked = run("check", file, "--scenario", "small", ...extra);
    assert.equal(checked.status, 0, checked.stdout + checked.stderr);
    return body(file, checked.stdout, root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const twoMachines = `machine X {
  state n: Nat in 0..2 = 0;
  event up when n < 2 { n = n + 1; }
  invariant small = n <= 1;
}
machine Y {
  state b: Bool = false;
  event flip when !b { b = true; }
  invariant ok = b || !b;
}
`;
const flowAndCounter = `flow step(n: Nat) -> Bool {
  return n < 2;
}
machine Counter {
  state n: Nat in 0..2 = 0;
  event up when n < 2 { n = n + 1; }
  invariant ok = n <= 2;
}
`;
const xScope = {
  entry: "X",
  scope: { domains: { n: "0..2" }, assumptions: ["one counter"] },
};
const stepScope = { entry: "step", scope: { inputs: { n: [0, 1, 2] } } };

test("printed verify commands keep --scenario only for the scenario's own machine, and run as pasted", () => {
  // [source, scenario, extra check arguments, other files, expected commands]
  for (const [source, scenario, extra, files, expected] of [
    [
      twoMachines,
      xScope,
      [],
      {},
      { X: "--entry X --scenario small", Y: "--entry Y" },
    ],
    [
      'import "lib.pym";\n' + twoMachines,
      xScope,
      ["--entry", "Y"],
      { "lib.pym": "flow X() -> Unit { return unit; }" },
      {
        X: (file) =>
          `--entry ${shellWord(realpathSync(file) + "#X")} --scenario small`,
        Y: "--entry Y",
      },
    ],
    [flowAndCounter, stepScope, [], {}, { Counter: "--entry Counter" }],
    [
      flowAndCounter,
      stepScope,
      ["--entry", "Counter"],
      {},
      { Counter: "--entry Counter" },
    ],
    [
      'import "lib.pym";\nflow step(n: Nat) -> Bool {\n  return n < 2;\n}\n',
      xScope,
      [],
      { "lib.pym": twoMachines },
      { X: "--entry X --scenario small", Y: "lib --entry Y" },
    ],
  ])
    withScenario(
      source,
      scenario,
      (file, stdout, root) => {
        const commands = runPrinted(stdout);
        assert.deepEqual(
          commands,
          Object.fromEntries(
            Object.entries(expected).map(([name, value]) => {
              const args = typeof value === "function" ? value(file) : value;
              return [
                name,
                args.startsWith("lib ")
                  ? `verify ${join(root, "lib.pym")} ${args.slice(4)}`
                  : `verify ${file} ${args}`,
              ];
            }),
          ),
        );
      },
      extra,
      files,
    );
});

test("more than five machines: the remainder is counted, singular for one", () => {
  const machines = (count) =>
    Array.from(
      { length: count },
      (_, i) =>
        `machine M${i} {\n  state b: Bool = false;\n  event flip when !b { b = true; }\n  invariant ok = b || !b;\n}\n`,
    ).join("");
  withModel("six.pym", machines(6), (file) => {
    const { stdout } = run("check", file);
    assert.equal(
      stdout.match(/info B020: Invariant ok is always true/g)?.length,
      6,
    );
    assert.match(stdout, /^ {2}and 1 more machine$/m);
    assert.doesNotMatch(stdout, /M5 \(/);
    assert.match(stdout, /--verbose/);
    const verbose = run("check", file, "--verbose");
    assert.equal(verbose.status, 0, verbose.stderr);
    assert.equal(verbose.stdout.match(/pymtheg verify /g)?.length, 6);
    assert.ok(verbose.stdout.includes(`pymtheg verify ${file} --entry M5`));
    assert.doesNotMatch(verbose.stdout, /more machine/);
  });
  withModel("seven.pym", machines(7), (file) => {
    const { stdout } = run("check", file);
    assert.match(stdout, /^ {2}and 2 more machines$/m);
  });
});

test("source-discovery guidance points at .pymtheg/settings.json", () => {
  const explain = findingPresenter({
    snapshot: { files: [] },
    results: [],
  });
  const help = explain({
    code: "L003",
    severity: "warning",
    message: "skipped",
    span: { file: "x.pym", start: 0, end: 0 },
    related: [],
    path: [],
  });
  assert.match(
    help.nextStep,
    /sources\.include\/exclude in \.pymtheg\/settings\.json\./,
  );
  assert.doesNotMatch(help.nextStep, /\.pymtheg\.json/);
});
