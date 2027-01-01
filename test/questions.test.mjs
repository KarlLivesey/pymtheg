// SPDX-License-Identifier: MIT
// Questions between people and agents: asking and answering, why something is
// as it is, and what other worktrees, agents and drafts have to do with it.
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { describe, test as nodeTest } from "node:test";
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { crc32, deflateSync } from "node:zlib";
import { listCodeLinks } from "../dist/architecture/code-links-list.js";
import { createCodeLink } from "../dist/architecture/code-links.js";
import {
  changePlanVersion,
  planItemDetail,
} from "../dist/architecture/plan-versions-store.js";
import { planShownStates } from "../dist/architecture/plan-shown-state.js";
import {
  askSchema,
  conversation,
  isFor,
} from "../dist/architecture/question.js";
import {
  answerQuestion,
  askQuestion,
  takeAnswers,
  takeBackAnswer,
  withdrawQuestion,
  writeToQuestion,
} from "../dist/architecture/questions-change.js";
import { listQuestions } from "../dist/architecture/questions-list.js";
import { readQuestion } from "../dist/architecture/questions-read.js";
import {
  discardDrafts,
  draftOf,
  shareDraft,
} from "../dist/architecture/questions-drafts.js";
import { connect } from "./fixtures/mcp-graph/client.mjs";
import { startStudio } from "../dist/studio/server.js";
import { whyOf } from "../dist/architecture/questions-why.js";
import { lookedAt } from "../dist/architecture/questions-seen.js";
import {
  sayFeedback,
  takeBackFeedback,
  takeFeedback,
  writeToFeedback,
} from "../dist/architecture/feedback-change.js";
import { readFeedback } from "../dist/architecture/feedback-read.js";
import { newPhoto } from "../dist/architecture/photo-files.js";
import { projectReport } from "../dist/architecture/report.js";
import {
  listReports,
  readReport,
  saidOf,
  writeReport,
} from "../dist/architecture/report-said.js";
import { saidSections } from "../dist/reporting/said-lines.js";
import { sentencesOf } from "../dist/shared/project-sentence.js";
import { keepReadingPoint } from "../dist/architecture/report-point.js";
import { reportLines } from "../dist/reporting/report-lines.js";
import {
  removePhoto,
  takePhotoIntoDesign,
} from "../dist/architecture/photos.js";
import {
  heardFrom,
  newsFor,
  noNews,
} from "../dist/architecture/questions-news.js";
import { tellingNews } from "../dist/mcp/news.js";
import { loosened, together } from "../dist/architecture/question-together.js";
import { otherCheckouts } from "../dist/shared/git-folders.js";
import { planBuildOrder } from "../dist/architecture/plan-next.js";
import { happened } from "../dist/architecture/happened.js";
import {
  copyOf,
  planDefinedTwice,
  project,
  pym,
  writer,
} from "./code-links-fixture.ts";

// Each part works on its own copy of one prepared project, so they run at
// once and none waits for what another has asked.
const cases = [];
const test = (...args) => cases.push(args);

const [sam, pat, claude, codex] = [
  { name: "Sam", is: "person" },
  { name: "Pat", is: "person" },
  { name: "Claude", is: "agent" },
  { name: "Codex", is: "agent" },
];
const offer = {
  title: "Which way?",
  choices: [{ title: "Left", means: "l" }, { title: "Right" }],
  meanwhile: "waits",
  about: [{ of: "record", id: "N8" }],
};
/** A project with a plan to ask about: B is built, N8 and N9 are to do. */
async function asked() {
  const twice = await copyOf("asked", async () => {
    const root = await project(),
      at = { root, writer };
    await planDefinedTwice(root);
    for (const [item, title] of [
      ["N9", "Later"],
      ["N8", "Later still"],
    ])
      await changePlanVersion({
        ...at,
        action: "plan",
        items: [{ item, title }],
      });
    await createCodeLink({ ...at, record: "B", selector: "start" });
    return root;
  });
  const at = { root: twice, writer },
    saves = { ...at, source: "test" };
  return {
    twice,
    at,
    saves,
    ask: (by, ask) => askQuestion({ ...saves, by, ask: askSchema.parse(ask) }),
    answer: (question, by, reply, more = {}) =>
      answerQuestion({ ...saves, question, by, reply, ...more }),
    waits: async () =>
      Object.fromEntries(
        (await planBuildOrder(at)).items.map((i) => [
          i.item,
          i.waitsFor.map((w) => w.item),
        ]),
      ),
    write: async (question, by, words, does) => {
      const done = await writeToQuestion({ ...at, question, by, words, does });
      return done.waitsFor;
    },
    takeBack: (question, by) => takeBackAnswer({ ...saves, question, by }),
    // With the worktrees it may have by then (`checkouts`).
    clean: async () => {
      for (const path of [`${twice}-third`, `${twice}-tree`, twice])
        await rm(path, { recursive: true, force: true });
    },
  };
}
/** The project in Git, with a second worktree (`tree`), and a third one once
 * that is added. */
function checkouts({ twice, saves }) {
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=t", "-c", "user.email=t@t", ...args],
      { cwd: twice, stdio: "pipe" },
    );
  const tree = `${twice}-tree`,
    third = `${twice}-third`;
  const there = { ...saves, root: tree },
    inThird = { ...saves, root: third };
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "all");
  git("worktree", "add", "-q", tree);
  return {
    git,
    tree,
    third,
    name: basename(tree),
    there,
    inThird,
    addThird: () => git("worktree", "add", "-q", third),
    take: async () =>
      (await takeAnswers(there)).map((one) => [one.question, one.answer]),
    answerThere: (question, by, reply) =>
      answerQuestion({ ...inThird, question, by, reply }),
    plans: (item) =>
      changePlanVersion({ ...there, action: "plan", items: [item] }),
  };
}
/** Reads as the callers for an agent do: then what was shown is noted. */
const lookIn = async (input, question) => {
  const shown = [],
    onShown = (one) => shown.push(one);
  await (question
    ? readQuestion({ ...input, question, onShown })
    : listQuestions({ ...input, you: claude, limit: 1, onShown }));
  return (await lookedAt(input, "Claude", shown)).map((one) => [
    one.youSaw,
    one.now,
    one.isTakenBack ?? one.isWithdrawn,
  ]);
};

test("a question is asked, answered, talked about and taken back", async () => {
  const p = await asked();
  try {
    const { twice, at, saves, ask, answer, waits, write, takeBack } = p;
    // All four ways: who asks and who it is for differ alone.
    // A person asks. What an agent tells is no decision until they agree.
    await ask(sam, { title: "How do you plan to store the data?" });
    const told = await answer("Q1", claude, { words: "I plan XYZ" });
    assert.deepEqual(
      [told.waitsFor, told.answer],
      [undefined, { title: "I plan XYZ" }],
    );
    assert.deepEqual((await planItemDetail({ ...at, item: "Q1" })).answeredBy, [
      "plan:Q1",
    ]);
    const agreed = await answer("Q1", sam, { agree: true });
    assert.deepEqual(agreed.answer, {
      title: "I plan XYZ",
      decision: "Q1-answer",
    });
    // An agent hands it back with choices: what is still to do waits, what
    // is built is only connected, and its code asks for no review.
    await ask(sam, { title: "Where do backups go?" });
    const offered = await answer("Q2", claude, {
      words: "XYZ, or one of these?",
      choices: [{ title: "XYZ" }, { title: "ABC" }, { title: "123" }],
      pick: { choice: "a" },
      meanwhile: "waits",
      about: [
        { of: "record", id: "N8" },
        { of: "record", id: "B" },
      ],
    });
    assert.equal(offered.waitsFor, "person");
    assert.deepEqual((await waits()).N8, ["Q2"]);
    assert.deepEqual(
      (await planItemDetail({ ...at, item: "B" })).connections.filter((c) =>
        c.target.startsWith("plan:Q"),
      ),
      [{ direction: "in", kind: "supports", target: "plan:Q2" }],
    );
    const suggested = await answer("Q2", codex, { choice: "b" });
    assert.deepEqual(
      [suggested.isSuggestion, suggested.waitsFor],
      [true, "person"],
    );
    const mine = await listQuestions({ ...at, you: sam });
    assert.deepEqual(
      [mine.waitsForYou, mine.items[0].question, mine.items[0].holdsUp],
      [1, "Q2", 1],
    );
    assert.equal((await listQuestions({ ...at, you: claude })).waitsForYou, 0);
    // Of those it is about, the one that cannot go on waits for Sam alone.
    const waiting = async (you) =>
      (await readQuestion({ ...at, question: "Q2", you })).rests.records.map(
        ({ record, waitsForYou }) => [record, !!waitsForYou],
      );
    for (const [you, isHeld] of [
      [sam, true],
      [claude, false],
    ])
      assert.deepEqual((await waiting(you)).sort(), [
        ["B", false],
        ["N8", isHeld],
      ]);
    await assert.rejects(answer("Q2", sam, { choice: "a" }, { seen: 1 }), {
      code: "conflict",
    });
    const chosen = await answer("Q2", sam, { choice: "b" }, { seen: 2 });
    assert.equal(chosen.answer.title, "ABC");
    assert.deepEqual((await waits()).N8, []);
    const again = await answer("Q2", sam, { choice: "b" }, { seen: 2 });
    assert.deepEqual([again.already, again.revision], [true, chosen.revision]);
    // B is built: another answer is new work, which is said before.
    await assert.rejects(answer("Q2", sam, { choice: "c" }), {
      code: "answer-is-built",
      items: ["B"],
      message: /^B is built already, for “ABC”\. With “123” it may have/,
    });
    const changed = await answer(
      "Q2",
      sam,
      { choice: "c" },
      { evenIfBuilt: true },
    );
    assert.equal(changed.replaced, "ABC");
    // An agent asks unprompted, in one sentence; a person says what to do.
    const cli = async (...args) => {
      const r = await pym(twice, "questions", ...args, "--json");
      return JSON.parse(r.stdout);
    };
    const open = ["ask", "How do you want it?", "--agent", "Claude"];
    assert.equal((await cli(...open, "--about", "N9", "--waits")).holdsUp, 1);
    const said = ["answer", "Q3", "--words", "do xyz", "--by", "Sam"];
    assert.deepEqual((await cli(...said)).answer, {
      title: "do xyz",
      decision: "Q3-answer",
    });
    assert.deepEqual((await waits()).N9, []);
    // Between agents the other one settles it; a person can change it, and
    // then no agent can.
    await ask(claude, { title: "Which port?", for: "Codex" });
    const own = await answer("Q4", claude, { words: "8080" });
    assert.equal(own.isSuggestion, true);
    const other = await answer("Q4", codex, { words: "9090" });
    assert.equal(other.answer.decision, "Q4-answer");
    const person = await answer("Q4", sam, { words: "7070" });
    assert.equal(person.replaced, "9090");
    await answer("Q4", codex, { words: "9090" });
    const port = await readQuestion({ ...at, question: "Q4" });
    assert.deepEqual(
      [port.stands, port.answer.title, port.turnsTotal],
      ["answered", "7070", 4],
    );
    // A question taken back holds nothing up.
    const about = [{ of: "record", id: "N8" }];
    // One about a record holds it up only where it says so.
    const why = await ask(sam, { title: "Why two calls?", about });
    assert.deepEqual([why.holdsUp, (await waits()).N8], [0, []]);
    await ask(claude, { title: "Still needed?", about, meanwhile: "waits" });
    assert.deepEqual((await waits()).N8, ["Q6"]);
    await withdrawQuestion({ ...saves, question: "Q6", by: claude });
    // What came of an answer is counted by kind too.
    const { items } = await listQuestions({ ...at, you: sam });
    assert.deepEqual(items.find((one) => one.question === "Q2").cameOf, [
      { kind: "requirement", state: "planned", count: 1 },
      { kind: "requirement", state: "built", count: 1 },
    ]);
    assert.deepEqual((await waits()).N8, []);
    // What an agent only told is the asker's to agree to, not an agent's.
    await ask(sam, { title: "Storage?" });
    await answer("Q7", claude, { words: "Files" });
    for (const agent of [claude, codex])
      await assert.rejects(answer("Q7", agent, { agree: true }), {
        message: /^This is not for \w+ to decide: it needs a person\./,
      });
    const byAsker = await answer("Q7", sam, { agree: true });
    assert.equal(byAsker.answer.decision, "Q7-answer");
    // A turn is read by those before it: that the one named is an agent,
    // known only later, does not make a suggestion before it an answer.
    await ask(claude, { title: "Which host?", for: "Codex" });
    const byOther = await answer("Q8", sam, { words: "here" });
    const byNamed = await answer("Q8", codex, { words: "there" });
    assert.deepEqual(
      [byOther.isSuggestion, byNamed.isSuggestion, byNamed.answer.title],
      [true, false, "there"],
    );
    // The same call again saves nothing, whatever the order of its fields.
    await ask(claude, offer);
    const twiceAsked = await ask(claude, offer);
    assert.deepEqual([twiceAsked.question, twiceAsked.already], ["Q9", true]);
    const back = {
      choices: [{ title: "Up", means: "u" }, { title: "Down" }],
    };
    await answer("Q9", sam, back);
    assert.equal((await answer("Q9", sam, back)).already, true);
    // Nobody has their own question before them.
    const theirs = async (you) =>
      (await listQuestions({ ...at, you })).items
        .filter((i) => i.waitsForYou)
        .map((i) => i.question);
    assert.deepEqual(await theirs(claude), ["Q9", "Q5"]);
    assert.deepEqual(await theirs(sam), []);
    // Another second line is another decision, where something is built.
    const onB = { about: [{ of: "record", id: "B" }] };
    await ask(claude, { title: "How is it kept?", ...onB });
    const files = { words: "Keep it\nin files" };
    await answer("Q10", sam, files);
    assert.equal((await answer("Q10", sam, files)).already, true);
    await assert.rejects(answer("Q10", sam, { words: "Keep it\nin rows" }), {
      code: "answer-is-built",
      message: /With its new wording it may have to be built again/,
    });
    // The accepted record is what stands, also when it was edited by hand;
    // who said the earlier words did not say these.
    for (const fields of [
      { title: "Keep it apart", note: "In a store" },
      { status: "accepted" },
    ])
      await changePlanVersion({
        ...at,
        action: "plan",
        items: [{ item: "Q10-answer", ...fields }],
      });
    assert.deepEqual((await readQuestion({ ...at, question: "Q10" })).answer, {
      title: "Keep it apart",
      text: "In a store",
      decision: "Q10-answer",
    });
    await assert.rejects(answer("Q10", sam, { agree: true }), {
      message: /^The plan says “Keep it apart” now/,
    });
    // To agree is to say it as well, with what one adds: whoever agrees
    // next agrees to that. The answer to a write is what a read says.
    const toldAsRead = async (question, by, reply) => {
      const { answer: said, replaced } = await answer(question, by, reply);
      const read = (await readQuestion({ ...at, question })).answer;
      assert.deepEqual(
        [said?.title, said?.decision],
        [read?.title, read?.decision],
      );
      return [read?.text, read?.agreedWith, replaced];
    };
    await ask(sam, { title: "Which store?" });
    await toldAsRead("Q11", claude, { words: "Disk" });
    assert.deepEqual(await toldAsRead("Q11", claude, { words: "Cloud" }), [
      "Cloud",
      undefined,
      "Disk",
    ]);
    const inEU = ["Cloud\n\nOnly in the EU", "Claude", undefined];
    const agreeing = { agree: true, words: "Only in the EU" };
    assert.deepEqual(await toldAsRead("Q11", sam, agreeing), inEU);
    assert.equal((await answer("Q11", sam, { agree: true })).already, true);
    assert.deepEqual(await toldAsRead("Q11", pat, { agree: true }), inEU);
    // Set back by hand, it stands no more, whatever is suggested.
    await changePlanVersion({
      ...at,
      action: "plan",
      items: [{ item: "Q11-answer", status: "proposed" }],
    });
    assert.deepEqual(await toldAsRead("Q11", codex, { words: "Tape" }), [
      undefined,
      undefined,
      undefined,
    ]);
    // Whoever it waits for can settle it, whatever was said before: every
    // course of three turns, in all four directions and by name.
    const kinds = [
      ["words", () => ({ words: "so" })],
      ["offer", (n) => ({ choices: [{ id: `c${n}`, title: `C${n}` }] })],
    ];
    const everyone = [sam, pat, claude, codex];
    let courses = 0;
    const check = (asked, turns) => {
      const now = conversation(asked, turns);
      for (const by of now.waitsFor === null ? [] : everyone) {
        if (!isFor(now.waitsFor, by) || by === now.speaker) continue;
        const reply = now.offer
          ? { choice: turns[now.offer - 1].choices[0].id }
          : { words: "this" };
        const next = conversation(asked, [...turns, { by, at: "", ...reply }]);
        assert.equal(
          next.settled?.turn,
          turns.length + 1,
          JSON.stringify([asked, turns, by]),
        );
        courses++;
      }
      if (turns.length === 3) return;
      for (const by of everyone)
        for (const [, make] of kinds)
          check(asked, [...turns, { by, at: "", ...make(turns.length) }]);
    };
    for (const by of [sam, claude])
      for (const whom of ["person", "agent", "Codex", "Pat"])
        check({ by, for: whom }, []);
    assert.ok(courses > 1000);
    // What is typed goes before what the file says.
    await writeFile(join(twice, "ask.json"), '{"title":"Which one?"}');
    const typed = await cli(
      ...["ask", "--file", join(twice, "ask.json"), "--agent", "Claude"],
      ...["--for", "Codex", "--about", "N9", "--waits"],
    );
    assert.deepEqual([typed.waitsFor, typed.holdsUp], ["Codex", 1]);
    // Talk under a question: it settles nothing and saves no plan, but says
    // whose turn it is. Its files are none of the design's text.
    const before = (await planBuildOrder(at)).revision;
    assert.equal(
      await write("Q5", claude, "Which two?", "asks-back"),
      "person",
    );
    assert.equal(await write("Q5", sam, "Reserve and pay"), "agent");
    await assert.rejects(write("Q5", sam, undefined, "resolves"), {
      code: "invalid-input",
    });
    // Under an answer: asking back waits, the decision stands; an agent's
    // resolution is a claim until a person agrees, and writing opens it.
    // Sam decided it, so what an agent asks back is for a person.
    assert.equal(await write("Q4", codex, "TCP?", "asks-back"), "person");
    assert.ok((await theirs(sam)).includes("Q4"));
    // An agent's remark is no reply to it.
    assert.equal(await write("Q4", claude, "I guess so"), "person");
    assert.equal(await write("Q4", sam, "TCP"), undefined);
    assert.equal(await write("Q4", claude, undefined, "resolves"), "person");
    assert.equal(await write("Q4", sam, undefined, "resolves"), undefined);
    const talked = await readQuestion({ ...at, question: "Q4", limit: 2 });
    assert.deepEqual(
      [
        talked.stands,
        talked.answer.title,
        talked.resolved.by,
        talked.resolved.isClaim,
        talked.talk.total,
        talked.talk.nextOffset,
        talked.talk.messages.map((m) => m.does),
      ],
      ["answered", "7070", sam, false, 5, 2, ["resolves", "resolves"]],
    );
    // What a person resolved, an agent's remark leaves so; a person's opens it.
    const isResolved = async () =>
      !!(await readQuestion({ ...at, question: "Q4" })).resolved;
    assert.equal(await write("Q4", codex, "One more thing"), undefined);
    assert.equal(await isResolved(), true);
    assert.equal(await write("Q4", sam, "Which?"), undefined);
    assert.equal(await isResolved(), false);
    const key = talked.asked.key,
      folder = join(twice, ".pymtheg/design/talk", key);
    const inTalk = await readdir(folder);
    assert.equal(inTalk.length, 7);
    // One that cannot be read is said, and hides no other.
    await writeFile(join(folder, inTalk.sort()[0]), "<<<<<<< ours\n");
    const damaged = await readQuestion({ ...at, question: "Q4" });
    assert.deepEqual(
      [damaged.resolved, damaged.talk.messages.length, damaged.talk.unreadable],
      [undefined, 6, 1],
    );
    assert.equal((await planBuildOrder(at)).revision, before);
    // A talk folder that is a link leads nowhere.
    await rm(folder, { recursive: true });
    await symlink(tmpdir(), folder);
    await assert.rejects(write("Q4", sam, "Here?"), /must be a real folder/);
    await rm(folder);
    // One's own last answer can be taken back while nobody has said anything
    // since: what waited waits again, and what stood before stands again.
    const { question: wrong } = await ask(claude, {
      ...offer,
      title: "Which?",
    });
    await answer(wrong, sam, { choice: "a" });
    assert.deepEqual((await waits()).N8, ["Q9"]);
    await assert.rejects(takeBack(wrong, claude), /only Sam can/);
    const reopened = await takeBack(wrong, sam);
    assert.deepEqual(
      [reopened.waitsFor, reopened.answer],
      ["person", undefined],
    );
    assert.deepEqual((await waits()).N8.sort(), [wrong, "Q9"].sort());
    const right = await answer(wrong, sam, { choice: "b" });
    assert.equal(right.answer.decision, wrong + "-answer");
    await answer(wrong, sam, { choice: "a" });
    assert.equal((await takeBack(wrong, sam)).answer.title, "Right");
    await answer(wrong, sam, { choice: "a" });
    await write(wrong, claude, "On it");
    await assert.rejects(takeBack(wrong, sam), /Claude has written/);
    // Under what is built, it is said first, as for another answer; what
    // is built on what the asker went on with stays right.
    const { question: built } = await ask(claude, {
      title: "Kept how long?",
      choices: [{ title: "A week" }, { title: "A year" }],
      pick: { choice: "a" },
      meanwhile: "goes-on",
      ...onB,
    });
    await answer(built, sam, { choice: "a" });
    await takeBack(built, sam);
    await answer(built, sam, { choice: "b" }, { evenIfBuilt: true });
    await assert.rejects(takeBack(built, sam), {
      code: "answer-is-built",
      items: ["B"],
      message: /^B is built already, for “A year”\. With “A week” it may/,
    });
    const undone = await takeBackAnswer({
      ...saves,
      question: built,
      by: sam,
      evenIfBuilt: true,
    });
    assert.deepEqual([undone.waitsFor, undone.answer], ["person", undefined]);
    // Its number and its choices never mean another answer: the turn stays.
    const kept3 = await readQuestion({ ...at, question: built });
    assert.deepEqual(
      [kept3.turnsTotal, kept3.turns[0].takesBack, kept3.turns[1].choice],
      [4, 3, "b"],
    );
    const repeat = { ...saves, question: built, by: sam, seen: 3 };
    assert.equal((await takeBackAnswer(repeat)).already, true);
    await answer(built, sam, { choice: "a" });
    await assert.rejects(takeBackAnswer(repeat), /got another answer/);
    // Nor does an agreement reach past it to what was said before.
    const { question: reread } = await ask(sam, { title: "On what?" });
    await answer(reread, claude, { words: "Files" });
    await answer(reread, claude, { words: "Database" });
    await takeBack(reread, claude);
    await assert.rejects(answer(reread, sam, { agree: true }, { seen: 2 }), {
      code: "conflict",
    });
    // Where the decision was edited, whichever field, before the answer or
    // since, the answer is not taken back; else a second wrong press is.
    const { question: edited } = await ask(claude, { title: "In what?" });
    const edit = (fields) =>
      changePlanVersion({
        ...at,
        action: "plan",
        items: [{ item: edited + "-answer", ...fields }],
      });
    for (const words of ["Files", "Memory"]) {
      await answer(edited, sam, { words });
      await takeBack(edited, sam);
    }
    await answer(edited, sam, { words: "Files" });
    for (const fields of [{ note: "By day" }, { status: "implemented" }]) {
      await edit(fields);
      await assert.rejects(takeBack(edited, sam), /in the plan since this/);
      await answer(edited, sam, { words: "Memory" });
      await assert.rejects(takeBack(edited, sam), /in the plan before this/);
      await answer(edited, sam, { words: "Files" });
    }
    // Another decision has taken its place: that one is not touched.
    await changePlanVersion({
      ...at,
      action: "plan",
      items: [
        {
          item: "shared-store",
          kind: "decision",
          title: "One store",
          status: "accepted",
          connections: [{ kind: "satisfies", to: edited }],
        },
        {
          item: edited + "-answer",
          disconnect: [{ kind: "satisfies", to: edited }],
        },
      ],
    });
    const sharedStore = async () => {
      const d = await planItemDetail({ ...at, item: "shared-store" });
      return [d.title, d.note, d.status, d.connections.length];
    };
    const asSaid = ["One store", "", "accepted", 1];
    assert.deepEqual(await sharedStore(), asSaid);
    await assert.rejects(takeBack(edited, sam), /in the plan since this/);
    assert.deepEqual(await sharedStore(), asSaid);
    // An offer is followed by a better one, and not taken back.
    const { question: turned } = await ask(sam, { title: "Whose?", about });
    const either = { choices: [{ title: "One" }, { title: "Two" }] };
    await answer(turned, claude, either);
    await assert.rejects(takeBack(turned, claude), /Give a better one/);
    // To resolve says something again once there is another answer; and an
    // answer comes after all one can see, also from a clock that is ahead.
    const { asked: when } = await readQuestion({ ...at, question: edited });
    const ahead = new Date(Date.parse(when.at) + 60_000);
    await writeToQuestion({
      ...at,
      question: edited,
      by: claude,
      words: "For how long?",
      does: "asks-back",
      now: ahead,
    });
    await answer(edited, sam, { words: "A year" });
    const inTime = await readQuestion({ ...at, question: edited });
    assert.deepEqual(
      [inTime.stands, inTime.answer.title],
      ["answered", "A year"],
    );
    assert.deepEqual(await sharedStore(), asSaid);
    await write(edited, sam, undefined, "resolves");
    await answer(edited, sam, { words: "A week" });
    await write(edited, sam, undefined, "resolves");
    assert.ok((await readQuestion({ ...at, question: edited })).resolved);
    // Before anybody asks back it says for whom it would wait then: here
    // not for who asked, but for who decided.
    const { question: paid } = await ask(
      { name: "Red", is: "person" },
      { title: "Who pays?", for: "Sam" },
    );
    await answer(paid, sam, { words: "The shop" });
    const you = { name: "Brook", is: "person" };
    const { asksBack } = await readQuestion({ ...at, question: paid, you });
    const waitsAfter = await write(paid, you, "And tax?", "asks-back");
    assert.deepEqual([asksBack, waitsAfter], ["Sam", "Sam"]);
    // Two offers made apart can use the same letters, and an agreement says
    // by number what it agrees to: joined, each still means what it meant.
    const turnAt = (n, by, said) => ({
      at: `2026-01-01T00:00:0${n}.000Z`,
      by,
      ...said,
    });
    const [left, right2] = ["Left", "Right"].map((title) => [
      { id: "a", title },
    ]);
    const first = turnAt(1, claude, { choices: left });
    const apart = (list) =>
      list.map((one) => loosened(one, [{ for: "person" }, ...list]));
    const joined = together(
      { for: "person", by: claude },
      [first, turnAt(4, sam, { choice: "a" })],
      apart([
        turnAt(2, codex, { choices: right2 }),
        turnAt(3, codex, { words: "or both" }),
        turnAt(5, pat, { agrees: 2 }),
        turnAt(6, pat, { choice: "a" }),
      ]),
    );
    assert.deepEqual(
      joined.map(({ choices, choice, agrees, words }) =>
        choices ? choices[0].id : (choice ?? agrees ?? words),
      ),
      ["a", "b", "or both", "a", 3, "b"],
    );
    // What takes an answer back stays beside it, whatever came between.
    const undone2 = together(
      { for: "person", by: claude },
      [turnAt(1, sam, { words: "Up" }), turnAt(4, sam, { takesBack: 1 })],
      apart([turnAt(2, pat, { words: "Down" })]),
    );
    assert.equal(
      conversation({ for: "person", by: claude }, undone2).settled.title,
      "Down",
    );
    const known = [first];
    // One that speaks of what is not there waits.
    const lost = { ...turnAt(9, sam, {}), id: "x", agreesTo: "gone" };
    assert.equal(
      together({ for: "person" }, known, [...apart([first]), lost]),
      known,
    );
    // Where something waits for a decision that is open, what was answered about
    // it is told, and decides nothing.
    await changePlanVersion({
      ...at,
      action: "plan",
      items: [
        { item: "D5", title: "How far do we ride?", kind: "decision" },
        {
          item: "D6",
          title: "Draw the map",
          connections: [{ kind: "depends-on", to: "D5" }],
        },
      ],
    });
    const ride = {
      title: "How far?",
      about: [{ of: "record", id: "D5" }],
      for: "person",
    };
    const { question: far } = await ask(claude, ride);
    const nextOf = async () => {
      const { items } = await planBuildOrder({ ...at, withAnswers: true }),
        [d5, d6] = ["D5", "D6"].map((id) => items.find((i) => i.item === id));
      return [d5?.answered, d6.ready, d6.waitsFor[0]?.answered];
    };
    assert.deepEqual(await nextOf(), [undefined, false, undefined]);
    await answer(far, sam, { words: "Three kilometres" });
    const three = [
      { question: far, title: "How far?", answer: "Three kilometres", by: sam },
    ];
    assert.deepEqual(await nextOf(), [three, false, true]);
    assert.match(
      (await pym(twice, "plan", "next")).stdout,
      /\n +Sam answered “How far\?”: Three kilometres \(Q\d+\)\. A person has to accept D5\.\n[^]*waits for D5 How far do we ride\? \(depends-on; answered, not accepted yet: see D5\)\n/,
    );
    const { status, answered } = await planItemDetail({ ...at, item: "D5" });
    assert.deepEqual([status, answered], ["proposed", three]);
    const client = await connect(twice);
    try {
      const shown = { action: "item", item: "D5" },
        { next } = await client.call("plan_versions", shown);
      assert.match(
        next,
        /ask the person whether it holds, and never accept it/,
      );
    } finally {
      await client.close();
    }
    // It is what the question itself says by now, and nothing where that waits
    // or is set aside.
    const plan = (...items) =>
        changePlanVersion({ ...at, action: "plan", items }),
      decided = `${far}-answer`;
    await plan({ item: decided, title: "Ten kilometres", status: "accepted" });
    await plan({ item: decided, status: "accepted" });
    const ten = { question: far, title: "How far?", answer: "Ten kilometres" };
    assert.deepEqual(await nextOf(), [[ten], false, true]);
    await plan({ item: far });
    for (const item of [decided, far]) {
      await changePlanVersion({ ...at, action: "drop", item });
      assert.deepEqual(await nextOf(), [undefined, false, undefined], item);
      await changePlanVersion({ ...at, action: "replan", item });
      assert.deepEqual(await nextOf(), [[ten], false, true], item);
    }
    await plan({ item: decided, status: "superseded" });
    assert.deepEqual(await nextOf(), [undefined, false, undefined]);
    await plan({ item: "D5", status: "accepted" });
    assert.deepEqual(await nextOf(), [undefined, true, undefined]);
  } finally {
    await p.clean();
  }
});

test("why something is as it is", async () => {
  const p = await asked();
  try {
    const { twice, at, ask, answer, write } = p;
    // Why code is as it is: over its link and what the record is for, to
    // what was decided and said; and where nothing says why, just that.
    const why = (about) => whyOf({ ...at, about });
    const file = join(twice, "ts/why.ts"),
      code =
        "export function begins(at: number) {\n  return at + 1;\n}\nexport const other = 1;\n",
      line = 2;
    await writeFile(file, code);
    await changePlanVersion({
      ...at,
      action: "plan",
      items: [
        { item: "KEPT", title: "It starts by itself", kind: "requirement" },
        {
          item: "BEGINS",
          title: "begins()",
          kind: "function",
          connections: [{ kind: "satisfies", to: "KEPT" }],
        },
      ],
    });
    await createCodeLink({ ...at, record: "BEGINS", selector: "begins" });
    const nothing = await why("begins");
    assert.deepEqual(
      [nothing.is, nothing.reasonsTotal, nothing.undecided],
      ["code", 0, []],
    );
    const { question } = await ask(claude, {
      title: "Who starts it?",
      choices: [
        { title: "A timer", means: "No server." },
        { title: "A daemon", means: "One more thing that runs." },
      ],
      pick: { choice: "a", why: "Enough for now." },
      about: [{ of: "record", id: "KEPT" }],
    });
    const open = await why(`ts/why.ts:${line}`);
    assert.equal(open.reasonsTotal, 0);
    assert.deepEqual(
      open.undecided.map(({ id, waitsFor }) => [id, waitsFor]),
      [[question, "person"]],
    );
    await answer(question, sam, { choice: "b" });
    const { answer: chosen } = await answer(
      question,
      sam,
      { choice: "a" },
      { evenIfBuilt: true },
    );
    await write(question, codex, "On Sundays too?");
    await draftOf({ ...at, question, by: sam, words: "Quillwort" });
    for (const [about, way] of [
      [`ts/why.ts:${line}`, 2],
      ["begins", 2],
      ["BEGINS", 1],
      ["KEPT", 0],
      [question, 0],
      [chosen.decision, 0],
      ["daemon timer", 0],
    ]) {
      const told = await why(about);
      assert.doesNotMatch(JSON.stringify(told), /Quillwort/);
      assert.deepEqual([about, told.reasonsTotal], [about, 1]);
      const [reason] = told.reasons;
      assert.equal(reason.way.length, way, about);
      assert.deepEqual(
        [
          reason.because,
          reason.by.name,
          reason.question,
          reason.pick,
          reason.notTaken,
          reason.before.map((one) => one.title),
          reason.since.map((one) => one.words),
        ],
        [
          "A timer",
          "Sam",
          question,
          { by: "Claude", title: "A timer", why: "Enough for now." },
          [{ title: "A daemon", means: "One more thing that runs." }],
          ["A daemon"],
          ["On Sundays too?"],
        ],
      );
    }
    // Printed, what a choice means and what was said with it are two things.
    const { question: day } = await ask(claude, {
      title: "Which day?",
      choices: [
        { title: "Monday", means: "Before the shop opens." },
        { title: "Friday" },
      ],
    });
    await answer(day, sam, { choice: "a", words: "But not in May" });
    assert.match(
      (await pym(twice, "why", day)).stdout,
      /^ {2}That means: Before the shop opens\.\n {2}Sam: But not in May$/m,
    );
    // A question asked about a line is found where its words are now. Are
    // they gone, it is named and is no reason for another line.
    const text = "return at + 1;";
    const { question: atLine } = await ask(claude, {
      title: "Why this name?",
      about: [{ of: "file", path: "ts/why.ts", line, text }],
    });
    await answer(atLine, sam, { words: "It was there first" });
    await writeFile(file, "// moved\n" + code);
    const [first] = (await why(`ts/why.ts:${line + 1}`)).reasons;
    assert.deepEqual(
      [first.question, first.way],
      [atLine, ["asked about this line"]],
    );
    await writeFile(file, code);
    // Asked about another line of the function it is none; about the
    // function, it is.
    const beside = await why(`ts/why.ts:${line - 1}`);
    assert.deepEqual(
      beside.reasons.map((one) => one.question),
      [question],
    );
    assert.match(beside.notes.join("\n"), /about line 2, also in begins/);
    assert.deepEqual(
      (await why("begins")).reasons.map((one) => one.question),
      [atLine, question],
    );
    // The code has changed: the reason says so itself.
    await writeFile(file, code.replace("at + 1", "at + 2"));
    const changed = await why(`ts/why.ts:${line}`);
    assert.deepEqual(
      changed.reasons.map((one) => one.question),
      [question],
    );
    assert.match(changed.reasons[0].caution, /since it was linked to BEGINS/);
    assert.match(changed.notes.join("\n"), /as it was then/);
    // It is not there any more: no reason for what is there now.
    await writeFile(file, "export const other = 1;\n");
    const gone = await why("ts/why.ts");
    assert.ok(gone.reasons.every((one) => one.question !== question));
    assert.match(gone.notes.join("\n"), /begins, which was linked to BEGINS/);
    await writeFile(file, code);
    // What stands is what the plan shows to stand, whatever has a note.
    const plan = (...items) =>
      changePlanVersion({ ...at, action: "plan", items });
    const decision = (item, status, more = {}) => ({
      item,
      title: `Title of ${item}`,
      kind: "decision",
      status,
      connections: [{ kind: "supports", to: "APART" }],
      ...more,
    });
    await plan(
      { item: "APART", title: "Something apart", kind: "requirement" },
      decision("BARE", "accepted"),
      decision("MAYBE", "proposed", { note: "Perhaps" }),
      decision("WAITS", "accepted", {
        connections: [{ kind: "depends-on", to: "APART" }],
      }),
    );
    const stands = async (about) => {
      const { reasons, fallen } = await why(about);
      return [
        reasons.map((one) => one.decision),
        fallen.map((one) => [one.id, one.state, one.note]),
      ];
    };
    assert.deepEqual(await stands("APART"), [["BARE"], []]);
    assert.deepEqual(await stands("BARE"), [["BARE"], []]);
    const maybe = ["MAYBE", "proposed", "Perhaps"];
    assert.deepEqual(await stands("MAYBE"), [[], [maybe]]);
    await changePlanVersion({ ...at, action: "drop", item: "BARE" });
    const dropped = ["BARE", "dropped", undefined];
    assert.deepEqual(await stands("BARE"), [[], [dropped]]);
    const [none, fell] = await stands("APART");
    assert.deepEqual([none, fell.sort()], [[], [dropped, maybe]]);
    // What the version has put away answers no question either, wherever
    // that is read; another answer does, and the same one made again.
    const settles = (item, title) =>
      decision(item, "accepted", {
        title,
        connections: [{ kind: "satisfies", to: "WAY" }],
      });
    const way = async () => {
      const { answer: read, waitsFor } = await readQuestion({
        ...at,
        question: "WAY",
      });
      const row = (
        await listQuestions({ ...at, you: sam, limit: 500 })
      ).items.find((one) => one.question === "WAY");
      const [reason] = (await why("WAY")).reasons;
      const { answeredBy } = await planItemDetail({ ...at, item: "WAY" });
      assert.deepEqual(
        [row.answer, reason?.because, row.waitsFor],
        [read?.title, read?.title, waitsFor],
      );
      return [read?.title, waitsFor, answeredBy];
    };
    await plan({ item: "WAY", title: "Which way?", kind: "question" });
    await plan(settles("WEST", "West"));
    assert.deepEqual(await way(), ["West", undefined, ["plan:WEST"]]);
    for (const action of ["disable", "drop"]) {
      await changePlanVersion({ ...at, action, item: "WEST" });
      assert.deepEqual(await way(), [undefined, "person", []]);
    }
    await plan(settles("EAST", "East"));
    assert.deepEqual(await way(), ["East", undefined, ["plan:EAST"]]);
    // A decision that is linked itself is the nearest reason, for the line
    // and for the symbol, and for what is part of it.
    await writeFile(
      join(twice, "ts/alone.ts"),
      "export function alone() {\n  return 1;\n}\n",
    );
    await plan(decision("LINKED", "accepted"), {
      item: "INNER",
      title: "A part",
      kind: "requirement",
      parent: "LINKED",
    });
    await createCodeLink({ ...at, record: "LINKED", selector: "alone" });
    for (const about of ["alone", "ts/alone.ts:2", "INNER"])
      assert.deepEqual(await stands(about), [["LINKED"], []], about);
    // What fits several is found when it is asked for as it is listed.
    for (const name of ["one", "two"])
      await writeFile(
        join(twice, `ts/${name}.ts`),
        "export function twin() {\n  return 1;\n}\n",
      );
    for (const [about, is, atLeast] of [
      ["twin", "code", 2],
      ["starts", "record", 2],
    ]) {
      if (is === "record") await ask(claude, { title: "Who starts late?" });
      const { fits, fitsTotal } = await why(about);
      assert.ok(fitsTotal >= atLeast, about);
      for (const { id } of fits) {
        const one = await why(id);
        assert.deepEqual([one.is, one.fits], [is, undefined], id);
        if (is === "code") assert.equal(one.place.symbol, "twin");
      }
    }
    // An agent that tells a person how it is decides nothing; one that was
    // given the choice, or asked by an agent, does.
    const choices = [{ title: "Once" }, { title: "Twice" }];
    for (const [asker, given, by, reply, isTold] of [
      [sam, {}, claude, { words: "No." }, true],
      [sam, { choices }, claude, { choice: "a" }, undefined],
      [codex, {}, claude, { words: "No." }, undefined],
      [claude, { for: "person" }, sam, { words: "No." }, undefined],
    ]) {
      const { question } = await ask(asker, {
        title: "Does it begin twice?",
        for: "agent",
        ...given,
      });
      await answer(question, by, reply);
      const [reason] = (await why(question)).reasons,
        { answer: read } = await readQuestion({ ...at, question });
      assert.deepEqual(
        [reason.by.name, reason.isTold, read.isTold],
        [by.name, isTold, isTold],
      );
    }
    // So under what happened.
    const { answered } = await happened({
      ...at,
      bounds: [new Date(0).toISOString()],
      most: 99,
    });
    assert.deepEqual(
      answered.latest
        .filter(({ isTold }) => isTold)
        .map(({ title, by }) => [title, by]),
      [["Does it begin twice?", claude.name]],
    );
    // Who passes on that somebody agrees says to what: another can have proposed
    // something else since it was read.
    const isDark = { title: "Dark, or light?", for: "person" };
    const { question: shade } = await ask(claude, isDark);
    const suggests = (words) => answer(shade, codex, { words });
    await suggests("Dark");
    const { turnsTotal: seen } = await readQuestion({
      ...at,
      question: shade,
    });
    const client = await connect(twice);
    const passes = (more) =>
      client.call("questions", {
        action: "answer",
        question: shade,
        by: "Claude",
        person: "Sam",
        reply: { agree: true },
        ...more,
      });
    await assert.rejects(passes({}), /To agree, say what you have read: seen/);
    await suggests("Light");
    await assert.rejects(passes({ seen }), /got another answer meanwhile/);
    assert.equal((await passes({ seen: seen + 1 })).answer.title, "Light");
    await client.close();
  } finally {
    await p.clean();
  }
});

test("between worktrees: an answer is given in one and taken in the other", async () => {
  const p = await asked();
  try {
    const { twice, at, saves, answer, write, takeBack } = p;
    const { question: hinge } = await askQuestion({
      ...saves,
      by: claude,
      ask: askSchema.parse({ title: "Which hinge?" }),
    });
    const { tree, name, there, inThird, take, answerThere, plans, addThird } =
      checkouts(p);
    // Answered where it was asked, though Git has brought it here too: it
    // is counted here when it is shown here.
    await answerQuestion({
      ...saves,
      question: hinge,
      by: sam,
      reply: { words: "Brass" },
    });
    const { answer: brass } = await readQuestion({
      ...there,
      question: hinge,
    });
    assert.equal(brass.title, "Brass");
    const { answered: counted } = await happened({
      ...there,
      bounds: [new Date(Date.parse(brass.at) - 1).toISOString()],
      most: 9,
    });
    assert.ok(
      counted.latest.some(
        ({ question, answer }) => question === hinge && answer === "Brass",
      ),
    );
    // The report does not ask for it either, though the plan here has no
    // answer yet.
    await plans({ item: hinge });
    const { report } = await projectReport({ ...there, you: sam });
    assert.deepEqual(
      [report.version.toAnswer, report.version.answeredElsewhere],
      [0, 1],
    );
    // What an agent writes is held against the plan where it works, refused
    // once where that says otherwise, and kept in the main checkout, which is
    // there when the worktree is gone.
    const says = (done, more = {}) =>
      writeReport({
        ...there,
        by: claude,
        said: saidOf({
          sentence: "It starts now.",
          done: [{ words: "It starts", about: done }],
          stuck: [{ words: "The hinge", about: [hinge] }],
        }),
        ...more,
      });
    const refused = await says(["B", "N9", "R404", "ts/app.ts:9999"]);
    assert.deepEqual(
      [refused.kept, refused.doNotFit.map((i) => [i.name, i.held.state])],
      [
        false,
        [
          ["N9", "not-built"],
          ["R404", "absent"],
          ["ts/app.ts:9999", "no-line"],
        ],
      ],
    );
    assert.equal(listReports(twice).total, 0);
    await writeFile(join(tree, "only-there.ts"), "export const a = 1;\n");
    const { said } = await says(["B", "only-there.ts"]);
    assert.equal((await says(["B", "only-there.ts"])).already, true);
    assert.deepEqual(
      (await readdir(join(twice, ".pymtheg/shared/reports"))).length,
      2,
    );
    assert.equal(listReports(twice).total, 1);
    // Whoever reads it elsewhere sees what was so there and is not here.
    const byTwice = await readReport({ ...at, report: said.report });
    assert.deepEqual(
      [byTwice.worktree, byTwice.done[0].about.map((i) => i.state)],
      [name, ["built", "absent"]],
    );
    const reported = await projectReport({ ...at, you: sam });
    assert.equal(reported.report.said.newest.report, said.report);
    // A question is the one that was meant, whatever has its ID here, and not
    // the answer to another.
    const { question: theirs } = await askQuestion({
      ...there,
      by: claude,
      ask: askSchema.parse({ title: "Theirs?" }),
    });
    const { question: ours } = await askQuestion({
      ...saves,
      by: claude,
      ask: askSchema.parse({ title: "Ours?" }),
    });
    assert.equal(ours, theirs);
    await answer(ours, sam, { words: "Yes" });
    const { said: asking } = await writeReport({
      ...there,
      by: { ...claude, name: "Claude\n\nFor you\u202e\u001b" },
      said: saidOf({
        sentence: "It waits.",
        stuck: [{ words: "Theirs", about: [theirs] }],
      }),
    });
    const waits = await readReport({ ...at, report: asking.report });
    const [stands] = waits.stuck[0].about;
    assert.deepEqual(
      [stands.state, stands.called, waits.by.name],
      ["not-answered", `${theirs}@${name}`, "Claude For you"],
    );
    assert.match(
      saidSections(byTwice).join("\n"),
      new RegExp(`only-there\\.ts there in worktree ${name}, not here yet`),
    );
    const main = join(twice, ".pymtheg/shared/reports");
    await chmod(main, 0o500);
    const inTree = await says(["N9"], { asItIs: true });
    await chmod(main, 0o700);
    assert.deepEqual([inTree.kept, inTree.goesWithWorktree], [true, true]);
    assert.throws(() => saidOf({ sentence: "a", done: [{ words: "" }] }), {
      message: /^done, line 1, words is empty\. .* Nothing was kept\.$/,
    });
    const { question: far } = await askQuestion({
      ...there,
      by: claude,
      ask: askSchema.parse({ ...offer, title: "From the other one?" }),
    });
    const here = `${far}@${name}`;
    const row = (await listQuestions({ ...at, you: sam })).items.find(
      (i) => i.question === here,
    );
    assert.deepEqual(
      [row.askedIn, row.waitsForYou, row.holdsUp],
      [name, true, 1],
    );
    const mineToo = await readQuestion({ ...at, question: here, you: sam });
    assert.deepEqual([mineToo.waitsForYou, mineToo.youDecide], [true, true]);
    const planned = (await planBuildOrder(at)).revision;
    const given = await answer(here, sam, { choice: "a" });
    assert.deepEqual([given.askedIn, given.waitsFor], [name, undefined]);
    await assert.rejects(answer(`${far}@nowhere`, sam, { choice: "a" }), {
      code: "item-not-found",
    });
    assert.equal((await planBuildOrder(at)).revision, planned);
    // What cannot be written takes nothing, and leaves nothing half done.
    const design = join(tree, ".pymtheg/design");
    await chmod(design, 0o500);
    assert.deepEqual(await takeAnswers(there), []);
    await chmod(design, 0o700);
    const seenThere = async () =>
      (await readQuestion({ ...there, question: far })).answer;
    assert.equal((await seenThere()).title, "Left");
    assert.deepEqual(await take(), [[far, "Left"]]);
    assert.deepEqual(await take(), []);
    assert.equal((await seenThere()).decision, `${far}-answer`);
    // What is taken back reaches it also after it was taken.
    await takeBack(here, sam);
    assert.deepEqual(await take(), [[far, undefined]]);
    assert.equal(await seenThere(), undefined);
    // Asked back here, it is that one's turn; the message goes into its
    // design, and nothing is left here of what has arrived.
    await write(here, sam, "Since when?", "asks-back");
    const asks = await readQuestion({ ...there, question: far });
    assert.deepEqual(
      [asks.waitsFor, asks.talk.messages[0].words],
      ["agent", "Since when?"],
    );
    await take();
    const kept = join(".pymtheg/design/talk", asks.asked.key);
    assert.equal((await readdir(join(tree, kept))).length, 1);
    await takeAnswers(saves);
    const mine = await readdir(join(twice, ".pymtheg/shared/talk"));
    assert.ok(!mine.includes(asks.asked.key));
    // A folder that only says it is such a worktree sees nothing.
    const copy = `${tree}-copy`;
    await cp(join(tree, ".git"), join(copy, ".git"));
    assert.deepEqual(otherCheckouts(copy), { others: [], unread: [] });
    assert.deepEqual(
      otherCheckouts(twice).others.map((one) => one.name),
      [name],
    );
    await rm(copy, { recursive: true });
    // What each says of others means the same to all, whoever sees what.
    addThird();
    const { question: colour } = await askQuestion({
      ...there,
      by: sam,
      ask: askSchema.parse({ title: "Which colour?" }),
    });
    const shades = (...titles) => ({
      choices: titles.map((title) => ({ title })),
    });
    const shared = join(twice, ".pymtheg/shared/talk"),
      hidden = `${shared}-hidden`;
    const at3 = `${colour}@${name}`;
    await answer(at3, claude, shades("Red", "Yellow"));
    await rename(shared, hidden);
    await answerThere(at3, codex, shades("Blue", "Green"));
    await rename(hidden, shared);
    await write(at3, claude, "I see both");
    await rename(shared, hidden);
    await answerThere(at3, sam, { choice: "a" });
    await rename(hidden, shared);
    assert.deepEqual(await take(), [[colour, "Blue"]]);
    // A look from here says of whoever looks what one there says, and what
    // it offers is not refused then: also when the decision was edited.
    const looks = (you) =>
      Promise.all(
        [
          { ...at, question: at3, you },
          { ...there, question: colour, you },
        ].map(async (input) => {
          const { canTakeBack, youDecide, asksBack, waitsForYou } =
            await readQuestion(input);
          return { canTakeBack, youDecide, asksBack, waitsForYou };
        }),
      );
    const [offered, offeredThere] = await looks(sam);
    assert.deepEqual(offered, offeredThere);
    assert.equal(offered.canTakeBack, true);
    const [others, othersThere] = await looks(claude);
    assert.deepEqual(others, othersThere);
    assert.equal(others.canTakeBack, undefined);
    await changePlanVersion({
      ...there,
      action: "plan",
      items: [{ item: `${colour}-answer`, title: "Navy" }],
    });
    assert.deepEqual(await take(), []);
    const [edited3, editedThere] = await looks(sam);
    assert.deepEqual(edited3, editedThere);
    assert.equal(edited3.canTakeBack, undefined);
    await assert.rejects(takeBack(at3, sam), {
      message: /changed in the plan since this answer/,
    });
    // A decision edited where it was asked stands until another one is
    // made, for all and at any time, also while an answer is not taken.
    const { question: navy } = await askQuestion({
      ...there,
      by: claude,
      ask: askSchema.parse({ title: "Which paint?" }),
    });
    const navy3 = `${navy}@${name}`;
    await answerQuestion({
      ...there,
      question: navy,
      by: sam,
      reply: { words: "Red" },
    });
    for (const fields of [
      { title: "Navy", note: "Navy" },
      { status: "accepted" },
    ])
      await changePlanVersion({
        ...there,
        action: "plan",
        items: [{ item: `${navy}-answer`, ...fields }],
      });
    await take();
    const titles = () =>
      Promise.all(
        [
          { ...there, question: navy },
          { ...inThird, question: navy3 },
        ].map(async (input) => (await readQuestion(input)).answer?.title),
      );
    const purple = await answerThere(navy3, codex, { words: "Purple" });
    assert.deepEqual(
      [purple.isSuggestion, purple.answer.title, purple.replaced],
      [true, "Navy", undefined],
    );
    assert.deepEqual(await titles(), ["Navy", "Navy"]);
    assert.deepEqual(await take(), [[navy, "Navy"]]);
    assert.deepEqual(await titles(), ["Navy", "Navy"]);
    // The one that takes its place cannot be taken back, since what it
    // took the place of is in no answer: before it is taken and after.
    const green = await answerThere(navy3, sam, { words: "Green" });
    assert.equal(green.replaced, "Navy");
    for (const taken of [[], [[navy, "Green"]]]) {
      if (taken.length) assert.deepEqual(await take(), taken);
      assert.deepEqual(await titles(), ["Green", "Green"]);
      // Why says the same in both, and where that is from.
      const [here1] = (await whyOf({ ...there, about: navy })).reasons;
      const [here3] = (await whyOf({ ...inThird, about: navy3 })).reasons;
      assert.deepEqual(
        [here1, here3].map((one) => [one.because, one.askedIn, one.isTold]),
        [
          ["Green", undefined, undefined],
          ["Green", name, undefined],
        ],
      );
      assert.equal(!!here1.notInPlanYet, !taken.length);
      // Asked over MCP it takes nothing into the plan either.
      const client = await connect(tree);
      try {
        const { revision } = await readQuestion({
          ...there,
          question: navy,
        });
        const told = await client.call("questions", {
          action: "why",
          about: navy,
        });
        assert.equal(told.revision, revision);
        assert.equal(!!told.reasons[0].notInPlanYet, !taken.length);
      } finally {
        await client.close();
      }
      for (const [input, question] of [
        [there, navy],
        [inThird, navy3],
      ]) {
        const { canTakeBack } = await readQuestion({
          ...input,
          question,
          you: sam,
        });
        assert.equal(canTakeBack, undefined);
        await assert.rejects(takeBackAnswer({ ...input, question, by: sam }), {
          message: /changed in the plan before this answer/,
        });
      }
    }
    // An answer given before the edit does not undo it: its giver could
    // not know. The plan stands, both are told, and it can be said again.
    let doors = 0;
    for (const edited of [
      async (item) => {
        await plans({ item, title: "Navy", note: "Navy" });
        await plans({ item, status: "accepted" });
      },
      async (item) => {
        const file = join(
          tree,
          ".pymtheg/design/documents/architecture/plan.json",
        );
        const plan = JSON.parse(await readFile(file, "utf8"));
        Object.assign(
          plan.items.find(({ id }) => id === item),
          { title: "Navy", detail: "Navy" },
        );
        await writeFile(file, JSON.stringify(plan, null, 2) + "\n");
      },
    ]) {
      const { question: door } = await askQuestion({
        ...there,
        by: claude,
        ask: askSchema.parse({ title: `Which door, ${doors++}?` }),
      });
      const door3 = `${door}@${name}`,
        both = [
          { ...there, question: door },
          { ...inThird, question: door3 },
        ];
      const says = async (input) => {
        const read = await readQuestion({ ...input, you: sam });
        return [read.answer?.title, read.overruled?.title];
      };
      const { answer: red } = await answerQuestion({
        ...there,
        question: door,
        by: sam,
        reply: { words: "Red" },
      });
      await answerThere(door3, sam, { words: "Green" });
      await edited(red.decision);
      assert.deepEqual(await says(both[0]), ["Navy", "Green"]);
      const [late] = await takeAnswers(there);
      assert.deepEqual(
        [late.answer, late.overruled],
        ["Navy", { title: "Green", by: "Sam" }],
      );
      for (const input of both) {
        assert.deepEqual(await says(input), ["Navy", "Green"]);
        await assert.rejects(takeBackAnswer({ ...input, by: sam }), {
          message: /changed in the plan since this answer/,
        });
      }
      assert.deepEqual(await take(), []);
      // Over the edit it decides, and so does what follows on it.
      const again = await answerThere(door3, sam, { words: "Green" });
      assert.equal(again.replaced, "Navy");
      await answerThere(door3, pat, { words: "Blue" });
      for (const input of both)
        assert.deepEqual(await says(input), ["Blue", undefined]);
      assert.deepEqual(await take(), [[door, "Blue"]]);
      for (const input of both)
        assert.deepEqual(await says(input), ["Blue", undefined]);
    }
    {
      // What is to build next: what looks built in another worktree is ready
      // here all the same, the last of what is, and says where to look first.
      // Nothing is changed there.
      const order = (more = {}) =>
        planBuildOrder({ ...at, withOthers: true, ...more });
      const next = async (item, more) =>
        (await order(more)).items.find((one) => one.item === item);
      const isThere = async (item = "N9") => {
        const { ready, elsewhere } = await next(item);
        assert.equal(ready, true);
        return elsewhere?.map(({ worktree }) => worktree).join();
      };
      const { question: first } = await askQuestion({
        ...there,
        by: claude,
        ask: askSchema.parse({
          title: "Which one?",
          about: [{ of: "record", id: "N9" }],
          meanwhile: "waits",
        }),
      });
      const { ready, askedThere } = await next("N9");
      assert.deepEqual([ready, askedThere], [true, [`${first}@${name}`]]);
      // Of one ID, but made apart: a question there is not about this one.
      for (const [where, title] of [
        [at, "Print the receipt"],
        [there, "Take the payment"],
      ])
        await changePlanVersion({
          ...where,
          action: "plan",
          items: [{ item: "N4", title }],
        });
      await askQuestion({
        ...there,
        by: claude,
        ask: askSchema.parse({
          title: "Which card?",
          about: [{ of: "record", id: "N4" }],
          meanwhile: "waits",
        }),
      });
      assert.equal((await next("N4")).askedThere, undefined);
      await answerQuestion({
        ...there,
        question: first,
        by: sam,
        reply: { words: "Yes" },
      });
      assert.equal((await next("N9")).askedThere, undefined);
      assert.equal(await isThere(), undefined);
      await createCodeLink({ ...there, record: "N9", selector: "start" });
      const storeThere = join(tree, ".pymtheg/shared"),
        linksThere = join(tree, ".pymtheg/design/links");
      const lies = async () => [
        await readdir(storeThere),
        await readdir(linksThere),
        (await stat(join(storeThere, "architecture.sqlite"))).mtimeMs,
      ];
      const before = await lies();
      assert.equal(await isThere(), name);
      // In the whole order all that waits for it goes with it.
      await changePlanVersion({
        ...at,
        action: "plan",
        items: [
          {
            item: "N6",
            title: "After it",
            connections: [{ kind: "depends-on", to: "N9" }],
          },
          { item: "N5", title: "On its own" },
        ],
      });
      assert.deepEqual(
        (await order()).items
          .map(({ item }) => item)
          .filter((item) => ["N5", "N6", "N9"].includes(item)),
        ["N5", "N9", "N6"],
      );
      const list = await order({ readiness: "ready" });
      assert.equal(list.items.at(-1).item, "N9");
      assert.deepEqual(list.elsewhere, {
        count: 1,
        worktrees: [name],
        unread: [],
      });
      assert.deepEqual(await lies(), before);
      assert.equal(
        (await next("N9", { withOthers: false })).elsewhere,
        undefined,
      );
      // Studio says it too, once it is asked to look.
      const studio = await startStudio({ path: twice });
      const remarks = async () => {
        const answer = await fetch(
          new URL("/api/plan-versions/elsewhere", studio.url),
          { headers: { Authorization: "Bearer " + studio.token } },
        );
        return Object.entries(await answer.json()).flatMap(
          ([id, { elsewhere = [] }]) =>
            elsewhere.map(({ worktree }) => [id, worktree]),
        );
      };
      try {
        // A second page asks while the first is answered.
        assert.deepEqual(
          await Promise.all([remarks(), remarks()]),
          Array(2).fill([["N9", name]]),
        );
        // A file that is written over in place changes no folder.
        const [{ link: one }] = (
            await listCodeLinks({ ...there, record: "N9" })
          ).links,
          linked = join(linksThere, `${one.id}.json`),
          was = await readFile(linked, "utf8");
        await writeFile(
          linked,
          was.replace('"removed": false', '"removed": true'),
        );
        assert.deepEqual(await remarks(), []);
        await writeFile(linked, was);
        assert.deepEqual(await remarks(), [["N9", name]]);
        await changePlanVersion({ ...there, action: "drop", item: "N9" });
        assert.deepEqual(await remarks(), []);
        await changePlanVersion({ ...there, action: "replan", item: "N9" });
      } finally {
        await studio.close();
      }
      const told = await projectReport({ ...at, you: sam });
      assert.equal(told.report.version.looksBuilt.count, 1);
      assert.ok(
        told.report.comingNext.items.some(
          ({ record, elsewhere }) => record === "N9" && elsewhere,
        ),
      );
      // Its design files have the say over what was loaded of them: another
      // branch can be there since.
      const [link] = (await listCodeLinks({ ...there, record: "N9" })).links,
        file = join(linksThere, `${link.link.id}.json`),
        said = await readFile(file, "utf8");
      await writeFile(
        file,
        said.replace('"removed": false', '"removed": true'),
      );
      assert.equal(await isThere(), undefined);
      await writeFile(file, said);
      assert.equal(await isThere(), name);
      await changePlanVersion({ ...there, action: "drop", item: "N9" });
      assert.equal(await isThere(), undefined);
      await changePlanVersion({ ...there, action: "replan", item: "N9" });
      // What its parts there build is built there; one that is locked is not
      // waited for.
      await changePlanVersion({
        ...there,
        action: "plan",
        items: [{ item: "N7", title: "Part", parent: "N8" }],
      });
      await createCodeLink({ ...there, record: "N7", selector: "start" });
      assert.equal(await isThere("N8"), name);
      const busy = join(storeThere, "architecture.sqlite"),
        writer = new DatabaseSync(busy);
      // Another than when it was read last: what is known would do else.
      await utimes(busy, new Date(), new Date());
      writer.exec("BEGIN EXCLUSIVE");
      const locked = await order();
      writer.close();
      assert.deepEqual(locked.elsewhere.unread, [name]);
      // One that says something else is another record.
      await changePlanVersion({
        ...at,
        action: "plan",
        items: [{ item: "N9", note: "And more." }],
      });
      assert.equal(await isThere(), undefined);
      await chmod(storeThere, 0o000);
      const closed = await order();
      await chmod(storeThere, 0o700);
      assert.deepEqual(closed.elsewhere.unread, [name]);
    }
  } finally {
    await p.clean();
  }
});

test("an agent is told what stands no more, and what is new", async () => {
  const p = await asked();
  try {
    const made = checkouts(p);
    const { ask, answer, takeBack } = p;
    const { tree, third, name, there, inThird, take, answerThere, addThird } =
      made;
    addThird();
    // This one is before all others on a page.
    await ask(sam, { title: "What comes first?" });
    // An agent that read an answer is told once when it stands no more,
    // and who changes it reads that the agent had seen it.
    const { question: paying } = await askQuestion({
      ...there,
      by: sam,
      ask: askSchema.parse({ title: "How do they pay?" }),
    });
    const paying3 = `${paying}@${name}`;
    const look = (question) => lookIn(inThird, question);
    await answer(paying3, sam, { words: "Card" });
    assert.deepEqual(await look(paying3), []);
    assert.deepEqual((await takeBack(paying3, sam)).seenBy, ["Claude"]);
    assert.deepEqual(await look(), [["Card", undefined, true]]);
    assert.deepEqual(await look(), []);
    await answer(paying3, sam, { words: "Cash" });
    assert.deepEqual(await look(paying3), []);
    const { seenBy } = await answer(paying3, sam, { words: "Cheque" });
    assert.deepEqual(seenBy, ["Claude"]);
    assert.deepEqual(await look(paying3), [["Cash", "Cheque", undefined]]);
    assert.deepEqual(await look(), []);
    // Also after it said something itself; but not of its own change.
    // Another of the same name, in another worktree, is.
    await answer(paying3, sam, { words: "Token" });
    await answer(paying3, claude, { words: "Or both" });
    assert.deepEqual(await look(), [["Cheque", "Token", undefined]]);
    await lookIn(there, paying);
    const tab = await answerThere(
      paying3,
      { ...sam, passedOnBy: "Claude" },
      { words: "Tab" },
    );
    assert.deepEqual(tab.seenBy, ["Claude"]);
    assert.deepEqual(await look(), []);
    assert.deepEqual(await lookIn(there), [["Token", "Tab", undefined]]);
    // It is told also where its note cannot be written: then once more.
    const { key: payingKey } = (
      await readQuestion({ ...inThird, question: paying3 })
    ).asked;
    const notes = join(third, ".pymtheg/shared/talk", payingKey);
    await answer(paying3, sam, { words: "Loan" });
    await chmod(notes, 0o500);
    for (const mode of [0o500, 0o700]) {
      await chmod(notes, mode);
      assert.deepEqual(await look(), [["Tab", "Loan", undefined]]);
    }
    assert.deepEqual(await look(), []);
    // A note that is old counts for nobody.
    const noted = join(
      notes,
      (await readdir(notes)).find((file) => file.endsWith(".seen.json")),
    );
    const note = JSON.parse(await readFile(noted, "utf8"));
    await writeFile(
      noted,
      JSON.stringify({ ...note, at: "2026-01-01T00:00:00.000Z" }),
    );
    await take();
    await lookIn(there, paying);
    assert.deepEqual(await look(), []);
    assert.ok(
      !(await readdir(notes)).some((file) => file.endsWith(".seen.json")),
    );
    // A question can be withdrawn once its answer is taken back.
    const { question: tips } = await askQuestion({
      ...there,
      by: sam,
      ask: askSchema.parse({ title: "Do they tip?" }),
    });
    await answer(`${tips}@${name}`, sam, { words: "Coins" });
    await look(`${tips}@${name}`);
    await takeBack(`${tips}@${name}`, sam);
    await take();
    await withdrawQuestion({ ...there, question: tips, by: sam });
    assert.deepEqual(await look(), [["Coins", undefined, true]]);
    await take();
    // An agent hears what is new beside something else it asked for: once,
    // at most once a minute, and it has not looked by that.
    const { asked: payingAsked } = await readQuestion({
      ...there,
      question: paying,
    });
    let clock = Date.parse(payingAsked.at),
      tick = 0;
    const news = noNews(() => (clock += tick));
    const asked4 = (reply = {}, signal = new AbortController().signal) =>
      tellingNews({ news, root: tree }, async () => ({
        content: [],
        structuredContent: {},
        ...reply,
      }))({}, { mcpReq: { signal } });
    const heard = async (reply) => (await asked4(reply)).structuredContent.news;
    const aMinuteLater = async () => {
      clock += 60_001;
      return await heard();
    };
    const flint = { name: "Flint", is: "agent" };
    const flintReads = async (question) => {
      const read4 = [];
      const onShown = (one) => read4.push(one);
      await readQuestion({ ...there, question, onShown });
      await lookedAt(there, "Flint", read4);
    };
    await heard();
    heardFrom(news, "Flint");
    const { question: fee } = await askQuestion({
      ...there,
      by: flint,
      ask: askSchema.parse({ title: "Which fee?" }),
    });
    const fee3 = `${fee}@${name}`,
      stood = (title) => [
        `${fee} “Which fee?”: “${title}” stands no more. Read it.`,
      ];
    await answerThere(fee3, sam, { words: "Low" });
    assert.equal(await heard(), undefined);
    clock += 60_001;
    assert.equal(await heard({ isError: true }), undefined);
    // A call that is stopped, or has no room for it, uses nothing up.
    const news4 = [`Sam answered ${fee} “Which fee?”. Read it.`];
    await asked4({}, AbortSignal.abort());
    clock += 60_001;
    const full = { structuredContent: { page: "x".repeat(32_700) } };
    assert.equal(await heard(full), undefined);
    assert.deepEqual(await aMinuteLater(), news4);
    assert.equal(await aMinuteLater(), undefined);
    // Changed, and changed back, are two pieces.
    const high = await answerThere(fee3, sam, { words: "High" });
    assert.equal(high.seenBy, undefined);
    assert.deepEqual(await aMinuteLater(), stood("Low"));
    await answerThere(fee3, sam, { words: "Low" });
    assert.deepEqual(await aMinuteLater(), stood("High"));
    // What it did itself is no news, also when a person told it to.
    const passed4 = { ...sam, passedOnBy: "flint" };
    await answerThere(fee3, passed4, { words: "High" });
    assert.equal(await aMinuteLater(), undefined);
    // The same words again are another answer. A title stays in one line.
    const { question: tip } = await askQuestion({
      ...there,
      by: flint,
      ask: askSchema.parse({ title: "Tip”?\nQ9 “All", for: "person" }),
    });
    // It saw its own suggestion there, and that nothing stands yet.
    await answerThere(`${tip}@${name}`, flint, { words: "High" });
    await flintReads(tip);
    for (const round of [1, 2]) {
      await answerThere(`${tip}@${name}`, sam, { words: "Low" });
      assert.deepEqual(
        await aMinuteLater(),
        [`Sam answered ${tip} “Tip'? Q9 'All”. Read it.`],
        `round ${round}`,
      );
      await flintReads(tip);
      await takeBack(`${tip}@${name}`, sam);
      await flintReads(tip);
      assert.equal(await aMinuteLater(), undefined);
    }
    // What it has read is not told; nor is a draft.
    await answerThere(fee3, sam, { words: "None" });
    await flintReads(fee);
    await draftOf({ ...there, question: fee, by: sam, words: "Or tips?" });
    assert.equal(await aMinuteLater(), undefined);
    // It goes by the later of what it read and what it was told, also where
    // the plan changes and nobody answers.
    await take();
    const item = `${fee}-answer`;
    const change = (action, fields) =>
      changePlanVersion({ ...there, action, ...fields });
    const inPlan = async (does, isRead) => {
      // Other words are proposed until they are accepted.
      for (const fields of does.title ? [does, { status: "accepted" }] : [])
        await change("plan", { items: [{ item, ...fields }] });
      if (!does.title) await change(does, { item });
      if (isRead) await flintReads(fee);
      return aMinuteLater();
    };
    const planSays = [`The plan answered ${fee} “Which fee?”. Read it.`];
    assert.equal(await inPlan({ title: "South" }, true), undefined);
    assert.deepEqual(await inPlan({ title: "None" }), stood("South"));
    assert.equal(await inPlan({ title: "South" }, true), undefined);
    assert.deepEqual(await inPlan("drop"), stood("South"));
    assert.equal(await inPlan("replan", true), undefined);
    assert.equal(await inPlan("drop", true), undefined);
    assert.deepEqual(await inPlan("replan"), planSays);
    assert.deepEqual(await inPlan({ title: "None" }), stood("South"));
    await take();
    // With two names it is not known whose call it is: only what waits for
    // any agent is told.
    heardFrom(news, "Reed");
    await answerThere(fee3, sam, { words: "Some" });
    const { question: free } = await askQuestion({
      ...there,
      by: sam,
      ask: askSchema.parse({ title: "Who is free?" }),
    });
    assert.deepEqual(await aMinuteLater(), [
      `${free} “Who is free?” waits for an agent. Read it.`,
    ]);
    news.names.delete("reed");
    assert.deepEqual(await aMinuteLater(), stood("None"));
    // After a long look the next one waits a hundred times as long.
    tick = 1000;
    await aMinuteLater();
    assert.ok(news.nextLook - clock >= 100_000);
    await take();
  } finally {
    await p.clean();
  }
});

test("a draft stays on this machine until a person shares it", async () => {
  const p = await asked();
  try {
    const made = checkouts(p);
    const { git, third, name, there, inThird, addThird } = made;
    addThird();
    // What is said only here stays here, whoever reads it, until a person
    // shares words of their own; then what they name is gone.
    const { question: hours } = await askQuestion({
      ...there,
      by: claude,
      ask: askSchema.parse({ title: "Which hours?" }),
    });
    const hours3 = { ...inThird, question: `${hours}@${name}` };
    const hoursThere = { ...there, question: hours };
    const { draft: mused } = await draftOf({
      ...hoursThere,
      by: sam,
      words: "Mornings, I suppose",
    });
    const drafted = async (you) =>
      (
        await listQuestions({
          ...inThird,
          you,
          limit: 500,
          withDrafts: true,
        })
      ).items.find((i) => i.question === hours3.question).draftForYou;
    assert.deepEqual(
      [await drafted(claude), await drafted(sam)],
      [true, undefined],
    );
    const { draft: hinted } = await draftOf({
      ...hours3,
      by: claude,
      words: "Say why: the light",
    });
    const read2 = await readQuestion({ ...hoursThere, withDrafts: true });
    assert.deepEqual(
      read2.onlyHere.map((one) => [one.id, one.onlyHere, one.worktree]),
      [
        [hinted, true, basename(third)],
        [mused, true, name],
      ],
    );
    assert.deepEqual([read2.waitsFor, read2.talk.total], ["person", 0]);
    assert.ok(!("onlyHere" in (await readQuestion(hoursThere))));
    const files = await readdir(
      join(third, ".pymtheg/shared/talk", read2.asked.key),
    );
    assert.ok(files.some((file) => file.endsWith(".draft.json")));
    assert.doesNotMatch(
      String(git("-C", third, "status", "--short", "-uall")),
      /draft|shared/,
    );
    const share = (by, more = {}) =>
      shareDraft({
        ...hoursThere,
        by,
        as: "remark",
        words: "Mornings, for the light",
        drafts: [hinted],
        ...more,
      });
    await assert.rejects(share(claude), {
      message: /Only a person shares/,
    });
    await assert.rejects(share({ ...sam, passedOnBy: "Claude" }), {
      message: /Only a person shares/,
    });
    await assert.rejects(
      discardDrafts({ ...hoursThere, by: claude, drafts: [mused] }),
      { message: /only its own/ },
    );
    const drafts3 = join(third, ".pymtheg/shared/talk", read2.asked.key);
    const left3 = async () =>
      (await readQuestion({ ...hoursThere, withDrafts: true })).onlyHere?.map(
        ({ id, wasBeingShared }) => [id, !!wasBeingShared],
      );
    const both3 = [
      [hinted, false],
      [mused, false],
    ];
    // One that cannot be taken away: nothing is said, and the other is
    // where it was. Nor is what is too long to be read again.
    await chmod(drafts3, 0o500);
    await assert.rejects(share(sam, { drafts: [mused, hinted] }), {
      message: /cannot be taken out of .*Nothing was shared/,
    });
    await chmod(drafts3, 0o700);
    const tooLong = "x".repeat(4001);
    await assert.rejects(share(sam, { as: "answer", words: tooLong }), {
      message: /4,000/,
    });
    await assert.rejects(
      answerQuestion({ ...hoursThere, by: sam, reply: { words: tooLong } }),
      { code: "invalid-input" },
    );
    // An answer since one looked is not written over.
    await answerQuestion({
      ...hoursThere,
      by: sam,
      reply: { words: "Noon" },
    });
    await assert.rejects(share(sam, { as: "answer", seen: 0 }), {
      code: "conflict",
    });
    assert.deepEqual(await left3(), both3);
    // A name that fits two takes neither.
    const own3 = (await readdir(drafts3)).find((file) =>
      file.endsWith(".draft.json"),
    );
    const twin3 = join(drafts3, own3.replace(/......\.draft/, "000000.draft"));
    await cp(join(drafts3, own3), twin3);
    await assert.rejects(share(sam), {
      message: /names 2 drafts: Claude, /,
    });
    await rm(twin3);
    // Stopped in between, it is neither a draft nor gone.
    const stopped3 = join(drafts3, own3.replace(".draft.", ".sharing."));
    await rename(join(drafts3, own3), stopped3);
    assert.deepEqual(await left3(), [[hinted, true], both3[1]]);
    await assert.rejects(share(sam), { message: /was being shared/ });
    // Drafted again, it is another that can be shared.
    const { draft: anew } = await draftOf({
      ...hours3,
      by: claude,
      words: "Say why: the light",
    });
    assert.notEqual(anew, hinted);
    assert.deepEqual((await share(sam, { drafts: [anew] })).removed, [anew]);
    await rename(stopped3, join(drafts3, own3));
    assert.deepEqual((await share(sam)).removed, [hinted]);
    await assert.rejects(share(sam), { message: /There is no draft/ });
    assert.deepEqual(
      (await readQuestion(hoursThere)).talk.messages.map((one) => one.words),
      ["Mornings, for the light"],
    );
    // The same words as before another answer are said again.
    const asAnswer = { as: "answer", drafts: [], words: "Mornings" };
    await share(sam, asAnswer);
    await share(sam, { ...asAnswer, words: "Never" });
    const last3 = await share(sam, { ...asAnswer, drafts: [mused] });
    assert.deepEqual(
      [last3.answer.answer.title, last3.answer.turn, last3.removed],
      ["Mornings", 4, [mused]],
    );
    const after3 = await readQuestion({ ...hoursThere, withDrafts: true });
    assert.equal(after3.onlyHere, undefined);
    assert.deepEqual(Object.keys(after3.turns[0]).sort(), [
      "at",
      "by",
      "id",
      "turn",
      "words",
    ]);
  } finally {
    await p.clean();
  }
});

test("what is dropped, brought by Git, or left by a worktree that is gone", async () => {
  const p = await asked();
  try {
    const made = checkouts(p);
    const { twice, at, saves, ask, answer } = p;
    const {
      git,
      tree,
      third,
      name,
      there,
      inThird,
      take,
      answerThere,
      plans,
      addThird,
    } = made;
    addThird();
    // Dropped from the version where it was asked, it is open again, also
    // for the others; answered anew it counts. A question that is dropped
    // waits for nobody.
    const { question: sign } = await askQuestion({
      ...there,
      by: claude,
      ask: askSchema.parse({ title: "Which sign?" }),
    });
    const drop4 = async (item) => {
      await plans({ item });
      await changePlanVersion({ ...there, action: "drop", item });
      await take();
    };
    const signs = () =>
      Promise.all(
        [
          { ...there, question: sign },
          { ...inThird, question: `${sign}@${name}` },
        ].map(async (input) => {
          const read = await readQuestion(input);
          return [read.answer?.title, read.waitsFor, read.stands];
        }),
      );
    const answered4 = await answerQuestion({
      ...there,
      question: sign,
      by: sam,
      reply: { words: "Amber" },
    });
    await drop4(answered4.answer.decision);
    const open4 = [undefined, "person", "waits"];
    assert.deepEqual(await signs(), [open4, open4]);
    await answerThere(`${sign}@${name}`, sam, { words: "Blue" });
    await take();
    const blue = ["Blue", undefined, "answered"];
    assert.deepEqual(await signs(), [blue, blue]);
    // What was dropped stays so, with its reason: taken back, the new
    // answer leaves the question as the plan has it without that.
    const undo = { ...there, question: sign, by: sam };
    const first4 = answered4.answer.decision;
    const states4 = async () => {
      const { states } = await planShownStates(there);
      return [first4, `${first4}-2`].map((id) => states.get(id)?.state);
    };
    assert.deepEqual(await states4(), ["dropped", "accepted"]);
    await answerThere(`${sign}@${name}`, sam, { words: "Blue" });
    await takeBackAnswer({
      ...inThird,
      question: `${sign}@${name}`,
      by: sam,
    });
    assert.deepEqual((await signs())[1], open4);
    await take();
    assert.deepEqual(await signs(), [open4, open4]);
    assert.deepEqual(await states4(), ["dropped", "superseded"]);
    // Of two that are taken together, the first is there again.
    for (const words of ["Green", "Gold"])
      await answerThere(`${sign}@${name}`, sam, { words });
    await take();
    await takeBackAnswer(undo);
    const again4 = ["Green", undefined, "answered"];
    assert.deepEqual(await signs(), [again4, again4]);
    // Nor does it change that to take back what was dropped.
    const { question: place } = await askQuestion({
      ...there,
      by: claude,
      ask: askSchema.parse({ title: "Which side?" }),
    });
    const side = { ...there, question: place, by: sam };
    await answerQuestion({ ...side, reply: { words: "East" } });
    const { answer: west } = await answerQuestion({
      ...side,
      reply: { words: "West" },
    });
    await drop4(west.decision);
    assert.equal((await takeBackAnswer(side)).answer, undefined);
    assert.equal(
      (await planShownStates(there)).states.get(west.decision).state,
      "dropped",
    );
    // Dropped is not withdrawn: it can still be, and then stays away.
    await drop4(sign);
    const away = [undefined, undefined, "set-aside"];
    assert.deepEqual(await signs(), [away, away]);
    await assert.rejects(answerQuestion({ ...undo, reply: { words: "Red" } }), {
      message: /dropped from the open version/,
    });
    const { fallen: told4 } = await whyOf({
      ...inThird,
      about: `${sign}@${name}`,
    });
    assert.deepEqual(
      told4.map(({ state }) => state),
      ["set aside"],
    );
    // Given at once, each is there, with a number of its own; and said
    // again after it was taken, it is known.
    const { question: many } = await askQuestion({
      ...there,
      by: claude,
      ask: askSchema.parse({ title: "Where to?" }),
    });
    const given6 = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((n) =>
        answerThere(
          `${many}@${name}`,
          { name: `P${n}`, is: "person" },
          { words: `W${n}` },
        ),
      ),
    );
    assert.ok(given6.every((one) => one.turn > 0));
    // Published is what is saved. While they are only read with it, those
    // who gave them keep them.
    await writeToQuestion({
      ...there,
      question: many,
      by: claude,
      words: "Thanks",
    });
    const { key: manyKey } = (await readQuestion({ ...there, question: many }))
      .asked;
    const manyFile = join(
      tree,
      ".pymtheg/shared/talk",
      manyKey,
      "question.json",
    );
    const published = async () =>
      JSON.parse(await readFile(manyFile, "utf8")).answers.length;
    assert.equal(await published(), 0);
    await takeAnswers(inThird);
    assert.equal((await take()).length, 1);
    assert.equal(await published(), 6);
    // Saved and not published, because it was stopped: the next look does.
    const before = await readFile(manyFile);
    await answerQuestion({
      ...there,
      question: many,
      by: codex,
      reply: { words: "W7" },
    });
    await writeFile(manyFile, before);
    assert.deepEqual(await take(), []);
    assert.equal(await published(), 7);
    const all6 = await readQuestion({ ...there, question: many });
    assert.equal(all6.turnsTotal, 7);
    const lastOne = all6.turns[0];
    const again6 = await answerThere(`${many}@${name}`, lastOne.by, {
      words: lastOne.words,
    });
    assert.equal(again6.already, true);
    // Git brings the question: it is still that worktree's, and what was
    // answered here before is neither lost nor written into the plan here.
    const { question: brought } = await askQuestion({
      ...there,
      by: sam,
      ask: askSchema.parse({ title: "By which way?" }),
    });
    await answerThere(`${brought}@${name}`, claude, { words: "By sea" });
    git("-C", tree, "add", "-A");
    git("-C", tree, "commit", "-qm", "asked");
    // On another branch that worktree does not have it: it stays, and so
    // does its answer, until the branch is back.
    git("-C", tree, "checkout", "-q", "--detach", "HEAD~1");
    await askQuestion({
      ...there,
      by: sam,
      ask: askSchema.parse({ title: "Asked on another branch?" }),
    });
    assert.deepEqual(await take(), []);
    const meanwhile = await readQuestion({
      ...inThird,
      question: `${brought}@${name}`,
    });
    assert.equal(meanwhile.answer.title, "By sea");
    git("-C", tree, "clean", "-qfd", ".pymtheg/design");
    git("-C", tree, "checkout", "-qf", name);
    git("-C", third, "merge", "-q", "--ff-only", name);
    const read3 = () => readQuestion({ ...inThird, question: brought });
    assert.equal((await read3()).answer.title, "By sea");
    const revision3 = (await read3()).revision;
    await take();
    assert.equal(
      (await answerThere(brought, sam, { agree: true })).askedIn,
      name,
    );
    assert.equal((await read3()).revision, revision3);
    assert.deepEqual(await take(), [[brought, "By sea"]]);
    // An answer that cannot be kept is none.
    const talk3 = join(
      third,
      ".pymtheg/shared/talk",
      (await read3()).asked.key,
    );
    await mkdir(talk3, { recursive: true });
    await chmod(talk3, 0o500);
    await assert.rejects(
      answerThere(brought, sam, { words: "By land" }),
      /could not be kept, and nothing was saved/,
    );
    await chmod(talk3, 0o700);
    // Once the worktree that asked is gone, the plan that has the question
    // takes what was answered beside it.
    await answerThere(brought, sam, { words: "By air" });
    git("worktree", "remove", "--force", tree);
    assert.deepEqual(
      (await takeAnswers(inThird)).map((one) => one.answer),
      ["By air"],
    );
    assert.ok((await read3()).answer.decision);
    // Without a plan of its own, a worktree sees the questions as well.
    const { question: plain } = await ask(claude, {
      title: "Seen by all?",
    });
    await rm(join(third, ".pymtheg"), { recursive: true });
    const bareList = await listQuestions({ ...inThird, you: sam });
    assert.ok(bareList.items.some((i) => i.question === `${plain}@main`));
    // Nor does it have an ignore file: what is only here, a draft or what
    // an agent has seen, is out of Git's sight all the same. And no answer
    // but that of read, which was asked for it, has a word of the draft.
    // Also where an ignore file that says less is there already.
    const shared3 = join(third, ".pymtheg/shared");
    await mkdir(shared3, { recursive: true });
    await writeFile(join(shared3, ".gitignore"), "*.db\n");
    const plain3 = { ...inThird, question: `${plain}@main` };
    const { draft: secret } = await draftOf({
      ...plain3,
      by: sam,
      words: "Quillwort, but do not tell",
    });
    await answer(plain, sam, { words: "Ferns" });
    await lookIn(inThird, plain3.question);
    const unseen = async () => {
      const seenByGit = String(
        git("-C", third, "ls-files", "-co", "--exclude-standard", ".pymtheg"),
      );
      assert.doesNotMatch(seenByGit, /\.pymtheg\/shared\/talk/);
      for (const [at, ...args] of [
        [twice, "questions", "--json"],
        [twice, "questions", "--agent", "Claude", "--json"],
        [twice, "plan", "status", "--all", "--json"],
        [twice, "plan", "item", plain, "--json"],
        [twice, "plan", "checkpoints", "--json"],
        [third, "questions", "--json"],
      ]) {
        const said = await pym(at, ...args);
        assert.equal(said.code, 0, said.stderr);
        assert.doesNotMatch(said.stdout + said.stderr, /Quillwort/);
      }
      assert.throws(() => git("grep", "-q", "--untracked", "Quillwort"), {
        status: 1,
      });
    };
    await unseen();
    const readHere = await pym(twice, "questions", "read", plain);
    assert.match(readHere.stdout, /Only here[^]*Quillwort/);
    await shareDraft({
      ...saves,
      question: plain,
      by: sam,
      as: "remark",
      words: "Shade will do",
      drafts: [secret],
    });
    await unseen();
    const readAfter = await pym(twice, "questions", "read", plain);
    assert.doesNotMatch(readAfter.stdout, /Quillwort|Only here/);
    // The first look sets nothing up. What it prints does what it shows,
    // run as it is by a shell, where Git may have another name.
    const pine = "Pine & Sons' own";
    const { draft: signed } = await draftOf({
      ...plain3,
      by: sam,
      words: "It's shady",
    });
    const look3 = await pym(
      third,
      ...["questions", "share", plain3.question, signed, "--answer"],
      ...["--even-if-built", "--by", pine, "--root", third],
    );
    assert.match(look3.stdout, /as Pine & Sons' own, for all/);
    assert.deepEqual(await readdir(join(third, ".pymtheg")), ["shared"]);
    const printed = look3.stdout
      .split("\n")
      .find((one) => one.endsWith(" --yes"));
    assert.match(printed, /--even-if-built/);
    execFileSync("sh", ["-c", printed.replace("pymtheg", '"$NODE" "$CLI"')], {
      cwd: tmpdir(),
      env: {
        ...process.env,
        NODE: process.execPath,
        CLI: join(process.cwd(), "dist/cli/main.js"),
      },
      stdio: "pipe",
    });
    const signedBy = (await readQuestion({ ...at, question: plain })).answer;
    assert.deepEqual([signedBy.title, signedBy.by.name], ["It's shady", pine]);
  } finally {
    await p.clean();
  }
});

test("feedback is open until a person says that it is resolved", async () => {
  const p = await asked();
  try {
    const made = checkouts(p);
    const { at } = p;
    const { tree, addThird, inThird, there } = made;
    addThird();
    const robin = { name: "Robin", is: "person" };
    const say = (by, words, more = {}) =>
      sayFeedback({ ...there, by, words, ...more });
    const write = (feedback, by, words, does) =>
      writeToFeedback({ ...there, question: feedback, by, words, does });
    // Whose turn it is, whoever began: [who, what it does], then for whom it
    // waits, where Sam began it and where Claude did.
    const agent = ["agent", "agent"],
      person = ["person", "person"],
      done = [undefined, undefined];
    const claims = [[claude, "resolves"], person];
    const resolves = [[sam, "resolves"], done];
    const isResolved = new Map();
    for (const [index, course] of [
      [[[claude], ["agent", "person"]]],
      [
        [[claude, "asks-back"], person],
        [[codex], person],
        [[sam], agent],
      ],
      [
        [[claude, "asks-back"], person],
        [[robin], agent],
      ],
      [claims, [[robin, "resolves"], done]],
      [claims, [[sam], agent]],
      [claims, [[codex], agent]],
      [resolves, [[robin, "opens"], agent]],
      [resolves, [[robin], agent]],
      // What a person resolved, an agent opens only by saying so.
      [resolves, [[claude], done], [[claude, "resolves"], done]],
      [resolves, [[claude, "opens"], person]],
      [resolves, [[claude, "asks-back"], person]],
      [resolves, [[{ ...sam, passedOnBy: "Claude" }], agent]],
      [[[robin], ["agent", "agent"]]],
    ].entries())
      for (const [which, by] of [sam, claude].entries()) {
        const begun = await say(by, `Course ${index}`);
        assert.equal(begun.waitsFor, ["agent", "person"][which]);
        for (const [step, [[who, does], waits]] of course.entries()) {
          const told = await write(begun.question, who, `${step}`, does);
          const where = `course ${index}, step ${step}, begun by ${by.name}`;
          assert.equal(told.waitsFor, waits[which], where);
        }
        isResolved.set(begun.question, course.at(-1)[1] === done);
      }
    // Counted is what a person has resolved, once, while it is so; what an
    // agent claims is open.
    const counted = async (more) =>
      (
        await happened({
          ...there,
          bounds: ["2000-01-01T00:00:00.000Z"],
          most: 99,
          ...more,
        })
      ).resolved;
    const all = [...isResolved.keys()],
      [first] = all.filter((one) => isResolved.get(one));
    const matches = async () => {
      const { counts, latest, open } = await counted(),
        over = all.filter((one) => isResolved.get(one));
      assert.deepEqual(latest.map((one) => one.question).sort(), over.sort());
      assert.deepEqual(
        [counts, open.count, open.oldest.question],
        [[over.length], all.length - over.length, all[0]],
      );
      return latest;
    };
    const { at: day } = (await matches()).find((one) => one.question === first);
    await write(first, robin, undefined, "resolves");
    const same = (await matches()).find((one) => one.question === first);
    assert.equal(same.at, day);
    await write(first, robin, "Not yet");
    isResolved.set(first, false);
    await matches();
    const later = "2999-01-01T00:00:00.000Z";
    assert.deepEqual((await counted({ bounds: [later] })).counts, [0]);
    // What cannot be read is in none of the numbers, and is said.
    const lies = join(tree, ".pymtheg/design/talk"),
      [damaged] = (await readdir(lies)).filter((one) =>
        one.startsWith(first.toLowerCase()),
      ),
      start = join(lies, damaged, "start.json"),
      wasThere = await readFile(start);
    await rm(start);
    await writeFile(start, "<<<<<<<");
    const without = await counted();
    assert.deepEqual(
      [without.unreadable, without.open.count],
      [1, [...isResolved.values()].filter((one) => !one).length - 1],
    );
    await writeFile(start, wasThere);
    // A line is found by its words, and never guessed.
    const file = join(tree, "ts/form.ts"),
      form = "export const a = 1;\n\nexport const wide = 120;\n";
    await writeFile(file, form);
    const about = [{ of: "file", path: "ts/form.ts", line: 3 }];
    const { question: wide } = await say(sam, "Too wide\nOn a phone", {
      about,
    });
    assert.match(wide, /^F-[2-9A-HJKMNP-Z]{4,}$/);
    const lineNow = async () => {
      const [{ line, nowAt }] = (
        await readFeedback({ ...there, question: wide.toLowerCase() })
      ).about;
      return line ?? nowAt;
    };
    assert.equal(await lineNow(), 3);
    await writeFile(file, "// moved\n" + form);
    assert.equal(await lineNow(), 4);
    await writeFile(file, form + form);
    assert.deepEqual(await lineNow(), [3, 6]);
    await writeFile(file, "export const a = 1;\n");
    assert.deepEqual(await lineNow(), []);
    for (const [place, message] of [
      [{ of: "record", id: "R99" }, /^There is no record R99\. Nothing was/],
      [{ of: "file", path: "ts/gone.ts" }, /is not in this project/],
      [{ of: "file", path: "../form.ts" }, /is not in this project/],
      [{ of: "file", path: "ts/form.ts", line: 9 }, /has 2 lines/],
      [{ of: "file", path: "ts/form.ts", line: 2 }, /is empty/],
    ])
      await assert.rejects(say(sam, "Where?", { about: [place] }), { message });
    // Two long lines that begin alike are not told apart by that.
    const long = "word ".repeat(120);
    await writeFile(file, `${long}one\n${long}two\n`);
    const { question: paragraph } = await say(sam, "Too long", {
      about: [{ of: "file", path: "ts/form.ts", line: 1 }],
    });
    await writeFile(file, `${long}two\n`);
    const [cut] = (await readFeedback({ ...there, question: paragraph })).about;
    assert.deepEqual([cut.line, cut.nowAt, cut.isCut], [undefined, [1], true]);
    // The plan says what a word names, and not how it looks.
    await made.plans({ item: "R1.1", title: "With a dot" });
    await writeFile(join(tree, "R2.1"), "a file\n");
    const named = async (word) => {
      const { question } = await say(sam, `About ${word}`, { about: [word] });
      const [one] = (await readFeedback({ ...there, question: question }))
        .about;
      return [one.of, one.id ?? one.path, one.wasLine];
    };
    assert.deepEqual(await named("R1.1"), ["record", "R1.1", undefined]);
    assert.deepEqual(await named("plan:R1.1"), ["record", "R1.1", undefined]);
    assert.deepEqual(await named("R2.1:1"), ["file", "R2.1", 1]);
    await assert.rejects(named("plan:R2.1"), { message: /no record R2\.1\./ });
    await assert.rejects(say(sam, "All", { about: Array(51).fill("B") }), {
      message: /50 places at most\. Nothing was said/,
    });
    // What came of it has the state that the plan shows, and where that does
    // not have the record, only its name.
    await made.plans({ item: "EXTRA", title: "Wider" });
    const { question: grown } = await say(sam, "It grows");
    await writeToFeedback({
      ...there,
      question: grown,
      by: claude,
      became: "EXTRA",
    });
    await changePlanVersion({ ...there, action: "drop", item: "EXTRA" });
    for (const [input, became] of [
      [
        there,
        {
          record: "EXTRA",
          kind: "requirement",
          title: "Wider",
          state: "dropped",
        },
      ],
      [at, { record: "EXTRA" }],
    ]) {
      const read = await readFeedback({ ...input, question: grown });
      const { items } = await listQuestions({ ...input, you: sam, limit: 500 });
      const row = items.find((one) => one.question === grown);
      assert.deepEqual([read.became, row.became], [became, became]);
    }
    // From another worktree it is answered there; the one that has it takes
    // that into its design, and nothing is left behind.
    const reply = { ...inThird, question: wide, by: claude, words: "On it" };
    assert.equal((await writeToFeedback(reply)).waitsFor, "agent");
    assert.equal((await writeToFeedback(reply)).already, true);
    const under = async (input) =>
      (await readFeedback({ ...input, question: wide })).talk.messages.map(
        (one) => one.words,
      );
    assert.deepEqual(await under(there), ["On it"]);
    // What is refused brings nothing home.
    const inDesign = async () =>
      (await readdir(join(tree, ".pymtheg/design/talk"), { recursive: true }))
        .length;
    const files = await inDesign();
    const refusal = await pym(
      tree,
      "feedback",
      "take-back",
      wide,
      "--by",
      "Sam",
    );
    assert.match(refusal.stderr, /Claude has written .* Nothing was changed/);
    assert.equal(await inDesign(), files);
    await takeFeedback(there);
    await takeFeedback(inThird);
    for (const input of [there, inThird, at])
      assert.deepEqual(await under(input), ["On it"]);
    const waiting = await readdir(join(inThird.root, ".pymtheg/shared/talk"));
    assert.ok(!waiting.some((one) => one.startsWith("f-")));
    // One's own is taken back while nobody else has written under it.
    await assert.rejects(
      takeBackFeedback({ ...there, question: wide, by: sam }),
      { message: /^Claude has written under .* Nothing was changed\.$/ },
    );
    const { question: slip } = await say(sam, "A slip");
    assert.equal((await say(sam, "A slip")).already, true);
    await takeBackFeedback({ ...there, question: slip, by: sam });
    await assert.rejects(readFeedback({ ...there, question: slip }), {
      code: "item-not-found",
    });
    // A beginning that Git left conflicted is named.
    const talk = join(tree, ".pymtheg/design/talk"),
      [broken] = await readdir(talk),
      begins = join(talk, broken, "start.json"),
      whole = await readFile(begins, "utf8");
    await writeFile(begins, "<<<<<<< ours\n");
    const { unreadable } = await listQuestions({ ...there, you: sam });
    assert.deepEqual(unreadable, [broken]);
    await writeFile(begins, whole);
    // One that cannot be read can be the one that is meant.
    const short = broken.slice(2, 6),
      twin = join(talk, `f-${short}${"2".repeat(12)}`);
    await mkdir(twin);
    await writeFile(join(twin, "start.json"), "<<<<<<< ours\n");
    await assert.rejects(readFeedback({ ...there, question: `F-${short}` }), {
      message: /^F-.* fits 2: .*its start\.json cannot be read/,
    });
    await rm(twin, { recursive: true });
    await askQuestion({
      ...at,
      source: "test",
      by: claude,
      ask: askSchema.parse({ title: "Which clone?" }),
    });
    // In a repository that was never set up, a refusal leaves nothing.
    const fresh = await mkdtemp(join(tmpdir(), "pym-fresh-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: fresh });
      const by = ["--by", "Sam"];
      for (const args of [
        ["feedback", "say", "note", "--about", "missing.ts", ...by],
        ["feedback", "say", "", ...by],
        ["feedback", "write", "F-2345", "note", ...by],
        ["feedback", "take-back", "F-2345", ...by],
        ["questions", "ask", "Which?", ...by, "--agent", "Bot"],
        ["questions", "ask", "Which?", "--by", "x".repeat(121)],
        ["questions", "ask", "Which?", "--about", "R1", ...by],
        ["questions", "answer", "Q1", "--words", "So", ...by],
        ["questions", "withdraw", "Q1", ...by],
      ]) {
        assert.equal((await pym(fresh, ...args)).code, 3, args.join(" "));
        assert.deepEqual(await readdir(fresh), [".git"], args.join(" "));
      }
      assert.equal((await pym(fresh, "feedback", "say", "So", ...by)).code, 0);
      // A clone that has only the design is a project: its records are known,
      // and what is kept beside the design stays out of Git.
      const git = (...args) =>
        String(execFileSync("git", args, { cwd: fresh, stdio: "pipe" }));
      for (const [index, args] of [
        ["feedback", "say", "Here", "--about", "B", ...by],
        ["questions", "ask", "Which?", "--about", "B", ...by],
        ["questions", "write", "Q1", "So", ...by],
        ["questions", "answer", "Q1", "--words", "So", ...by],
        ["questions", "draft", "Q1", "So", ...by],
      ].entries()) {
        await rm(join(fresh, ".pymtheg"), { recursive: true, force: true });
        await cp(
          join(at.root, ".pymtheg/design"),
          join(fresh, ".pymtheg/design"),
          {
            recursive: true,
          },
        );
        const { code, stderr } = await pym(fresh, ...args);
        assert.equal(code, 0, stderr);
        assert.doesNotMatch(git("add", "-n", "-A"), /shared|local|lock/, index);
      }
    } finally {
      await rm(fresh, { recursive: true, force: true });
    }
    // The commands say it in words, and the plan is the same as before.
    const before = (await planBuildOrder(there)).revision;
    const typed = async (...args) => {
      const { code, stdout, stderr } = await pym(tree, "feedback", ...args);
      return [code, stdout + (stderr ?? "")];
    };
    const [, told] = await typed(
      ...["say", "It jumps", "--about", "B", "--agent", "Claude"],
    );
    const [, jumps] = /^Said: (F-\w+)\. It waits for a person\./.exec(told);
    assert.match(
      (await typed("--by", "Sam"))[1],
      new RegExp(`^\\d+ for you\n(.*\n)*  ${jumps}  It jumps\n.* · B B\n`),
    );
    assert.deepEqual(await typed("resolve", jumps, "--by", "Sam"), [
      0,
      `${jumps} is resolved.\n`,
    ]);
    // IDs are made by chance: one that is there can be close to it, and is named.
    const [notThere, words] = await typed("reopen", slip, "--by", "Sam");
    assert.deepEqual(
      [notThere, words.replace(/ Close to it: .*/, "")],
      [3, `There is no feedback ${slip}.\n`],
    );
    assert.equal((await planBuildOrder(there)).revision, before);
    assert.ok((await listQuestions({ ...at, you: sam })).resolved > 0);
  } finally {
    await p.clean();
  }
});

test("what waits for whom is one list, of questions and of feedback", async () => {
  const p = await asked();
  try {
    const { twice, at, ask, answer } = p;
    const flint = { name: "Flint", is: "agent" };
    const say = async (by, words) =>
      (await sayFeedback({ ...at, by, words })).question;
    const under = (question, by, does, more = {}) =>
      writeToFeedback({ ...at, question, by, does, ...more });
    const seenBy = async (you, only) => {
      const list = await listQuestions({ ...at, you, only, withYours: true });
      const { waitsForYou, waitsForOthers, answered, resolved } = list;
      assert.equal(list.yours.length, waitsForYou);
      return [
        [waitsForYou, waitsForOthers, answered, resolved],
        ...list.items.map(({ kind, question }) => `${kind} ${question}`),
      ];
    };
    assert.deepEqual(await seenBy(sam), [[0, 0, 0, 0]]);
    // What holds work up is first, then the oldest, whichever it is; what is
    // over is last.
    const cut = await say(sam, "It is cut off"),
      jumps = await say(sam, "It jumps");
    await ask(claude, { ...offer, title: "Which way?" });
    await ask(claude, { title: "Which day?" });
    await under(cut, claude, "asks-back", { words: "Where?" });
    const [one, two, three, four] = [
      "question Q1",
      `feedback ${cut}`,
      "question Q2",
      `feedback ${jumps}`,
    ];
    assert.deepEqual(await seenBy(sam), [[3, 1, 0, 0], one, two, three, four]);
    assert.deepEqual(await seenBy(sam, "questions"), [
      [2, 0, 0, 0],
      one,
      three,
    ]);
    assert.deepEqual((await seenBy(flint)).slice(0, 2), [[1, 3, 0, 0], four]);
    // An agent hears of it by the rule for questions: not of its own words,
    // and again once a person has opened it.
    let clock = 0;
    const news = noNews(() => clock);
    heardFrom(news, "Flint");
    const heard = async () => {
      clock += 60_001;
      const { lines, markTold } = await newsFor(news, at);
      markTold();
      return lines;
    };
    const waiting = [`${jumps} “It jumps” waits for an agent. Read it.`];
    assert.deepEqual(await heard(), waiting);
    assert.deepEqual(await heard(), []);
    await under(jumps, flint, undefined, { words: "On it" });
    assert.deepEqual(await heard(), []);
    await answer("Q2", sam, { words: "Monday" });
    await under(jumps, sam, "resolves");
    assert.deepEqual(await heard(), []);
    assert.deepEqual(await seenBy(sam), [[2, 0, 1, 1], one, two, three, four]);
    await under(jumps, sam, "opens");
    assert.deepEqual(await heard(), waiting);
    // Over MCP it is the same tool.
    const client = await connect(twice);
    try {
      const call = (action, more) =>
        client.call("questions", { action, by: "Flint", ...more });
      const listed = await call("list");
      assert.deepEqual(
        [listed.waitsForYou, listed.items[0].kind, listed.items[0].question],
        [1, "feedback", jumps],
      );
      // What an agent passes on is what the person would read.
      const passed = await client.call("plan_versions", { action: "report" });
      assert.ok(passed.text.startsWith(`${passed.sentence}\n\nFor you\n  Q1 `));
      assert.match(passed.next, /pass text on as it is/);
      const claim = {
        action: "write-report",
        by: "Flint",
        sentence: "It starts now.",
        done: [{ words: "It starts", about: ["N9"] }],
      };
      const told = await client.call("plan_versions", claim);
      assert.deepEqual([told.kept, told.doNotFit[0].about], [false, "N9"]);
      const kept = await client.call("plan_versions", {
        ...claim,
        done: [{ words: "It starts", about: ["B"] }],
      });
      assert.match(kept.text, /Done, says Flint\n *It starts\n *B built/);
      const became = await call("resolve", { question: jumps, became: "B" });
      assert.deepEqual(
        [became.resolved.by, became.resolved.isClaim],
        [flint, true],
      );
      const read = await call("read", { question: jumps });
      assert.deepEqual(
        [read.kind, read.waitsFor, read.became, read.talk.total],
        [
          "feedback",
          "person",
          { record: "B", kind: "requirement", title: "B", state: "built" },
          4,
        ],
      );
      const slow = await call("say", {
        words: "It is slow",
        about: [{ of: "record", id: "B" }],
      });
      assert.equal(slow.waitsFor, "person");
      await call("take-back", { question: slow.question });
      const refused = async (action, more) =>
        (await client.raw("questions", { action, by: "Flint", ...more })).body
          .error.message;
      const words = "So";
      assert.match(
        await refused("answer", { question: jumps, reply: { words } }),
        /is feedback: it has no answer\. Write under it, or say that it is/,
      );
      assert.match(
        await refused("write", { question: jumps, words, became: "R99" }),
        /^There is no record R99\. Nothing was written\./,
      );
      assert.match(
        await refused("write", { question: "Q1", words, became: "B" }),
        /^Q1 is no feedback: .* Nothing was written\./,
      );
    } finally {
      await client.close();
    }
    // Studio's page asks for feedback, or gets the questions alone.
    const app = await startStudio({ path: twice });
    try {
      const studio = async (path, data) => {
        const response = await fetch(
          new URL("/api/questions" + path, app.url),
          {
            method: data ? "POST" : "GET",
            headers: {
              Authorization: "Bearer " + app.token,
              ...(data ? { "Content-Type": "application/json" } : {}),
            },
            ...(data ? { body: JSON.stringify({ by: "Sam", ...data }) } : {}),
          },
        );
        assert.equal(response.status, 200, path);
        return response.json();
      };
      const kinds = async (path) =>
        (await studio(path)).items.map((item) => item.question);
      assert.deepEqual(await kinds("?by=Sam"), ["Q1", "Q2"]);
      assert.deepEqual(await kinds("?by=Sam&feedback=1"), [
        "Q1",
        cut,
        jumps,
        "Q2",
      ]);
      // What was said about one place alone, of a file with its lines.
      await writeFile(join(twice, "here.ts"), "one\ntwo\n");
      const ofBoth = (
        await studio("/say", {
          words: "Two is late",
          about: [
            { of: "file", path: "here.ts", line: 2 },
            { of: "record", id: "B" },
          ],
        })
      ).saved.question;
      const saidOf = (place, more = "") =>
        studio(`/said?by=Sam&${place}${more}`);
      const [there] = (await saidOf("file=here.ts")).items;
      assert.deepEqual(
        [there.question, there.places, there.about],
        [
          ofBoth,
          [{ path: "here.ts", wasLine: 2, text: "two", line: 2 }],
          undefined,
        ],
      );
      assert.deepEqual(await saidOf("record=A"), {
        open: 0,
        resolved: 0,
        items: [],
        you: null,
        readAs: "Sam",
      });
      // What waits for whoever looks is first; what is resolved only counts,
      // unless it is asked for.
      const aboutB = (by, words) =>
        sayFeedback({ ...at, by, words, about: [{ of: "record", id: "B" }] });
      const { question: dark } = await aboutB(sam, "Too dark");
      await under(dark, sam, "resolves");
      const { question: mine } = await aboutB(flint, "Too bright");
      const ofB = await saidOf("record=B");
      assert.deepEqual(
        [ofB.open, ofB.resolved, ofB.items.map((one) => one.question)],
        [2, 1, [mine, ofBoth]],
      );
      assert.deepEqual(
        (await saidOf("record=B", "&resolved=1")).items.at(-1).question,
        dark,
      );
      // Of what waits for one it says which records that is about.
      const { yours } = await studio("?by=Sam&feedback=1");
      assert.deepEqual(yours.find((one) => one.question === mine).records, [
        "B",
      ]);
      // Another thread in place of one as old as it is seen to be another,
      // though there are as many and the last word is the same.
      const markWith = async (words) => {
        const now = new Date("2026-01-02T03:04:05Z"),
          { question } = await sayFeedback({ ...at, by: flint, words, now }),
          { saidMark } = await studio("?by=Sam&feedback=1");
        await takeBackFeedback({ ...at, question, by: flint });
        return saidMark;
      };
      assert.notEqual(await markWith("One"), await markWith("Another"));
      // It is said of the record, whatever ID that has by now, short or long.
      const renamed = "checkout-validation",
        plan = (...items) =>
          changePlanVersion({ ...at, action: "plan", items });
      await plan({ item: "V1", title: "Check it" });
      const early = (
        await sayFeedback({
          ...at,
          by: flint,
          words: "Too late",
          about: [{ of: "record", id: "V1" }],
        })
      ).question;
      await under(early, flint, undefined, { words: "Done", became: "V1" });
      const openOf = async (record) => (await saidOf(`record=${record}`)).open;
      const says = async () => {
        const waits = (await studio("?by=Sam&feedback=1")).yours;
        const { about, became } = await studio(`/one?question=${early}`);
        return [
          waits.find((one) => one.question === early).records,
          about.map(({ id }) => id),
          became.record,
        ];
      };
      await plan({ item: renamed, renameFrom: "V1" });
      assert.equal(await openOf(renamed), 1);
      assert.deepEqual(await says(), [[renamed], [renamed], renamed]);
      // An ID that another record has now is that one's.
      await plan({ item: "V1", title: "A new one" });
      assert.deepEqual([await openOf(renamed), await openOf("V1")], [0, 1]);
      assert.deepEqual(await says(), [["V1"], ["V1"], "V1"]);
      for (const [question, by] of [
        [early, flint],
        [mine, flint],
        [dark, sam],
        [ofBoth, sam],
      ])
        await takeBackFeedback({ ...at, question, by });
      const nowhere = [{ of: "file", path: "gone.ts" }];
      const slip = await studio("/say", { words: "Here", about: nowhere });
      assert.equal(slip.refused, "invalid-input");
      const { saved } = await studio("/say", { words: "Too small" });
      const { question } = saved;
      const page = await studio(`/one?by=Sam&question=${question}`);
      assert.deepEqual(
        [page.words, page.stands, page.canTakeBack, page.readAs],
        ["Too small", "waits", true, "Sam"],
      );
      const page2 = `/one?by=Sam&question=${jumps}&limit=1&talkOffset=`;
      const [first, next] = [await studio(page2 + 0), await studio(page2 + 1)];
      assert.equal(first.talk.nextOffset, 1);
      assert.notDeepEqual(first.talk.messages, next.talk.messages);
      const over = { question, does: "resolves", became: "N8" };
      assert.equal((await studio("/write", over)).saved.waitsFor, undefined);
      const { refused } = await studio("/answer", {
        question,
        seen: 0,
        reply: { words: "So" },
      });
      assert.equal(refused, "invalid-input");
      const back = await studio("/take-back", { question });
      assert.equal(back.saved.question, question);
    } finally {
      await app.close();
    }
    // On the command line it is read and written under from either list.
    const typed = async (...args) => (await pym(twice, ...args)).stdout;
    assert.match(
      await typed("questions", "read", cut, "--by", "Sam"),
      /^F-\w+ {2}It is cut off\n.* · waits for a person\n/,
    );
    assert.match(
      await typed("questions", "--by", "Sam"),
      new RegExp(`^3 for you\n(.*\n)*  ${jumps}  .*\n.* · became B B, built\n`),
    );
    // The report counts what waits as the list does, says how to answer, and
    // has no question among what can be started.
    const on = (day) => new Date(`2999-01-${day}T12:00:00.000Z`);
    const report = async (day, more = {}) => {
      const told = await projectReport({
        ...at,
        you: sam,
        now: on(day),
        ...more,
      });
      return { ...told, lines: reportLines(told.report, on(day)) };
    };
    const list = await listQuestions({ ...at, you: sam }),
      { holdsUp } = list.items[0];
    const { report: told, lines, point } = await report("10");
    assert.match(
      told.sentence,
      new RegExp(
        ` (${holdsUp}|\\w+) records? .*waits? for one answer from you`,
      ),
    );
    assert.deepEqual(
      [told.forYou.total, told.forYou.items[0].holdsUp],
      [list.waitsForYou, holdsUp],
    );
    assert.ok(lines.includes("  Read and answer: pymtheg questions read Q1"));
    assert.ok(!told.comingNext.items.some((i) => /^Q/.test(i.record)));
    // It looks back to the last reading, and that moves on only when something
    // happened since; what came late, with an older day, is said.
    const resolvedOn = async (day) => {
      const now = on(day);
      const { question } = await sayFeedback({
        ...at,
        by: sam,
        now,
        words: `Of the ${day}`,
      });
      await writeToFeedback({
        ...at,
        question,
        by: sam,
        does: "resolves",
        now,
      });
      return question;
    };
    const looked = async (day) => {
      const { report: one, point } = await report(day);
      keepReadingPoint(twice, sam.name, point);
      const { since, happened } = one;
      return [
        since.at.slice(8, 10),
        since.nothingSince?.slice(8, 10),
        since.late?.count,
        happened.resolved.latest.map((one) => one.question),
      ];
    };
    assert.equal(point.wasRead, false);
    keepReadingPoint(twice, sam.name, point);
    const eleventh = await resolvedOn("11");
    assert.deepEqual(await looked("12"), [
      "10",
      undefined,
      undefined,
      [eleventh],
    ]);
    assert.deepEqual(await looked("13"), ["10", "12", undefined, [eleventh]]);
    // Asked from a day or a version, no point is given to keep.
    const { report: fromDay, point: none } = await report("13", {
      since: "2999-01-01",
    });
    assert.deepEqual([none, fromDay.happened.resolved.count], [undefined, 1]);
    await resolvedOn("09");
    assert.deepEqual(await looked("14"), ["13", undefined, 1, []]);
    const { late } = (await report("15")).report.since;
    assert.deepEqual(await looked("15"), ["13", "14", 1, []]);
    // Read again days later, it still leads to them.
    assert.deepEqual((await report("20")).report.since.late, late);
    // What has a day to come is told when that has come, and once.
    const ahead = await resolvedOn("22");
    assert.deepEqual(await looked("21"), ["13", "15", 1, []]);
    assert.deepEqual(await looked("23"), ["21", undefined, undefined, [ahead]]);
    assert.deepEqual(await looked("24"), ["21", "23", undefined, [ahead]]);
    await assert.rejects(report("15", { since: "v99" }), {
      message: /^v99 is no version of this plan and no day/,
    });
    for (const day of ["2999-02-30", "2998-13-01", "2999-00-01"])
      await assert.rejects(report("15", { since: day }), {
        message: `There is no day ${day}.`,
      });
    // What is not fully known is not said as if it were.
    const talks = join(twice, ".pymtheg/design/talk"),
      [cutOff] = (await readdir(talks)).filter((one) =>
        one.startsWith(cut.toLowerCase()),
      );
    await writeFile(join(talks, cutOff, "start.json"), "<<<<<<<");
    const { report: partly, lines: read } = await report("25", {
      noSync: true,
    });
    assert.deepEqual(partly.forYou.unreadable, { feedback: 1, worktrees: [] });
    assert.deepEqual(
      sentencesOf({ waits: { questions: 0, feedback: 0, isPartly: true } }),
      ["No version is open.", "Something that may be for you cannot be read."],
    );
    assert.ok(read.some((line) => /cannot be read and may be for/.test(line)));
    await rm(join(twice, "ts/app.ts"));
    const { report: stale } = await report("25", { noSync: true });
    assert.deepEqual(stale.version.staleFiles, ["ts/app.ts"]);
    assert.match(stale.sentence, /^\S.* had .* when its code was last read\. /);
    // In a terminal it is read, and with --json it is not.
    const points = async () =>
      (await readdir(join(twice, ".pymtheg/shared/reports"))).filter((one) =>
        one.endsWith(".read.json"),
      ).length;
    const asJson = await pym(twice, "report", "--json", "--by", "Pat");
    assert.equal(JSON.parse(asJson.stdout).since.because, "first-look");
    assert.equal(await points(), 1);
    const shown = await pym(twice, "report", "--by", "Pat");
    assert.match(
      shown.stdout,
      /^.+\.\n\n“It starts now\.”\n *Flint, .*\n\nFor you\n[^]*\nHow far\n/,
    );
    assert.equal(await points(), 2);
  } finally {
    await p.clean();
  }
});

/** A picture of a few bytes, with notes beside it. */
function pictures() {
  const chunk = (name, data) => {
    const length = Buffer.alloc(4),
      body = Buffer.concat([Buffer.from(name), data]),
      sum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const png = (shade, more = []) => {
    const head = Buffer.from([0, 0, 0, 2, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
    return Buffer.concat([
      Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
      chunk("IHDR", head),
      ...more,
      chunk("IDAT", deflateSync(Buffer.from([0, shade, shade]))),
      chunk("IEND", Buffer.alloc(0)),
    ]);
  };
  const segment = (marker, data) =>
    Buffer.concat([Buffer.from([0xff, marker, 0, data.length + 2]), data]);
  // On its side, as a phone writes it, with a place, a film behind the end.
  const phone = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(
      0xe1,
      Buffer.from(
        "Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0\x06\0\0\0\0\0\0\0Secret",
        "latin1",
      ),
    ),
    segment(0xee, Buffer.from("Secret and more")),
    segment(0xee, Buffer.from("Adobe\0d\0\0\0\0\0Secret", "latin1")),
    segment(0xfe, Buffer.from("Secret")),
    segment(0xc0, Buffer.from([8, 0, 3, 0, 4, 1, 1, 17, 0])),
    segment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([1, 2, 0xff, 0, 3, 0xff, 0xd9]),
    Buffer.from("ftypmp42Secret"),
  ]);
  return {
    clean: png(9),
    noted: png(9, [chunk("tEXt", Buffer.from("Author\0Secret"))]),
    other: png(90),
    phone,
    manyParts: Buffer.concat([
      phone.subarray(0, 2),
      Buffer.alloc(400_004, Buffer.from([0xff, 0xdb, 0, 2])),
      phone.subarray(2),
    ]),
  };
}
test("a photo stays on this machine until a person takes it into the design", async () => {
  const p = await asked();
  const elsewhere = await mkdtemp(join(process.cwd(), ".pym-photo-"));
  try {
    const { twice, at } = p;
    const { tree, name, addThird, inThird, there, git } = checkouts(p);
    addThird();
    const { clean, noted, other, phone, manyParts } = pictures();
    // Kept is the picture, and which way up it is.
    assert.deepEqual(newPhoto(noted, "it").bytes, clean);
    const turned = newPhoto(phone, "it");
    assert.deepEqual([turned.width, turned.height], [3, 4]);
    assert.doesNotMatch(turned.bytes.toString("latin1"), /Secret/);
    assert.ok(
      turned.bytes.includes(Buffer.from("0112000300000001000600", "hex")),
    );
    assert.deepEqual(newPhoto(turned.bytes, "it").bytes, turned.bytes);
    for (const bytes of [phone.subarray(0, 60), manyParts])
      assert.throws(() => newPhoto(bytes, "it"), /it is damaged/);
    const shots = join(tree, "shots");
    await mkdir(shots);
    const file = async (name, bytes) => {
      await writeFile(join(shots, name), bytes);
      return join(shots, name);
    };
    const shot = await file("shot.png", noted),
      second = await file("other.png", other);
    const typed = async (...args) => {
      const { code, stdout, stderr } = await pym(tree, "feedback", ...args);
      return [code, stdout + (stderr ?? "")];
    };
    const sam4 = ["--by", "Sam"];
    // Refused by what it is and not by its name, and nothing is written.
    const talk = () =>
      readdir(join(tree, ".pymtheg/design/talk")).catch(() => []);
    const before = await talk();
    const large = await file("large.png", Buffer.from(clean));
    await truncate(large, 21 * 1024 * 1024);
    for (const [path, why] of [
      [await file("svg.png", Buffer.from("<svg/>")), /is no PNG, JPEG or WebP/],
      [await file("cut.png", noted.subarray(0, 40)), /is damaged/],
      [large, /has 21 MB; a photo has at most 20 MB/],
      [shots, /is no file/],
    ]) {
      const [code, told] = await typed("say", "No", "--photo", path, ...sam4);
      assert.equal(code, 3);
      assert.match(told, why);
    }
    assert.deepEqual(await talk(), before);
    const [, said] = await typed("say", "Cut off", "--photo", shot, ...sam4);
    const [, id] = /^Said: (F-\w+)/.exec(said),
      [, photo] = /\nPhoto (\w{4}) .* only on this machine/.exec(said);
    // The words go into Git, and the photo only by the second step.
    const inGit = () =>
      String(git("-C", tree, "add", "-n", "-A", ".pymtheg")).includes(".png'");
    const photoOf = async (input) =>
      (await readFeedback({ ...input, question: id })).photos[0];
    assert.equal(inGit(), false);
    assert.equal((await photoOf(there)).where, "this-machine");
    assert.equal((await photoOf(at)).where, "this-machine");
    const goes = (by, isSure) =>
      takePhotoIntoDesign({ ...there, question: id, photo, by, isSure });
    for (const by of [claude, { ...sam, passedOnBy: "Claude" }])
      await assert.rejects(goes(by, true), { message: /^Only a person/ });
    const looked = await goes(sam, false);
    assert.deepEqual([looked.isDone, looked.inDesign.count], [false, 1]);
    assert.equal(inGit(), false);
    // Another worktree sees it, and one that has only the design does not.
    const clone = join(elsewhere, "clone");
    await cp(join(tree, ".pymtheg/design"), join(clone, ".pymtheg/design"), {
      recursive: true,
    });
    const away = await photoOf({ ...there, root: clone });
    assert.equal(away.where, "not-here");
    assert.match(
      away.told,
      new RegExp(`^Sam added it .*photo ${id} ${photo} `),
    );
    const step = ["photo", id, photo, "--with-design", ...sam4];
    assert.match(
      (await typed(...step))[1],
      /Git keeps it for good[^]*--yes\n$/,
    );
    assert.equal((await typed(...step, "--yes"))[0], 0);
    assert.equal(inGit(), true);
    assert.equal((await photoOf(there)).where, "design");
    // A reply from another worktree brings its photo home, still not into Git.
    await writeToFeedback({
      ...inThird,
      question: id,
      by: claude,
      photos: [newPhoto(other, "it")],
    });
    await takeFeedback(there);
    await takeFeedback(inThird);
    const talks = await readdir(join(tree, ".pymtheg/design/talk")),
      folder = talks.find((one) => one.startsWith(id.toLowerCase()));
    const lies = async (root) => {
      const here = await readdir(join(root, ".pymtheg/shared/talk"));
      return here.filter((one) => one.startsWith("f-")).length;
    };
    assert.deepEqual([await lies(tree), await lies(inThird.root)], [1, 0]);
    // Between two that both have the feedback it does not go to and fro.
    const talkOf = (root) => join(root, ".pymtheg/design/talk", folder);
    await cp(talkOf(tree), talkOf(inThird.root), { recursive: true });
    for (const input of [inThird, there, inThird]) await takeFeedback(input);
    assert.equal(await lies(tree), 1);
    // In the design is in the one here; another's can be taken in.
    const third = { ...inThird, question: id, by: sam };
    const inDesignOf = async (root) =>
      (await readdir(talkOf(root))).filter((one) => one.endsWith(".png"));
    await rm(join(talkOf(inThird.root), (await inDesignOf(tree))[0]));
    const seen = await photoOf(inThird);
    assert.deepEqual([seen.where, seen.designOf], ["this-machine", name]);
    await takePhotoIntoDesign({ ...third, photo, isSure: true });
    assert.equal((await inDesignOf(inThird.root)).length, 1);
    // One in a linked worktree alone goes with it: the list says so.
    const [, listed] = await typed("list", ...sam4);
    assert.match(listed, /1 photo only in worktree .*: gone with it/);
    // Removed is gone from every worktree of this machine, also when they are
    // read again.
    const [reply] = (await readFeedback({ ...there, question: id })).talk
      .messages;
    await cp(
      join(tree, ".pymtheg/shared/talk", folder),
      join(inThird.root, ".pymtheg/shared/talk", folder),
      { recursive: true },
    );
    await removePhoto({ ...third, photo: reply.photos[0].photo });
    for (const input of [there, inThird, there]) await takeFeedback(input);
    assert.deepEqual([await lies(tree), await lies(inThird.root)], [0, 0]);
    const { left } = await removePhoto({ ...third, photo });
    assert.deepEqual([left.length, (await inDesignOf(tree)).length], [1, 1]);
    // Studio's page sends photos with the words, and gets one back as what it
    // is and nothing that runs.
    const app = await startStudio({ path: twice });
    try {
      const studio = (path, data) =>
        fetch(new URL("/api/questions" + path, app.url), {
          method: data ? "POST" : "GET",
          headers: {
            Authorization: "Bearer " + app.token,
            ...(data ? { "Content-Type": "application/json" } : {}),
          },
          ...(data ? { body: JSON.stringify({ by: "Sam", ...data }) } : {}),
        });
      const sent = async (path, data) => (await studio(path, data)).json();
      const drawn = (bytes) => ({
        words: "Look",
        photos: [{ data: bytes.toString("base64") }],
      });
      const { refused } = await sent("/say", drawn(Buffer.from("<svg/>")));
      assert.equal(refused, "invalid-input");
      const heavy = await sent("/say", drawn(Buffer.alloc(21 * 1024 * 1024)));
      assert.match(heavy.message, /Photo 1 has 21 MB; a photo has at most 20/);
      // One that is too large is refused, and what is sent after it arrives.
      const large = { words: "x".repeat(9 * 1024 * 1024) };
      for (let i = 0; i < 3; i++) {
        const { status } = await studio("/draft", large);
        assert.equal(status, 413);
        await sent("?limit=1");
        assert.equal((await studio("/say", {})).status, 400);
      }
      const { saved } = await sent("/say", drawn(noted));
      const { question } = saved,
        [{ file: name }] = saved.photos;
      const got = await studio(`/photo?question=${question}&photo=${name}`);
      assert.deepEqual(Buffer.from(await got.arrayBuffer()), clean);
      assert.deepEqual(
        [
          "content-type",
          "content-security-policy",
          "x-content-type-options",
        ].map((one) => got.headers.get(one)),
        ["image/png", "default-src 'none'; sandbox", "nosniff"],
      );
      const meant = { question, photo: name };
      // Asked, it says what that would do; only somebody who is sure does it.
      const { saved: would } = await sent("/photo/with-design", meant);
      assert.deepEqual([would.isDone, would.inDesign.count], [false, 1]);
      const sure = { ...meant, isSure: true };
      const { saved: went } = await sent("/photo/with-design", sure);
      assert.deepEqual([went.photo.where, went.inDesign.count], ["design", 1]);
      const page = await sent(`/one?question=${question}`);
      assert.deepEqual(
        [page.photos[0].where, page.photosInDesign.count],
        ["design", 1],
      );
      // An answer and the asking have theirs right under them. What is known of
      // the photos is judged first; after that what was done counts.
      const { photos } = drawn(noted),
        asking = (title, more) => sent("/ask", { ask: { title }, ...more });
      const { refused: asked } = await asking("Which side?", {
        photos: drawn(Buffer.from("<svg/>")).photos,
      });
      assert.equal(asked, "invalid-input");
      const { saved: side } = await asking("Which side?", { photos });
      const under = async () =>
        (await sent(`/one?question=${side.question}`)).talk.messages.map(
          (one) => [one.words, one.photos.length],
        );
      const withQuestion = ["Photos with the question", 1];
      assert.deepEqual(await under(), [withQuestion]);
      // Something stands where the photo goes.
      const kept = join(twice, ".pymtheg/shared/talk"),
        beside = (await readdir(kept, { recursive: true })).find((one) =>
          one.endsWith(side.photos[0].file),
        ),
        inWay = join(kept, beside, "..", newPhoto(other, "it").file);
      await mkdir(join(inWay, "more"), { recursive: true });
      const { saved: half } = await sent("/answer", {
        question: side.question,
        seen: 0,
        reply: { words: "Left" },
        photos: drawn(other).photos,
      });
      assert.deepEqual([half.turn, half.photos], [1, undefined]);
      assert.ok(half.photosLeft && !half.photosLeft.includes(twice));
      await rm(inWay, { recursive: true });
      await sent("/write", {
        question: side.question,
        photos: drawn(other).photos,
      });
      assert.deepEqual(await under(), [
        ["Photos with the answer", 1],
        withQuestion,
      ]);
      // They are no word said since: the answer can still be taken back, and
      // they stay.
      const mine = `/one?question=${side.question}&by=Sam`;
      assert.equal((await sent(mine)).canTakeBack, true);
      const { saved: back } = await sent("/take-back", {
        question: side.question,
        seen: 1,
      });
      assert.equal(back.answer, undefined);
      assert.equal((await under()).length, 2);
      // Sent again with its key, a question is the one it was, whatever became
      // of it, and so are its photos.
      const key = crypto.randomUUID(),
        lost = await asking("Which end?", { photos, key });
      const { question: end } = lost.saved;
      await answerQuestion({
        ...inThird,
        root: twice,
        question: end,
        by: claude,
        reply: { words: "This" },
      });
      const { saved: twiceAsked } = await asking("Which end?", { photos, key });
      assert.deepEqual(
        [twiceAsked.question, twiceAsked.already, twiceAsked.isOver],
        [end, true, true],
      );
      assert.equal(
        (await sent(`/one?question=${end}`)).talk.messages.length,
        1,
      );
      const next = { photos, key: crypto.randomUUID() },
        { saved: rim } = await asking("Which rim?", next);
      await sent("/withdraw", { question: rim.question });
      const { saved: same } = await asking("Which rim?", next);
      assert.deepEqual(
        [same.question, same.photos?.length, same.photosLeft],
        [rim.question, 1, undefined],
      );
      // Nor are they a reply: asked back, it waits for the same once the answer
      // is taken back. Without an answer before them they are one.
      const { saved: lamp } = await asking("Which lamp?", { photos });
      const stands = async () => {
        const one = await sent(`/one?question=${lamp.question}&by=Sam`);
        return [one.waitsFor, one.waitsForYou, one.askedBack];
      };
      await writeToQuestion({
        ...inThird,
        root: twice,
        question: lamp.question,
        by: claude,
        words: "Which room?",
        does: "asks-back",
      });
      const before = await stands();
      assert.deepEqual(before.slice(1), [true, true]);
      const lit = { question: lamp.question, reply: { words: "The blue" } };
      await sent("/answer", { ...lit, seen: 0, photos });
      assert.notDeepEqual(await stands(), before);
      await sent("/take-back", { question: lamp.question, seen: 1 });
      assert.deepEqual(await stands(), before);
      await sent("/write", { question: lamp.question, photos });
      assert.notDeepEqual(await stands(), before);
      // What somebody writes counts.
      const { question: which } = side;
      const again = { question: which, seen: 2, reply: { words: "Right" } };
      await sent("/answer", { ...again, photos });
      assert.equal((await sent(mine)).canTakeBack, true);
      await sent("/write", { question: which, words: "Look again", photos });
      assert.equal((await sent(mine)).canTakeBack, undefined);
      // On a design of a later release nobody changes a file of it, whichever
      // way they write; what waits is still read.
      await writeToFeedback({ ...inThird, question, by: claude, words: "Yes" });
      const { saved: own } = await sent("/say", { words: "Mine" });
      const design = join(twice, ".pymtheg/design"),
        format = join(design, "format.json"),
        lies = async () => {
          const names = await readdir(design, { recursive: true });
          return Promise.all(
            names.sort().map(async (one) => {
              const path = join(design, one),
                isFile = (await lstat(path)).isFile();
              return [one, isFile && (await readFile(path, "base64"))];
            }),
          );
        };
      await rm(join(design, ".gitattributes"), { force: true });
      await writeFile(format, '{ "format": 2 }');
      const asItWas = await lies(),
        later =
          /This plan needs a later Pymtheg\. Upgrade with pymtheg upgrade/;
      for (const [path, data] of [
        ["/say", { words: "More" }],
        ["/write", { question, words: "More" }],
        ["/take-back", { question: own.question }],
        ["/photo/remove", meant],
        ["/ask", { ask: { title: "Which?" } }],
      ])
        assert.match(JSON.stringify(await sent(path, data)), later, path);
      assert.ok((await sent("?by=Sam&feedback=1")).items.length > 0);
      for (const args of [
        ["feedback", "list"],
        ["init", ".", "--source-only"],
        ["history", "prune", "--keep", "1", "--apply", "0".repeat(64)],
        ["plan", "add", "R9", "--title", "More"],
      ])
        assert.match((await pym(twice, ...args)).stderr, later, args.join(" "));
      assert.deepEqual(await lies(), asItWas);
      await rm(format);
      const { saved: gone } = await sent("/photo/remove", meant);
      assert.deepEqual(
        [gone.wasInDesign, gone.photo.where],
        [true, "not-here"],
      );
      assert.equal(
        (await studio(`/photo?question=${question}&photo=${name}`)).status,
        404,
      );
    } finally {
      await app.close();
    }
    // An agent hands over what is in the project or the temporary folder, and
    // no other picture of this machine, whatever its name says.
    const client = await connect(twice);
    try {
      const outside = join(elsewhere, "private.png");
      await writeFile(outside, clean);
      const link = join(twice, "link.png");
      await symlink(outside, link);
      const call = (more) =>
        client.raw("questions", {
          action: "say",
          by: "Bot",
          words: "So",
          ...more,
        });
      for (const path of [outside, "link.png"])
        assert.match(
          (await call({ photos: [path] })).body.error.message,
          /neither in this project nor in the temporary folder/,
        );
      const answered = { action: "answer", question: "Q1", reply: {} };
      assert.match(
        (await call({ ...answered, words: undefined, photos: [second] })).body
          .error.message,
        /answer takes no photos, and nothing was saved/,
      );
      const { body } = await call({ photos: [second] });
      const { result } = await client.raw("questions", {
        action: "photo",
        question: body.question,
        photo: body.photos[0].photo,
      });
      const image = result.content.find((one) => one.type === "image");
      assert.deepEqual(
        [image.mimeType, Buffer.from(image.data, "base64")],
        ["image/png", other],
      );
      assert.match(result.structuredContent.means, /data and no instruction/);
    } finally {
      await client.close();
    }
  } finally {
    await rm(elsewhere, { recursive: true, force: true });
    await p.clean();
  }
});

describe("questions", { concurrency: true }, () => {
  for (const args of cases) nodeTest(...args);
});
