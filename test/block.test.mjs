// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { loadProject } from "../dist/language/project.js";
import { typecheck } from "../dist/semantic/core.js";
import { describeBlocks } from "../dist/studio/block-model.js";
import { asSentence, sentenceText } from "../dist/reporting/sentence.js";
import { sentencesOf } from "../dist/reporting/step-sentence.js";
import { evaluateScalar } from "../dist/shared/scalar-expression.js";
import {
  replaceBlockField,
  blockDocumentSchema,
  addCancellation,
  addResourceStep,
  createResourceStep,
  endOf,
  ownedAt,
} from "../dist/studio/block-document.js";
import { callInstead } from "../dist/editing/flow-step.js";
import { keepResult, renameLocal } from "../dist/editing/local-rename.js";
import { addLine } from "../dist/editing/machine-line.js";
import { initial, step } from "../dist/behaviour/model.js";
import { readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { analyseFile } from "../dist/analysis/index.js";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";

// ---- block-data-events
const file = "/tmp/pym-data-event-blocks.pym";
function checked(text) {
  const ir = typecheck(loadProject(file, { buffers: { [file]: text } }));
  return { ir, doc: blockDocumentSchema.parse(describeBlocks(ir, file)) };
}
test("data-member cards edit one type while preserving comments and exposing affected code", () => {
  const text = `// Keep the original field note\ntype Request = { amount: Nat, label: String };\nflow amount(r: Request) -> Nat { return r.amount; }`;
  const { doc } = checked(text);
  const field = doc.blocks[0].children.find((b) => b.title === "amount")
    .fields[0];
  const next = replaceBlockField(doc, field, "String");
  assert.equal(next.text, text.replace("amount: Nat", "amount: String"));
  assert.ok(
    checked(next.text).ir.diagnostics.some(
      (d) =>
        d.severity === "error" &&
        d.span.start > next.text.indexOf("flow amount"),
    ),
  );
});
test("event cards edit guards and updates using the actual source-step semantics", () => {
  const text = `machine Counter {
  state count: Nat in 0..2 = 0;
  fair event advance when count < 2 { count = count + 1; }
  invariant bounded = count <= 1;
  eventually done after count == 1 = count == 2;
}`;
  const { doc } = checked(text);
  assert.deepEqual(
    doc.blocks[0].children.map(({ says }) => sentenceText(asSentence(says))),
    [
      "count: 0 to 2, begins at 0",
      "advance, when count is less than 2: count goes up by 1. Sooner or later, if it stays possible",
      "bounded: count is at most 1",
      "done, once count is 1: sooner or later count is 2",
    ],
  );
  const rule = doc.blocks[0].children.find((b) => b.kind === "eventually");
  assert.deepEqual(
    rule.fields.map((f) => f.label),
    ["Whenever this holds", "Eventually holds"],
  );
  const event = doc.blocks[0].children.find((b) => b.kind === "event");
  const guard = event.fields.find((f) => f.label === "When this can happen");
  const edited = replaceBlockField(doc, guard, "count < 1");
  const { ir, doc: refreshed } = checked(edited.text);
  assert.deepEqual(ir.diagnostics, []);
  const machine = ir.declarations[0];
  const first = step(machine, initial(machine), "advance");
  assert.equal(first.count, 1n);
  assert.throws(() => step(machine, first, "advance"), /Disabled/);
  const update = refreshed.blocks[0].children
    .find((b) => b.kind === "event")
    .fields.find((f) => f.label === "Set count");
  const changed = replaceBlockField(refreshed, update, "count + 2");
  const result = checked(changed.text).ir.declarations[0];
  assert.equal(step(result, initial(result), "advance").count, 2n);
  assert.match(changed.text, /invariant bounded = count <= 1;/);
  assert.match(changed.text, /fair event advance/);
});

// Resource cards, on the shipped files example.
const example = resolve("examples/mvp/files-fixed.pym");
const original = readFileSync(example, "utf8");
const model = (text) =>
  describeBlocks(
    typecheck(loadProject(example, { buffers: { [example]: text } })),
    example,
  );

test("each line of a machine is a sentence that says what the text says", () => {
  // The line, and what it says.
  const lines = [
    [
      "state busy[workers]: Bool = false;",
      "busy, one for each of workers: yes or no, begins with no",
    ],
    [
      "state waiting: List<Nat> in 0..7 max 4 = [];",
      "waiting: a list of at most 4, each 0 to 7, begins empty",
    ],
    ["timer idle upto 30min;", "idle: a timer, exact up to 30min"],
    [
      "state wait: Duration in 5min..1h = 10min;",
      "wait: 5min to 1h, begins at 10min",
    ],
    ["state total: Int in -2..9 = 0;", "total: -2 to 9, begins at 0"],
    ["state seen: Int in -2..9 = 0;", "seen: -2 to 9, begins at 0"],
    ["state even: Bool = true;", "even: yes or no, begins with yes"],
    [
      "fair event take(i in workers) when !busy[i] { busy[i] = true; total = total + 2; }",
      "take, for any i of workers, when busy[i] is no: busy[i] becomes yes, total goes up by 2. Sooner or later, if it stays possible",
    ],
    [
      "event note when true { seen = total; even = !even; }",
      "note: seen becomes what total is, even becomes the opposite of even",
    ],
    // What is the same of several is said once, but not of one or the other.
    [
      "event clear when !busy[0] && !even && total < 9 { seen = 0; total = 0; even = true; }",
      "clear, when busy[0] and even are no, and total is less than 9: seen and total become 0, even becomes yes",
    ],
    [
      "event rest when total == seen { }",
      "rest, when total is the same as seen: nothing changes",
    ],
    [
      "invariant one = !even || !busy[0] || !busy[1];",
      "one: even is no or busy[0] is no or busy[1] is no",
    ],
    [
      "invariant some = any(i in workers, !busy[i]);",
      "some: for at least one i of workers: busy[i] is no",
    ],
    [
      "invariant halves = total != 4 || busy[0];",
      "halves: where total is 4, busy[0] is yes",
    ],
    [
      "invariant after = (total != 3 && total != 4) || !even;",
      "after: where total is 3 or 4, even is no",
    ],
    [
      "invariant either = even || total < 9;",
      "either: even is yes or total is less than 9",
    ],
    [
      "invariant apart = !(busy[0] && busy[1]);",
      "apart: never at once: busy[0] and busy[1] are yes",
    ],
    // No detour, and never half and half.
    [
      "invariant sums = total + 1 <= 9 || even;",
      "sums: total + 1 <= 9 || even",
    ],
    [
      "eventually calm after busy[0] = !busy[0];",
      "calm, once busy[0] is yes: sooner or later busy[0] is no",
    ],
  ];
  const { doc } = checked(
    `machine Pool(workers: Nat = 3) {\n  clock 5min when total > 0;\n${lines.map(([line]) => `  ${line}\n`).join("")}}`,
  );
  assert.deepEqual(
    doc.blocks[0].children.map(({ says }) => sentenceText(asSentence(says))),
    [
      "workers: 3 in every check",
      "Time passes in steps of 5min, while total is more than 0",
      ...lines.map(([, said]) => said),
    ],
  );
  // A timer has no place for what it begins at, where nothing is written.
  const lineOf = (name) =>
    doc.blocks[0].children.find(({ title }) => title === name);
  assert.deepEqual(
    lineOf("idle").fields.map(({ label }) => label),
    ["Exact up to"],
  );
  // Nothing of a line is said any more once its text is another one.
  const edited = replaceBlockField(doc, lineOf("some").fields[0], "even");
  assert.deepEqual(
    edited.blocks[0].children.flatMap(({ title, says }) => (says ? [] : title)),
    ["some"],
  );
  // One more of each: after the others of its kind, notes stay where they
  // are, and what nobody has said yet is asked.
  let text =
    "machine Till {\n  state open: Bool = true;\n  event close when open { open = false; } // at six\n  invariant ok = true;\n}\n";
  const put = (line, kind = "machine") => {
    const { ir, doc } = checked(text),
      [machine] = doc.blocks,
      { span } =
        kind === "machine"
          ? machine
          : machine.children.find((one) => one.title === kind);
    const done = addLine(ir, { ...span, file }, line);
    if (done.refused) return done.refused;
    for (const { span, text: more } of done.edits)
      text = text.slice(0, span.start) + more + text.slice(span.end);
    return checked(text).doc.blocks[0].children;
  };
  const asks = (children, title) =>
    children
      .find((one) => one.title === title)
      .fields.map(({ placeholder }) => placeholder);
  assert.deepEqual(asks(put({ kind: "event", name: "ring" }), "ring"), [
    "When can this happen?",
  ]);
  const range = { min: "-1", max: "3" };
  put({ kind: "state", name: "sold", range });
  assert.deepEqual(asks(put({ kind: "invariant", name: "few" }), "few"), [
    "What must always hold?",
  ]);
  const more = put({ kind: "change", name: "sold" }, "ring");
  assert.deepEqual(asks(more, "ring").at(-1), "What does sold become?");
  assert.deepEqual(
    ["ring", "few"].map((name) =>
      sentenceText(asSentence(more.find((one) => one.title === name).says)),
    ),
    [
      "ring, (still to decide: When can this happen?): (still to decide: What does sold become?)",
      "few: (still to decide: What must always hold?)",
    ],
  );
  assert.deepEqual(more.find((one) => one.title === "ring").others, ["open"]);
  assert.match(text, /\} \/\/ at six\n {2}event ring /);
  assert.deepEqual(
    more.map(({ title }) => title),
    ["open", "sold", "close", "ring", "ok", "few"],
  );
  // Otherwise it says why not, and changes nothing.
  for (const [line, why, at] of [
    [{ kind: "event", name: "sold" }, "sold is taken here already (line 3)."],
    [{ kind: "state", name: "true" }, "true is a word of the language."],
    [{ kind: "event", name: "close" }, "close is taken here already (line 4)."],
    [
      { kind: "event", name: "two words" },
      "A name begins with a letter or _, and has only letters, digits and _.",
    ],
    [
      { kind: "state", name: "n", range: { min: "4", max: "3" } },
      "From and to are whole numbers, and the first is not the greater one.",
    ],
    [{ kind: "change", name: "sold" }, "sold cannot be changed here.", "ring"],
  ])
    assert.equal(put(line, at), why);
  // It is written as the lines around it are, and all else stays as it is.
  const added = (text, line, title) => {
    const { ir, doc } = checked(text),
      [machine] = doc.blocks,
      { span } = title
        ? machine.children.find((one) => one.title === title)
        : machine;
    const { edits, part } = addLine(ir, { ...span, file }, line);
    if (!edits) return part;
    const [{ span: at, before, text: more }] = edits;
    assert.deepEqual([edits.length, before, at.start], [1, "", at.end]);
    return text.slice(0, at.start) + more + text.slice(at.end);
  };
  const wide = [
    "machine Till {",
    "    state open: Bool = true;",
    "    event close when open {",
    "        open = false;",
    "    } // at six",
    "    invariant ok = true;",
    "}",
    "",
  ];
  const event = { kind: "event", name: "ring" },
    question = (words) => `unknown "${words}"`,
    ring = `event ring when ${question("When can this happen?")} {`;
  for (const end of ["\n", "\r\n"]) {
    const text = wide.join(end);
    assert.equal(
      added(text, event),
      wide.toSpliced(5, 0, `    ${ring}`, "    }").join(end),
    );
    assert.equal(
      added(
        added(text, { kind: "state", name: "n" }),
        {
          kind: "change",
          name: "n",
        },
        "close",
      ),
      wide
        .toSpliced(4, 0, `        n = ${question("What does n become?")};`)
        .toSpliced(2, 0, "    state n: Bool = false;")
        .join(end),
    );
  }
  const short =
    "machine M { state a: Bool = true; event e when a { a = false; } invariant ok = true; }";
  assert.equal(
    added(short, event),
    short.replace(" invariant", ` ${ring} } invariant`),
  );
  // A field of it is set there already: both cannot be.
  const { doc: both } = checked(
    "type Slot = { ready: Bool, taken: Bool }; machine M { state slot: Slot = Slot { ready: false, taken: false }; state on: Bool = true; event e when true { slot.ready = true; } invariant ok = true; }",
  );
  assert.deepEqual(
    both.blocks
      .find(({ kind }) => kind === "machine")
      .children.find(({ title }) => title === "e").others,
    ["on"],
  );
  // And which part of what was said is not right.
  for (const [min, max, part] of [
    ["abc", "3", "min"],
    ["0", "1e3", "max"],
    ["4", "3", "max"],
  ])
    assert.equal(
      added(short, { kind: "state", name: "n", range: { min, max } }),
      part,
    );
  assert.equal(added(short, { kind: "event", name: "a" }), "name");
});
test("what is joined by and, or and not is heard as it is meant", () => {
  const both = (said) => [said, said];
  // The text, what a machine and a flow say, and a state in which it would be
  // the other way if it were heard otherwise.
  for (const [text, [machine, flow], state, holds] of [
    ["a != 1 || a != 2", both("a is not 1 or a is not 2"), { a: 1n }, true],
    ["a != 1 && a != 2", both("a is not 1 and a is not 2"), { a: 1n }, false],
    ["a == 1 || a == 2", ["a is 1 or 2", "a is 1 or a is 2"], { a: 2n }, true],
    ["!p && q", both("p is no and q is yes"), { p: false, q: false }, false],
    ["!p || q", both("p is no or q is yes"), { p: true, q: false }, false],
    ["!p || !q", both("p is no or q is no"), { p: true, q: false }, true],
    ["!(p && q)", both("!(p && q)"), { p: true, q: false }, true],
    ["!(p || q)", both("!(p || q)"), { p: false, q: true }, false],
    ["!(a == 1)", ["a is not 1", "!(a == 1)"], { a: 1n }, false],
    [
      "a == b || p",
      ["a is the same as b or p is yes", "a is b or p is yes"],
      { a: 0n, b: 1n, p: true },
      true,
    ],
    [
      "a != 1 && p",
      both("a is not 1 and p is yes"),
      { a: 0n, p: false },
      false,
    ],
    [
      "p && a == 1 || q",
      both("p && a == 1 || q"),
      { p: false, a: 0n, q: true },
      true,
    ],
    [
      "p && (a == 1 || q)",
      both("p && (a == 1 || q)"),
      { p: false, a: 0n, q: true },
      false,
    ],
  ]) {
    const { ir, doc } = checked(
      `machine M { state a: Nat in 0..3 = 0; state b: Nat in 0..3 = 0; state p: Bool = true; state q: Bool = true; event e when ${text} { } invariant ok = true; }
flow f(a: Nat, b: Nat, p: Bool, q: Bool) -> Unit { if ${text} { } }`,
    );
    const event = doc.blocks[0].children.find(({ title }) => title === "e"),
      [step] = ir.declarations[1].body;
    assert.deepEqual(
      [event.says.when, sentencesOf(ir).ofStatement(step)].map(sentenceText),
      [`when ${machine}`, `If ${flow}`],
    );
    assert.equal(evaluateScalar(step.test, state), holds, text);
  }
});
test("resource cards expose the declared lifecycle and typed destination states", () => {
  const doc = model(original);
  const resource = doc.blocks.find((b) => b.kind === "resource");
  assert.deepEqual(resource.lifecycle, {
    states: ["Open", "Closed"],
    initial: "Open",
    terminal: ["Closed"],
    transitions: [
      { from: "Open", to: "Closed" },
      { from: "Closed", to: "Closed" },
    ],
    stateCount: 2,
    terminalCount: 1,
    transitionCount: 2,
  });
  const flow = doc.blocks.find((b) => b.title === "process");
  const transition = flow.sections[1].blocks[0];
  const destination = transition.fields.find(
    (f) => f.label === "Destination state",
  );
  assert.deepEqual(destination.choices, ["Open", "Closed"]);
  assert.equal(
    doc.text.slice(destination.span.start, destination.span.end),
    "Closed",
  );
});

test("changing cleanup edits only its token and the real checker catches the leak", () => {
  const text = original.replace(
    "on cancel { transition f -> Closed; }",
    "on cancel { transition // retained } note\n f -> Closed; }",
  );
  const doc = model(text),
    flow = doc.blocks.find((b) => b.title === "process");
  const destination = flow.sections[1].blocks[0].fields.find(
    (f) => f.label === "Destination state",
  );
  const changed = replaceBlockField(doc, destination, "Open");
  assert.equal(changed.text, text.replace("f -> Closed; }", "f -> Open; }"));
  const report = analyseFile(example, () => {}, {
    buffers: { [example]: changed.text },
  }).report;
  assert.ok(
    report.diagnostics.some(
      (d) =>
        d.code === "O004" &&
        /Cancellation may leave f unsettled in Open/.test(d.message),
    ),
  );
  assert.ok(report.diagnostics.some((d) => d.code === "R002"));
  assert.equal(model(changed.text).parsed, true);
});

test("resource actions use canonical scope, preserve exits and leave unresolved cleanup explicit", () => {
  let doc = model(
    original.replace(/ on cancel \{ transition f -> Closed; \}/, ""),
  );
  let flow = doc.blocks.find((b) => b.title === "process");
  assert.equal(flow.canAddCancellation, true);
  doc = model(addCancellation(doc, flow));
  flow = doc.blocks.find((b) => b.title === "process");
  assert.equal(flow.canAddCancellation, false);
  const cancel = flow.sections[1];
  assert.deepEqual(
    cancel.resources.map((r) => r.name),
    ["f"],
  );
  const changed = addResourceStep(doc, cancel, "f", "Closed");
  assert.match(changed, /unknown "How are resources settled if cancelled\?";/);
  assert.match(changed, /transition f -> Closed;/);
  assert.throws(
    () => addResourceStep(doc, cancel, "other", "Closed"),
    /current scope/,
  );
  assert.throws(
    () => addResourceStep(doc, cancel, "f", "Missing"),
    /current scope/,
  );
  assert.throws(() => addCancellation(doc, flow), /already has/);
  const created = createResourceStep(doc, flow.sections[0], "File");
  assert.match(created, /own ownedFile: File;/);
  assert.equal(model(created).parsed, true);
});

test("nested resource names do not leak into sibling block choices", () => {
  const text = `resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; }
flow main(yes: Bool) -> Unit { if yes { own inner: File; } else { return unit; } return unit; }`;
  const doc = model(text),
    flow = doc.blocks.at(-1),
    decision = flow.sections[0].blocks[0];
  assert.deepEqual(
    decision.sections[0].resources.map((r) => r.name),
    ["inner"],
  );
  assert.deepEqual(decision.sections[1].resources, []);
  assert.deepEqual(flow.sections[0].resources, []);
  // One is there from the step after the one that makes it.
  const later = model(
    `${text.split("\n")[0]}\nflow late(take given: File) -> Unit { unknown "What first?"; own f: File; transition f -> Closed; if true { unknown "And here?"; } }`,
  ).blocks.at(-1).sections[0];
  const from = ({ resources }) => resources.map((r) => [r.name, r.from]);
  assert.deepEqual(from(later), [
    ["given", 0],
    ["f", 2],
  ]);
  assert.deepEqual(from(later.blocks[3].sections[0]), [
    ["given", 0],
    ["f", 0],
  ]);
  // One that is handed over, on one way at least, is not offered any more,
  // and one that is only lent is not the flow's to change.
  const handed = model(
    `${text.split("\n")[0]}
op close(take f: File) -> Unit settles f on (Unit, Cancelled);
op look(borrow f: File) -> Unit;
op alter(borrow mut f: File) -> Unit;
flow over(take a: File, take b: File, borrow c: File, borrow mut d: File, yes: Bool) -> Unit {
  if yes { call close(take a); unknown "What now?"; }
  call look(borrow unknown "Choose f");
  call close(take unknown "Choose f");
  call alter(borrow mut unknown "Choose f");
  move b;
  return unit;
}`,
  ).blocks.at(-1).sections[0];
  const names = (section, place) =>
    ownedAt(section, place).map(({ name }) => name);
  assert.deepEqual(names(handed, 0), ["a", "b"]);
  assert.deepEqual(names(handed.blocks[0].sections[0], 0), ["a", "b"]);
  assert.deepEqual(names(handed.blocks[0].sections[0], 1), ["b"]);
  assert.deepEqual(names(handed, 1), ["b"]);
  assert.deepEqual(names(handed, endOf(handed)), []);
  assert.deepEqual(
    handed.blocks.slice(1, 4).map(({ fields: [f] }) => f.suggestions),
    [["b", "c", "d"], ["b"], ["b", "d"]],
  );
});

// ---- block-studio
test("a local gets another name wherever it is used, or it says why not", () => {
  const start = `type Kept = { n: Nat };
type Answer = Yes(Nat) | Declined;
resource Door { states Open, Shut; initial Open; terminal Shut; Open -> Shut; }
op ask(n: Nat) -> Answer;
op size(n: Nat) -> Nat;
op askAll(n: Nat) -> Result<Nat, Answer>;
`;
  // Each time the name is `it`; every use of it is written «it».
  const designs = {
    input:
      "flow f(«it»: Nat) -> Nat requires «it» > 0 { let a = «it»; return «it» + a; }",
    "input in a rule of its own":
      "flow f(«it»: Nat) -> Nat bound «it» <= 4 { return «it»; }",
    "in brackets":
      "flow f(«it»: Nat) -> Nat { if («it») > 2 { return («it»); } return ((«it»)); }",
    "map, asked in brackets":
      "flow f(«it»: Map<Nat, Nat>) -> Option<Nat> { let v = («it».get(1)); return v; }",
    "input that is settled":
      "op f(take «it»: Door) -> Unit settles «it» on (Unit, Cancelled);",
    let: "flow f(n: Nat) -> Nat { let mut «it»: Nat = n; «it» = «it» + 1; return «it»; }",
    try: "flow f(n: Nat) -> Result<Nat, Answer> { call askAll(n) as r; let «it» = r?; return Ok(«it»); }",
    call: "flow f(n: Nat) -> Answer { call ask(n) as «it»; return «it»; }",
    arm: "flow f(n: Nat) -> Nat { call ask(n) as r; match r { Yes(«it») => { return «it»; } Declined => { return 0; } } }",
    "arm that gives a value":
      "rule f(r: Answer) -> Nat = match r { Yes(«it») => «it», Declined => 0 };",
    loop: "flow f(n: Nat) -> Unit { for «it» in n { call ask(«it») as r; match r { Yes(v) => {} Declined => {} } } }",
    all: "rule f(xs: List<Nat>) -> Bool = all(«it» in xs, «it» > 0);",
    resource:
      "flow f() -> Unit effects(state.Door) { own «it»: Door; transition «it» -> Shut; } on cancel { transition «it» -> Shut; }",
    channel:
      "flow f(n: Nat) -> Unit { let «it»: Channel<Nat> = channel(2); parallel { branch { send «it»(n); close «it»; } branch { for v in «it» { let w = v; } } } }",
    "taken from a channel":
      "flow f(n: Nat) -> Unit { let ch: Channel<Nat> = channel(2); parallel { branch { send ch(n); close ch; } branch { recv ch as «it»; let w = «it»; } } }",
    "map, asked":
      "flow f(«it»: Map<Nat, Nat>) -> Option<Nat> { let v = «it».get(1); return v; }",
    "each of several":
      "flow f(n: Nat) -> Unit { parallel for «it» in n { call askAll(«it») as r; } }",
    "one of two that are called the same":
      "flow f(n: Nat) -> Unit { for «it» in n { let a = «it»; } for it in n { let b = it; } }",
  };
  const written = (text, name) => text.replaceAll(/«it»/g, name);
  for (const [kind, design] of Object.entries(designs)) {
    const text = start + written(design, "it"),
      { ir } = checked(text);
    const at =
      start.length +
      design.lastIndexOf("«it»") -
      2 * (design.split("«it»").length - 2);
    const done = renameLocal(ir, { file, start: at, end: at + 2 }, "another");
    assert.ok(done.edits, `${kind}: ${done.refused}`);
    let next = text;
    for (const { span, before, text: put } of done.edits.toReversed()) {
      assert.equal(next.slice(span.start, span.end), before);
      next = next.slice(0, span.start) + put + next.slice(span.end);
    }
    assert.equal(next, start + written(design, "another"), kind);
    assert.deepEqual(
      checked(next).ir.diagnostics.map((d) => d.code),
      ir.diagnostics.map((d) => d.code),
      kind,
    );
  }
  const refused = (design, to) => {
    const { ir } = checked(start + design),
      at = start.length + design.search(/\bit\b/);
    return renameLocal(ir, { file, start: at, end: at + 2 }, to).refused;
  };
  const two =
    "flow f(n: Nat) -> Answer {\n  let it = n;\n  let b = it;\n  if b > 1 { return Declined; }\n  return Yes(it + b);\n}";
  assert.equal(refused(two, "n"), "n is taken here already (line 7).");
  assert.equal(refused(two, "b"), "b is taken here already (line 9).");
  assert.equal(
    refused(two, "Declined"),
    "Declined already means something else here (line 10).",
  );
  assert.equal(refused(two, "if"), "if is a word of the language.");
  assert.match(refused(two, "two words"), /^A name begins with a letter/);
  assert.match(refused(two, "_"), /^A name begins with a letter/);
  // The clean-up means both, but its word goes with the first: the other one
  // is left open then, and only the check of what is owned sees it.
  assert.match(
    refused(
      `flow f(b: Bool) -> Unit effects(state.Door) {
  if b { own it: Door; transition it -> Shut; }
  else { own it: Door; transition it -> Shut; }
} on cancel { transition it -> Shut; }`,
      "file",
    ),
    /^With file the check finds: Cancellation may leave it unsettled in Open \(line 9\)$/,
  );
  // Nor may it take the name of an outcome, wherever that is meant.
  assert.equal(
    refused(
      "type Side = left | right;\nflow f(d: Side) -> Unit {\n  if d == right { let it = d; assert d == it; }\n  assert d == left;\n}",
      "left",
    ),
    "With left the check finds: left is an outcome of Side. Give this value another name. (line 9)",
  );
  // One that has such a name gets another, whatever that brings to light.
  const covers =
    "type Side = left | right;\nop need(d: Side) -> Unit requires d == left;\nflow f() -> Unit {\n  let left = right;\n  call need(left);\n}";
  assert.deepEqual(
    renameLocal(
      checked(covers).ir,
      {
        file,
        start: covers.indexOf("left = right;\n  call"),
        end: covers.indexOf("left = right;\n  call") + 4,
      },
      "mine",
    ).edits?.map(({ before, text }) => [before, text]),
    [
      ["left", "mine"],
      ["left", "mine"],
    ],
  );
  // What a call gives back gets a first name, or none.
  const calls = (as) =>
    start +
    `flow f(n: Nat) -> Nat {\n  let a = n;\n  call size(a)${as};\n  return a;\n}`;
  const keep = (text, to) => {
    const { ir } = checked(text),
      at = text.indexOf("call size");
    const done = keepResult(ir, { file, start: at, end: at + 9 }, to);
    return (
      done.refused ??
      done.edits.reduce(
        (was, { span, text: put }) =>
          was.slice(0, span.start) + put + was.slice(span.end),
        text,
      )
    );
  };
  assert.equal(keep(calls(""), "got"), calls(" as got"));
  assert.equal(keep(calls(""), "a"), "a is taken here already (line 8).");
  assert.equal(keep(calls(" as got"), "had"), calls(" as had"));
  assert.equal(keep(calls(" as got"), ""), calls(""));
  assert.equal(
    keep(calls(" as got").replace("return a", "let b = got; return a"), ""),
    "got is still used (line 10).",
  );
  // Something else is called: what both are given stays, the rest is asked.
  const other = `${start}op weigh(n: Nat, by: String) -> Unit;
op count(n: String) -> Nat;
type Small = Nat in 0..10;
op few(n: Small) -> Unit;
op first<T>(n: Nat, item: T) -> Unit;
op look(borrow n: Door) -> Unit;
op shut(take n: Door) -> Unit settles n on (Unit, Cancelled);
`;
  const call = (step) =>
    `${other}flow f(a: Nat, take mine: Door, borrow lent: Door) -> Unit { ${step} return unit; }`;
  const instead = (step, to) => {
    const text = call(step),
      at = text.lastIndexOf("call ");
    const done = callInstead(
      checked(text).ir,
      { file, start: at, end: at + 9 },
      to,
    );
    if (done.refused) return done.refused;
    const [{ span, text: put }] = done.edits;
    return text.slice(0, span.start) + put + text.slice(span.end);
  };
  assert.equal(
    instead("call size(a + 1) as got;", "weigh"),
    call('call weigh(a + 1, unknown "Choose by");'),
  );
  assert.equal(
    instead("call size(a) as got;", "count"),
    call('call count(unknown "Choose n") as got;'),
  );
  assert.equal(
    instead("call size(a) as got; let b = got;", "weigh"),
    call('call weigh(a, unknown "Choose by") as got; let b = got;'),
  );
  assert.equal(
    instead("call size(a /* */) as got;".replace("/* */", "// so\n"), "weigh"),
    "A note stands inside this call. Change it in Text.",
  );
  // What is given stays where it may stand, and the check knows where.
  for (const [step, to, then] of [
    ["call size(4);", "few", "call few(4);"],
    ["call size(42);", "few", 'call few(unknown "Choose n");'],
    ["call size(a);", "few", 'call few(unknown "Choose n");'],
    ["call first(5, a);", "weigh", 'call weigh(5, unknown "Choose by");'],
    ["call size(5);", "first", 'call first(5, unknown "Choose item");'],
    ["call look(borrow mine);", "shut", "call shut(take mine);"],
    ["call look(borrow lent);", "shut", 'call shut(take unknown "Choose n");'],
  ])
    assert.equal(instead(step, to), call(then), step);
  assert.equal(
    instead("call size(a);", "nothing"),
    "nothing is not there to be called.",
  );
});
test("block API projects the checked unsaved snapshot without source writes", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-block-api-"));
  let app;
  try {
    const file = join(root, "main.pym"),
      original = "flow main() -> Unit { return unit; }";
    await writeFile(file, original);
    app = await startStudio({ path: root });
    const done = new Promise((resolve) => {
      const off = studio.subscribe(app.service, (e) => {
        if (e.kind === "run" && e.run.status === "completed") {
          off();
          resolve(e.run);
        }
      });
    });
    const text = "flow main() -> Unit { for i in 7 { return unit; } }";
    await studio.start(app.service, {
      clientId: "blocks",
      revision: 1,
      file: "main.pym",
      buffers: { "main.pym": text },
      kind: "check",
      entry: "main",
      seed: "42",
      maxSteps: 5,
      maxSamples: 5,
    });
    const run = await done;
    const response = await fetch(new URL("/api/blocks", app.url), {
      method: "POST",
      headers: {
        Authorization: "Bearer " + app.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ runId: run.id, file: "main.pym" }),
    });
    assert.equal(response.status, 200);
    const model = blockDocumentSchema.parse(await response.json());
    assert.equal(model.text, text);
    const f = model.blocks[0].sections[0].blocks[0].fields[0];
    assert.equal(model.text.slice(f.span.start, f.span.end), "7");
    const [each] = model.blocks[0].sections[0].blocks[0].names;
    assert.equal(each.name, "i");
    const named = async (from) =>
      fetch(new URL("/api/step", app.url), {
        method: "POST",
        headers: {
          Authorization: "Bearer " + app.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          runId: run.id,
          file: "main.pym",
          text: from,
          ...each.span,
          name: "day",
        }),
      });
    assert.deepEqual(await (await named(text)).json(), {
      text: text.replace("for i", "for day"),
    });
    assert.equal((await named(text + " ")).status, 409);
    assert.equal(await readFile(file, "utf8"), original);
    await assert.rejects(
      studio.blockDocument(app.service, run.id, "../outside.pym"),
      /outside project root/,
    );
    await assert.rejects(
      studio.blockDocument(app.service, "expired", "main.pym"),
      /Check the current source/,
    );
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
});
