// SPDX-License-Identifier: MIT
// Studio's block editor: fields, steps, input suggestions, call outcome
// actions and call snippets edit real source and keep everything else.
import test from "node:test";
import assert from "node:assert/strict";
import { loadProject } from "../dist/language/project.js";
import { parse } from "../dist/language/parser.js";
import { typecheck } from "../dist/semantic/core.js";
import { analyseFile } from "../dist/analysis/index.js";
import { describeBlocks } from "../dist/studio/block-model.js";
import { putInto } from "../dist/editing/places.js";
import {
  addCancellation,
  appendCallOutcome,
  applyBlockEdit,
  blockDocumentSchema,
  insertBlock,
  moveBlock,
  putStep,
  replaceBlockField,
  withoutStep,
} from "../dist/studio/block-document.js";
import { callableSnippet } from "../dist/studio/completion.js";
import { sentenceText } from "../dist/reporting/sentence.js";
import { sentencesOf } from "../dist/reporting/step-sentence.js";

const file = "/tmp/blocks.pym";
const checked = (text) =>
  typecheck(loadProject(file, { buffers: { [file]: text } }));
const model = (text) => describeBlocks(checked(text), file);
const errors = (text) =>
  checked(text).diagnostics.filter((d) => d.severity === "error");

const source = `op touch(value: Nat) -> Unit cost calls exact 1;
flow main(n: Nat) -> Unit bound n <= 10 {
  // keep the explanation with this repeat
  for i in 3 { call touch(n); }
  unknown // this comment must stay
    "review } cleanup";
  return unit;
}
// independent
rule other() -> Bool = true;
`;

test("every kind of statement has a sentence, in parts", () => {
  const declared = `type E = Busy | Declined | Failed(Nat);
type Page = { count: Nat, items: List<Nat> };
resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; }
op read(key: Nat) -> Result<Nat, E>;
op ask() -> Bool;
op close(take f: File) -> Unit;
op look(borrow f: File, key: Nat) -> Unit;
rule fits(n: Nat) -> Bool = n < 3;
`;
  const rows = [
    [
      "invoke",
      "call read(n) as r;",
      "Call *read* with *n*, and keep what comes back as *r*",
    ],
    ["invoke", "call ask();", "Call *ask*"],
    [
      "invoke",
      "call ask() as yes;",
      "Call *ask* and keep what comes back as *yes*",
    ],
    ["invoke", "call read(p.count);", "Call *read* with *p.count*"],
    ["invoke", 'call read(unknown "Which?");', "Call *read* with ?Which??"],
    ["own", "own f: File;", "Create a *File* as *f*"],
    [
      "transition",
      "own f: File; transition f -> Closed;",
      "*f* becomes *Closed*",
    ],
    ["move", "own f: File; move f;", "Give *f* away"],
    [
      "invoke",
      "own f: File; call close(take f);",
      "Call *close* with *f* (handed over)",
    ],
    [
      "invoke",
      "own f: File; call look(borrow f, 2);",
      "Call *look* with *f* (lent), *2*",
    ],
    ["let", "let x = n;", "Keep *n* as *x*"],
    ["let", "let mut x = n + 1;", "Keep `n + 1` as *x*, which can change"],
    ["assign", "let mut x = 0; x = 4;", "*x* becomes *4*"],
    [
      "try",
      "call read(n) as r; let x = r?;",
      "Keep what *r* holds as *x*; if it is an error, give that back and end",
    ],
    ["if", "if n > 0 && !ok { }", "If *n* is more than *0* and *ok* is no"],
    [
      "if",
      "if n >= 1 || n <= 3 { }",
      "If *n* is at least *1* or *n* is at most *3*",
    ],
    // Never half in words, half as it is written.
    ["if", "if fits(n) && ok { }", "If `fits(n) && ok`"],
    ["if", "if n > 0 && (ok || n < 3) { }", "If `n > 0 && (ok || n < 3)`"],
    [
      "match",
      "call read(n) as r; match r { Ok(v) => { } _ => { } }",
      "Depending on *r*:",
    ],
    ["for", "for x in p.items { }", "For each *x* of *p.items*"],
    ["for", "for i in 3 { }", "*3* times, counted as *i*"],
    [
      "while",
      "while n > 3 bound 5 { }",
      "As long as *n* is more than *3*, at most *5* times",
    ],
    [
      "retry",
      "retry 3 on Busy backoff 1s..30s within 15min { call read(n) as r; }",
      "Try up to *3* times, again after *Busy*, with *1s* to *30s* between, and none begins after *15min*",
    ],
    ["return", "return Declined;", "Say *Declined*"],
    ["return", "return Failed(n);", "Say *Failed* with *n*"],
    ["return", "return Ok(n);", "Give back *n*"],
    [
      "propagate",
      "call read(n) as r; propagate r;",
      "Give back *r* as it came",
    ],
    ["assert", "assert n == 3;", "Here it must hold: *n* is *3*"],
    ["assert", "assert false;", "This must never be reached"],
    ["parallel", "parallel { call ask(); call ask(); }", "At the same time:"],
    [
      "parallel",
      "parallel for i in 3 { call read(i); }",
      "*3* times, counted as *i*, all at the same time",
    ],
    ["branch", "parallel { branch { } }", "Branch"],
    [
      "for",
      "let q: Channel<Nat> = channel(2); parallel { branch { for x in q { } } }",
      "For each *x* that comes from *q*",
    ],
    [
      "send",
      "let q: Channel<Nat> = channel(2); parallel { branch { send q(n); } }",
      "Send *n* on *q*",
    ],
    [
      "recv",
      "let q: Channel<Nat> = channel(2); parallel { branch { recv q as x; } }",
      "Take the next from *q* as *x*",
    ],
    [
      "close",
      "let q: Channel<Nat> = channel(2); parallel { branch { close q; } }",
      "Close *q*",
    ],
    [
      "select",
      "let q: Channel<Nat> = channel(2); parallel { branch { select { recv q as x => { } } } }",
      "Wait for the first that can go on:",
    ],
    ["unknown", 'unknown "What now?";', "?What now??"],
  ];
  const marks = { word: "", name: "*", code: "`", open: "?" };
  let said;
  for (const [kind, body, wanted] of rows) {
    const ir = checked(
      `${declared}flow main(n: Nat, ok: Bool, p: Page) -> Result<Nat, E> { ${body} }`,
    );
    said = sentencesOf(ir);
    const found = [];
    const visit = (statements) => {
      for (const s of statements) {
        if (s.kind === kind) found.push(s);
        visit([...(s.body ?? []), ...(s.arms ?? []).flatMap((a) => a.body)]);
      }
    };
    const flow = ir.declarations.find((d) => d.kind === "flow");
    assert.ok(flow?.body, body);
    visit(flow.body);
    const parts = said.ofStatement(found.at(-1));
    assert.equal(
      parts.map(({ kind, text }) => marks[kind] + text + marks[kind]).join(""),
      wanted,
      body,
    );
  }
  assert.deepEqual(new Set(rows.map(([kind]) => kind)), new Set(said.kinds));
  // Only the Ok of a Result is taken off, and what is written stays so.
  for (const [text, wanted] of [
    ["type S = Ok | Busy; flow main() -> S { return Ok; }", "Say Ok"],
    [
      "type S = Ok(Nat) | Busy; flow main() -> S { return Ok(42); }",
      "Say Ok with 42",
    ],
    ['flow main() -> String { return "a  b"; }', 'Give back "a  b"'],
    ["flow main(n: Nat) -> Nat { return n *\n    2; }", "Give back n * 2"],
    [
      "resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; } op both(take a: File, borrow mut b: File, count: Nat) -> Unit; flow main(take theFirstOfTheTwoFiles: File, borrow mut theSecondOfTheTwoFiles: File) -> Unit { call both(take theFirstOfTheTwoFiles, borrow mut theSecondOfTheTwoFiles, 3); }",
      "Call both with take theFirstOfTheTwoFiles, borrow mut theSecondOfTheTwoFiles, 3",
    ],
  ]) {
    const ir = checked(text),
      flow = ir.declarations.find((d) => d.kind === "flow");
    assert.equal(
      sentenceText(sentencesOf(ir).ofStatement(flow.body[0])),
      wanted,
    );
  }
  assert.equal(
    sentenceText([
      { kind: "word", text: "Call " },
      { kind: "name", text: "read" },
    ]),
    "Call read",
  );
});

test("field edits replace only their exact text, even after another edit", () => {
  const doc = blockDocumentSchema.parse(model(source));
  const repeat = doc.blocks[1].sections[0].blocks[0];
  const question = doc.blocks[1].sections[0].blocks[1];
  assert.equal(repeat.sections[0].blocks[0].fields[0].label, "value");
  const first = replaceBlockField(doc, repeat.fields[0], "25");
  assert.equal(first.text, source.replace("in 3", "in 25"));
  const next = replaceBlockField(first, question.fields[0], 'What "now"?');
  assert.ok(
    next.text.includes(
      'unknown // this comment must stay\n    "What \\"now\\"?";',
    ),
  );
  assert.equal(model(next.text).parsed, true);
  assert.throws(
    () => replaceBlockField(next, { ...question.fields[0], id: "x" }, "y"),
    /no longer available/,
  );
});

test("adding and reordering steps keep comments, unrelated source and the final return", () => {
  const section = model(source).blocks[1].sections[0];
  const moved = moveBlock(source, section, 1, -1);
  assert.ok(
    moved.indexOf("unknown") < moved.indexOf("// keep the explanation"),
  );
  assert.ok(moved.indexOf("// keep the explanation") < moved.indexOf("for i"));
  assert.equal(model(moved).parsed, true);
  const added = insertBlock(source, section, 'unknown "Choose the next step";');
  assert.equal(model(added).blocks[1].sections[0].blocks.length, 4);
  assert.ok(added.indexOf("Choose the next") < added.indexOf("return unit"));
  assert.match(added, /\/\/ independent\nrule other/);
  assert.throws(
    () =>
      applyBlockEdit(source, {
        span: section.blocks[0].fields[0].span,
        expected: "wrong snapshot",
        insert: "0",
      }),
    /source changed/,
  );
});

test("an edit in Steps changes its own place only, written as the lines around it", () => {
  const lines = [
    "op ask() -> Bool;",
    "flow main() -> Unit {",
    "    call ask() as sure; // first",
    '    unknown "What then?";',
    "    // why it ends",
    "    return unit;",
    "}",
    "flow none() -> Unit { }",
    "flow one() -> Unit { call ask(); }",
    "rule odd() -> Bool =",
    "      true;",
    "",
  ];
  const [open, then] = [`unknown "How often?"`, `unknown "What each time?";`],
    repeat = `for i in ${open} {\n  ${then}\n}`,
    repeated = [`for i in ${open} {`, `    ${then}`, "}"],
    set = (all, by = "    ") => all.map((line) => by + line);
  for (const end of ["\n", "\r\n"]) {
    const text = lines.join(end),
      doc = model(text),
      part = (name) =>
        doc.blocks.find(({ title }) => title === name).sections[0],
      main = part("main"),
      [call, question] = main.blocks;
    for (const [kind, found, at, gone, ...put] of [
      [
        "added before the way out",
        insertBlock(text, main, repeat),
        4,
        0,
        ...set(repeated),
      ],
      [
        "a question decided",
        putStep(text, main, repeat, question),
        3,
        1,
        ...set(repeated),
      ],
      ["removed", withoutStep(text, question), 3, 1],
      [
        "moved up, each with its note",
        moveBlock(text, main, 1, -1),
        2,
        2,
        lines[3],
        lines[2],
      ],
      [
        "moved down, over the way out and what leads to it",
        moveBlock(text, main, 1, 1),
        3,
        3,
        lines[4],
        lines[5],
        lines[3],
      ],
      [
        "removed, and its note stays",
        withoutStep(text, call),
        2,
        1,
        "    // first",
      ],
      [
        "what follows an answer",
        appendCallOutcome(doc, call, "decide"),
        3,
        0,
        ...set([
          "if sure {",
          '    unknown "What happens when yes?";',
          "} else {",
          '    unknown "What happens when no?";',
          "}",
        ]),
      ],
      [
        "cancellation",
        addCancellation(doc, {
          ...doc.blocks.find(({ title }) => title === "main"),
          canAddCancellation: true,
        }),
        6,
        1,
        "} on cancel {",
        '    unknown "How are resources settled if cancelled?";',
        "}",
      ],
      [
        "the first of all",
        insertBlock(text, part("none"), repeat),
        7,
        1,
        "flow none() -> Unit {",
        ...set(repeated),
        "}",
      ],
      [
        "in one line",
        insertBlock(text, part("one"), repeat),
        8,
        1,
        `flow one() -> Unit { call ask(); ${repeated.map((one) => one.trim()).join(" ")} }`,
      ],
    ])
      assert.deepEqual(
        found.split(end),
        lines.toSpliced(at, gone, ...put),
        kind,
      );
  }
  // A note never takes in what comes after it.
  for (const [body, by, moved] of [
    ["{ call ask(); return unit; }", [0, 1], "{ return unit; call ask(); }"],
    [
      "{ call ask();\n  return unit; // then\n}",
      [0, 1],
      "{\n  return unit; // then\n  call ask();\n}",
    ],
    [
      "{\n  call ask(); // first\n  return unit; }",
      [1, -1],
      "{\n  return unit;\n  call ask(); // first\n  }",
    ],
    [
      "{ // plan\n  call ask(); return unit;\n}",
      [1, -1],
      "{ // plan\n  return unit;\n  call ask();\n}",
    ],
  ]) {
    const flow = (steps) => `op ask() -> Bool;\nflow main() -> Unit ${steps}\n`,
      [, { sections }] = model(flow(body)).blocks;
    assert.equal(moveBlock(flow(body), sections[0], ...by), flow(moved));
  }
  // Whatever else would lose a step in a note, or make one word of two, is
  // refused.
  for (const [before, put] of [
    ["call ask(); // plan", " call other();"],
    ["let a = b", "c;"],
    ["call ask(); /", "/ call other();"],
  ])
    assert.throws(
      () => putInto(before, { start: before.length, end: before.length, put }),
      /without changing what stands beside it/,
    );
});

test("a new line ends as the one beside it, in a file that has both ways", () => {
  const text =
    'flow a() -> Unit {\r\n  unknown "one";\r\n}\nflow b() -> Unit {\n  unknown "two";\n}\r\n';
  for (const [i, end] of [
    [0, "\r\n"],
    [1, "\n"],
  ]) {
    const { sections } = model(text).blocks[i],
      last = i ? '"two";\n' : '"one";\r\n';
    assert.equal(
      insertBlock(text, sections[0], 'unknown "more";'),
      text.replace(last, `${last}  unknown "more";${end}`),
    );
  }
});

test("incomplete source is shown as incomplete, never as an empty design", () => {
  const broken = model(
    "flow broken() -> Unit { let x = ; }\nrule safe() -> Bool = true;",
  );
  assert.equal(broken.parsed, false);
  assert.equal(broken.blocks.at(-1).title, "safe");
  assert.ok(broken.text.includes("let x = ;"));
});

test("call inputs suggest local compatible names and keep the question until answered", () => {
  const text = `op send(amount: Nat) -> Unit;
flow unrelated(value: Nat) -> Unit { return unit; }
flow main(amount: Nat, message: String) -> Unit { call send(unknown "Choose amount"); }`;
  const doc = model(text);
  const field = doc.blocks[2].sections[0].blocks[0].fields[0];
  assert.equal(field.placeholder, "Choose amount");
  assert.deepEqual(field.suggestions, ["amount"]);
  const answered = replaceBlockField(doc, field, "amount");
  assert.equal(checked(answered.text).holes.size, 0);
  assert.deepEqual(checked(answered.text).diagnostics, []);
  // Clearing the answer restores the explicit question.
  const cleared = replaceBlockField(
    model(answered.text),
    model(answered.text).blocks[2].sections[0].blocks[0].fields[0],
    "   ",
  );
  assert.ok(checked(cleared.text).holes.size > 0);
  assert.equal(
    model(cleared.text).blocks[2].sections[0].blocks[0].fields[0].placeholder,
    "Choose amount",
  );
});

const outcomes =
  "type Error = Busy | Rejected(String); op send(n: Nat) -> Result<Bool, Error>; flow main(n: Nat) -> Result<Bool, Error> { call send(n) as outcome; }";
const callOf = (doc) =>
  doc.blocks.find((b) => b.title === "main").sections[0].blocks[0];

test("call outcome actions write real handlers, returns and decisions, and refuse what does not fit", () => {
  const doc = model(outcomes);
  const call = callOf(doc);
  assert.deepEqual(
    call.callResult.outcomes.map((o) => o.tag),
    ["Ok", "Busy", "Rejected"],
  );
  const handled = appendCallOutcome(doc, call, "handle");
  const match = parse(file, handled).declarations.find((d) => d.name === "main")
    .body[1];
  assert.deepEqual(
    match.arms.map((arm) => arm.tag),
    ["Ok", "Busy", "Rejected"],
  );
  assert.ok(match.arms.every((arm) => arm.body[0].kind === "unknown"));
  const report = analyseFile(file, () => {}, {
    buffers: { [file]: handled },
  }).report;
  assert.ok(report.results.some((r) => r.completion !== "complete"));
  assert.throws(
    () => appendCallOutcome(model(handled), callOf(model(handled)), "handle"),
    /already/,
  );
  assert.deepEqual(errors(appendCallOutcome(doc, call, "return")), []);
  const unit = model(
    outcomes.replace("(n: Nat) -> Result<Bool, Error> {", "(n: Nat) -> Unit {"),
  );
  assert.equal(callOf(unit).callResult.canReturn, false);
  assert.throws(
    () => appendCallOutcome(unit, callOf(unit), "return"),
    /does not match/,
  );

  const yesNo =
    "op allowed() -> Bool; flow main() -> Unit { call allowed() as answer; return unit; }";
  const decided = parse(
    file,
    appendCallOutcome(model(yesNo), callOf(model(yesNo)), "decide"),
  ).declarations[1].body;
  assert.equal(decided[1].kind, "if");
  assert.equal(decided[1].yes[0].kind, "unknown");
  assert.equal(decided[2].kind, "return");
  const nat = model(yesNo.replace("-> Bool", "-> Nat"));
  assert.throws(() => appendCallOutcome(nat, callOf(nat), "decide"), /yes\/no/);

  const many = Array.from({ length: 41 }, (_, i) => `Case${i}`).join(" | ");
  const large = model(
    `type Cases = ${many}; op choose() -> Cases; flow main() -> Unit { call choose() as answer; }`,
  );
  assert.equal(callOf(large).callResult.outcomeCount, 41);
  assert.throws(
    () => appendCallOutcome(large, callOf(large), "handle"),
    /cannot be expanded/,
  );
});

test("a call snippet in a returning flow leaves explicit result questions", () => {
  const nat = { kind: "nat", label: "Nat" };
  const operation = {
    name: "fetch",
    kind: "op",
    callable: {
      parameters: [],
      result: {
        kind: "tagged",
        label: "Result",
        variants: [
          { tag: "Ok", payload: nat },
          { tag: "Unavailable", payload: null },
        ],
      },
    },
  };
  const snippet = callableSnippet(operation, {
    callable: { result: nat },
  }).replace(/\$\{([^}]+)\}/g, "$1");
  assert.equal((snippet.match(/return unknown/g) || []).length, 2);
  const text = `type Errors = Unavailable;\nop fetch() -> Result<Nat, Errors>;\nflow run() -> Nat {\n${snippet}\n}`;
  assert.deepEqual(errors(text), []);
  const unit = callableSnippet(operation, {
    callable: { result: { kind: "unit", label: "Unit" } },
  });
  assert.doesNotMatch(unit, /return unknown/);
});
