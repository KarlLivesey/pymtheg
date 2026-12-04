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
import {
  appendCallOutcome,
  applyBlockEdit,
  blockDocumentSchema,
  insertBlock,
  moveBlock,
  replaceBlockField,
} from "../dist/studio/block-document.js";
import { callableSnippet } from "../dist/studio/completion.js";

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
