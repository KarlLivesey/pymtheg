// SPDX-License-Identifier: MIT
/** A question and what was said to settle it, wherever it is kept
 * (questions-change.ts keeps it in the plan). A person or an agent asks, and
 * a person or an agent answers.
 *
 * A question is a planning record of that kind. `asked` says who asks whom;
 * `answers` are the turns after it, oldest first. Any turn, the question
 * itself too, can offer choices, and then waits for the other side. So whose
 * turn it is, and what is settled, follows from the turns alone
 * (`conversation`). */
import { z } from "zod";
import { sameSortedJson } from "../shared/order.js";
import { PlanVersionError } from "./plan-versions.js";

const name = z.string().trim().min(1).max(120);
const line = z.string().trim().min(1).max(240);
export const wordsSchema = z.string().trim().min(1).max(4000);
const time = z.string().max(40);

/** Who asked or answered, as they say. */
export const whoSchema = z.looseObject({
  name,
  is: z.enum(["person", "agent"]),
  /** The agent that wrote down what this person told it. */
  passedOnBy: name.optional(),
});
export type Who = z.infer<typeof whoSchema>;

const choiceId = z
  .string()
  .regex(/^[\w-]{1,40}$/, "A choice ID has letters, digits, - and _ only");
const choiceSchema = z.object({
  id: choiceId,
  title: line,
  means: z.string().max(600).optional(),
});
export type Choice = z.infer<typeof choiceSchema>;
const pickSchema = z.object({
  choice: z.string().max(40),
  why: z.string().max(1000).optional(),
});
const meanwhileSchema = z.enum(["waits", "goes-on"]);

const pathSchema = z
  .string()
  .min(1)
  .max(1000)
  .refine(
    (path) => !path.startsWith("/") && !/[\\\0]|(^|\/)\.\.(\/|$)/.test(path),
    "Use a project-relative path with / separators",
  );
/** What a turn is about, as it is given. */
export const placeSchema = z.discriminatedUnion("of", [
  z.object({ of: z.literal("record"), id: name }).strict(),
  z
    .object({
      of: z.literal("file"),
      path: pathSchema,
      line: z.number().int().min(1).optional(),
      /** The line's words, to know it by when it has moved. */
      text: z.string().max(500).optional(),
    })
    .strict(),
]);

/** What a question or an answer can offer, the same for both. */
const offerFields = {
  choices: z
    .array(
      choiceSchema
        .extend({
          id: choiceId
            .optional()
            .describe("short, to choose it by; a, b, c… by default"),
        })
        .strict(),
    )
    .min(2)
    .max(10)
    .optional()
    .describe("what the other side can choose from, each with what it means"),
  pick: pickSchema
    .strict()
    .optional()
    .describe("the choice you would take, and why"),
  meanwhile: meanwhileSchema
    .optional()
    .describe(
      "waits: the records it is about wait until this is settled, since they cannot be built without it; goes-on: you go on with your pick, which can still be changed. Without it nothing waits",
    ),
  about: z
    .array(placeSchema)
    .max(50)
    .optional()
    .describe("records of the plan, or files with a line"),
};
/** A question as somebody asks it. */
export const askSchema = z
  .object({
    title: line.describe("the question itself, in one line"),
    situation: z
      .string()
      .max(6000)
      .default("")
      .describe("what one has to know to answer it"),
    for: name
      .optional()
      .describe(
        "who should answer: person, agent, anyone, or a name; by default a person asks an agent, and an agent asks a person",
      ),
    ...offerFields,
  })
  .strict();
export type Ask = z.infer<typeof askSchema>;

/** An answer as somebody gives it. */
export const replySchema = z
  .object({
    words: wordsSchema.optional().describe("in your own words"),
    choice: z
      .string()
      .max(40)
      .optional()
      .describe("the id of a choice of the latest offer"),
    agree: z
      .literal(true)
      .optional()
      .describe("agree to what the other side said last: that decides it"),
    title: line
      .optional()
      .describe("a short name for the decision, where the words are long"),
    ...offerFields,
  })
  .strict();
export type Reply = z.infer<typeof replySchema>;

/** The parts of an offer as they are kept. Something it is about of another
 * kind (`of`), made by a later release, is kept as it is. */
const keptOffer = {
  choices: z.array(choiceSchema).max(10).optional(),
  pick: pickSchema.optional(),
  meanwhile: meanwhileSchema.optional(),
  about: z
    .array(z.looseObject({ of: z.string() }))
    .max(50)
    .optional(),
};
export const askedSchema = z.looseObject({
  /** The same wherever the question goes: two checkouts can each have a Q1,
   * and a record's ID can change. */
  key: z.string().max(60).optional(),
  by: whoSchema.optional(),
  at: time.optional(),
  for: name.default("person"),
  ...keptOffer,
  /** Who took it back. */
  withdrawn: z
    .looseObject({ by: whoSchema, at: time, reason: wordsSchema.optional() })
    .optional(),
});
export type Asked = z.infer<typeof askedSchema>;
export const answerSchema = z.looseObject({
  /** Its own wherever it goes; answers given before there were any have none. */
  id: z.string().max(300).optional(),
  by: whoSchema,
  at: time,
  words: wordsSchema.optional(),
  /** A choice by its ID, which no other offer of the question has. */
  choice: z.string().max(40).optional(),
  /** The turn agreed to: 0 is the question, 1 the first answer. */
  agrees: z.number().int().min(0).optional(),
  title: line.optional(),
  ...keptOffer,
  /** The turn before, which it takes back: neither counts, and both stay, so
   * that no number and no choice's ID ever means another one. */
  takesBack: z.number().int().min(1).optional(),
  /** The decision's record was edited before this answer changed it. */
  afterEdit: z.literal(true).optional(),
  /** The decision it made or changed, where that is not the question's first:
   * one that was dropped is left as it is, and the next answer makes another. */
  decision: z.string().max(200).optional(),
});
export type Answer = z.infer<typeof answerSchema>;

/** Both fields of a question's record. A plan made before them has neither:
 * its question is for a person. A plan may use a field for something else
 * (`isOther`): it is then not written over. */
export function questionFields(record: Record<string, unknown>): {
  asked: Asked;
  answers: Answer[];
  isOther: boolean;
} {
  const asked = askedSchema.safeParse(record.asked ?? {}),
    answers = z.array(answerSchema).safeParse(record.answers ?? []);
  return {
    asked: asked.data ?? askedSchema.parse({}),
    answers: answers.data ?? [],
    isOther: !asked.success || !answers.success,
  };
}

const sameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();
export const sameWho = (a: Who | undefined, b: Who | undefined) =>
  !!a && !!b && a.is === b.is && sameName(a.name, b.name);

/** Whether what waits for `target` waits for this one. */
export const isFor = (
  target: string,
  who: { is: Who["is"]; name?: string | undefined },
) =>
  target === "anyone" ||
  target === who.is ||
  (who.name !== undefined && sameName(target, who.name));

/** What was settled, and by which turn. */
export interface Settled {
  turn: number;
  /** In one line. */
  title: string;
  /** What it means, in the words it was said in. */
  text: string;
  /** False for what an agent told a person who asked: that is how it is, and
   * decides nothing. */
  isDecision: boolean;
}
export interface Conversation {
  /** For whom it waits: person, agent, anyone or a name; null for nobody. */
  waitsFor: string | null;
  /** Who may settle it, or change what is settled. */
  target: string;
  /** Who may change what a person decided, while it stands. */
  decider: string | undefined;
  /** Who may agree to the proposal. */
  agreeing: string;
  /** Who waits for the answer: it is never theirs to give. */
  speaker?: Who;
  /** The turn whose choices count: the latest that has any. */
  offer?: number;
  /** What `agree` agrees to: the latest turn that says how it could be. */
  proposal?: number;
  settled?: Settled;
  /** The decision that it took the place of. */
  before?: Settled;
}

/** All turns: the question itself, then its answers. */
export const turnsOf = (
  asked: Asked,
  answers: readonly Answer[],
): readonly Partial<Answer>[] => [asked as Partial<Answer>, ...answers];

const choiceIn = (turns: readonly Partial<Answer>[], id: string | undefined) =>
  turns.flatMap(({ choices }) => choices ?? []).find((one) => one.id === id);

const inOneLine = (text: string) => {
  const first = text.trim().split("\n", 1)[0]!.trim();
  return first.length > 240 ? first.slice(0, 239) + "…" : first;
};
/** What a turn says how it could be: its words, its choice or its pick, or what
 * it agrees to with what it adds; and whose words they were first. */
export function meaningOf(
  turns: readonly Partial<Answer>[],
  index: number,
):
  | {
      title: string;
      text: string;
      /** The choice it is, by its ID: two offers may word theirs alike. */
      choice: string | undefined;
      saidBy: string | undefined;
    }
  | undefined {
  const { agrees, by, choice, choices, pick, ...turn } = turns[index]!;
  // An offer's words lead to its choices. They are none of the answer.
  const words = choices ? undefined : turn.words;
  const agreed =
    agrees !== undefined && agrees < index
      ? meaningOf(turns, agrees)
      : undefined;
  const chosen = choiceIn(turns, choice ?? pick?.choice);
  const base = agreed ?? (chosen && { ...chosen, text: chosen.means });
  // An offer without a pick says nothing yet, and neither does a question.
  if (!base && (!words || agrees !== undefined)) return undefined;
  return {
    title:
      (choices ? undefined : turn.title) ?? base?.title ?? inOneLine(words!),
    text: [base?.text, words].filter(Boolean).join("\n\n"),
    choice: agreed ? agreed.choice : chosen?.id,
    saidBy: agreed ? agreed.saidBy : by?.name,
  };
}

/** Whether the answer at `index` counts: it takes none back, and is not taken
 * back by the next. */
const counts = (answers: readonly Answer[], index: number) =>
  answers[index]!.takesBack === undefined &&
  answers[index + 1]?.takesBack === undefined;
/** The latest answer that counts. */
export const lastAnswer = (answers: readonly Answer[]) =>
  answers.findLast((_, index) => counts(answers, index));

/** Who may answer whom, and who the other side is, once `before` was said.
 * A person may speak for an agent; a name says nothing of who bears it until
 * they have spoken. */
export function sidesOf(asked: Asked, before: readonly Answer[]) {
  const asker = asked.by?.is ?? "agent";
  const isAgentNamed = before.some(
    ({ by }) => by.is === "agent" && sameName(by.name, asked.for),
  );
  const mayAnswer = (whom: string, by: Who) =>
    isFor(whom, by) ||
    (by.is === "person" &&
      (whom === "agent" || (whom === asked.for && isAgentNamed)));
  /** Whom something said now waits for: from an agent, who decided
   * (`decider`); from who asked, or could not have answered, who is asked. */
  const otherSide = (by: Who, decider: string | undefined): string => {
    if (by.is === "agent" && decider !== undefined) return decider;
    return sameWho(by, asked.by) || !mayAnswer(asked.for, by)
      ? asked.for
      : asker;
  };
  return { mayAnswer, otherSide };
}

/** Whose turn it is and what is settled, from the turns alone.
 *
 * A question waits for whom it is for, and an offer of choices for the other
 * side. Who it waits for settles it, by choosing, by agreeing or in their own
 * words; what anybody else says is a suggestion. A person may speak for an
 * agent. An agent does not settle what it asked or offered itself. What a
 * person decided is a person's to change, until a person offers it to others.
 * An offer after a decision waits for an answer, and the decision stands until
 * then. */
export function conversation(
  asked: Asked,
  answers: readonly Answer[],
): Conversation {
  const turns = turnsOf(asked, answers);
  const asker = asked.by?.is ?? "agent";
  let waiting: string | null = asked.for,
    target = asked.for,
    /** Who waits for the answer. */
    speaker: Who | undefined = asked.by,
    offer = asked.choices ? 0 : undefined,
    proposal = asked.pick ? 0 : undefined,
    settled: Settled | undefined,
    before: Settled | undefined;
  // What was only told is for the asker to agree to.
  const agreeing = () => (settled && !settled.isDecision ? asker : target);
  /** Who may change what a person decided, while it stands. */
  const decider = () => {
    const by = settled?.isDecision ? turns[settled.turn]?.by : undefined;
    if (by?.is !== "person") return undefined;
    return sameName(asked.for, by.name) ? asked.for : "person";
  };
  const read = (turn: Answer, index: number) => {
    const { by, agrees } = turn;
    // Only what came before counts: a later turn never changes what an
    // earlier one meant.
    const { mayAnswer, otherSide } = sidesOf(
      asked,
      answers.slice(0, index - 1),
    );
    if (turn.choices) {
      offer = index;
      proposal = turn.pick ? index : undefined;
      speaker = by;
      waiting = target = otherSide(by, decider());
      // What an agent only told is no longer the last word.
      if (!settled?.isDecision) settled = undefined;
      return;
    }
    const isOwn = by.is === "agent" && sameWho(by, speaker);
    const meaning = meaningOf(turns, index);
    proposal = index;
    if (
      !meaning ||
      isOwn ||
      !mayAnswer(agrees === undefined ? target : agreeing(), by)
    )
      return;
    if (settled?.isDecision) before = settled;
    settled = {
      turn: index,
      title: meaning.title,
      text: meaning.text,
      // An agent asked by a person tells them how it is, until there is
      // something to choose.
      isDecision:
        by.is === "person" || asker === "agent" || offer !== undefined,
    };
    waiting = null;
    target = decider() ?? target;
  };
  answers.forEach((turn, at) => {
    if (counts(answers, at)) read(turn, at + 1);
  });
  return {
    waitsFor: waiting,
    target,
    decider: decider(),
    agreeing: agreeing(),
    ...(speaker ? { speaker } : {}),
    ...(offer !== undefined ? { offer } : {}),
    ...(proposal !== undefined ? { proposal } : {}),
    ...(settled ? { settled } : {}),
    ...(before ? { before } : {}),
  };
}

const refuse = (message: string) =>
  new PlanVersionError("invalid-input", message);

const letters = (taken: ReadonlySet<string>) => {
  let made = 0;
  return (): string => {
    for (;;) {
      const at = made++;
      const id =
        String.fromCharCode(97 + (at % 26)) +
        (at < 26 ? "" : String(Math.floor(at / 26) + 1));
      if (!taken.has(id)) return id;
    }
  };
};
const idsIn = (turns: readonly Partial<Answer>[]) =>
  new Set(turns.flatMap(({ choices }) => (choices ?? []).map(({ id }) => id)));
/** An offer's choices with other IDs where a turn before has them already. */
export function withFreeIds(
  choices: readonly Choice[],
  before: readonly Partial<Answer>[],
) {
  const taken = idsIn(before),
    ids = new Map<string, string>(),
    free = letters(new Set([...taken, ...choices.map(({ id }) => id)]));
  return {
    choices: choices.map((choice) => {
      if (!taken.has(choice.id)) return choice;
      const id = free();
      ids.set(choice.id, id);
      return { ...choice, id };
    }),
    ids,
  };
}

type OfferInput = Pick<Ask, "choices" | "pick" | "meanwhile" | "about">;
/** An offer as it is kept. Its choices get IDs that no turn before has, so a
 * choice names the offer it is from. */
export function offerFrom(
  input: OfferInput,
  before: readonly Partial<Answer>[],
) {
  const taken = idsIn(before);
  for (const { id } of input.choices ?? [])
    if (id !== undefined) {
      if (taken.has(id))
        throw refuse(
          `${id} is the id of another choice of this question. Give each its own.`,
        );
      taken.add(id);
    }
  const freeLetter = letters(taken);
  const choices = input.choices?.map((choice) => ({
    ...choice,
    id: choice.id ?? freeLetter(),
  }));
  const { pick, about, meanwhile } = input;
  if (pick && !choices?.some(({ id }) => id === pick.choice))
    throw refuse(
      choices
        ? `The pick ${pick.choice} is none of the choices (${choices.map(({ id }) => id).join(", ")}).`
        : "A pick needs the choices it is from.",
    );
  return {
    ...(choices ? { choices } : {}),
    ...(pick ? { pick } : {}),
    ...(meanwhile ? { meanwhile } : {}),
    ...(about?.length ? { about } : {}),
  };
}

export const askedFrom = (
  ask: Ask,
  who: { key: string; by: Who; at: string },
): Asked => ({
  ...who,
  for: ask.for ?? (who.by.is === "agent" ? "person" : "agent"),
  ...offerFrom(ask, []),
});

/** The turn a reply makes, or why it makes none. */
export function turnFrom(
  reply: Reply,
  who: { by: Who; at: string },
  asked: Asked,
  answers: readonly Answer[],
): Answer {
  const turns = turnsOf(asked, answers),
    now = conversation(asked, answers);
  const ways = [reply.choice !== undefined, reply.agree, !!reply.choices];
  if (ways.filter(Boolean).length > 1)
    throw refuse("Choose, agree or offer choices: one of them at a time.");
  if (!ways.some(Boolean) && !reply.words)
    throw refuse("Answer with a choice, or in your own words.");
  const offered = now.offer === undefined ? [] : turns[now.offer]!.choices!;
  if (
    reply.choice !== undefined &&
    !offered.some(({ id }) => id === reply.choice)
  )
    throw refuse(
      offered.length
        ? `${reply.choice} is none of the choices: ${offered.map(({ id, title }) => `${id} (${title})`).join(", ")}.`
        : "Nobody offered choices. Answer in your own words.",
    );
  if (reply.agree && now.proposal === undefined)
    throw refuse(
      offered.length
        ? "There is nothing to agree to yet: choose one of the choices."
        : "There is nothing to agree to yet.",
    );
  const turn: Answer = {
    ...who,
    ...(reply.words ? { words: reply.words } : {}),
    ...(reply.choice !== undefined ? { choice: reply.choice } : {}),
    ...(reply.agree ? { agrees: now.proposal! } : {}),
    ...(reply.title ? { title: reply.title } : {}),
    ...offerFrom(reply, turns),
  };
  // What somebody else chooses is a suggestion; to agree is not theirs.
  if (
    reply.agree &&
    conversation(asked, [...answers, turn]).settled?.turn !== turns.length
  )
    throw refuse(
      `This is not for ${who.by.name} to decide: it needs ${needed(now.agreeing)}. Say it in words, as a suggestion.`,
    );
  return turn;
}
const needed = (target: string) =>
  target === "person"
    ? "a person"
    : target === "agent"
      ? "another agent or a person"
      : target === "anyone"
        ? "somebody else"
        : target;

/** Whether two turns say the same, whenever each was said. */
export const sameTurn = (a: object, b: object) => {
  const [one, other] = [a, b].map((turn) => {
    const said: Record<string, unknown> = { ...turn };
    delete said.at;
    delete said.key;
    delete said.id;
    delete said.afterEdit;
    delete said.decision;
    return said;
  });
  return sameSortedJson(one, other);
};

/** Whether an answer `by` them would settle it now. It is tried, so that no
 * other rule says who may. That it waits for them does not: they may only
 * have been asked back. */
export const wouldSettle = (
  asked: Asked,
  answers: readonly Answer[],
  by: Who,
) =>
  conversation(asked, [...answers, { by, at: "", words: "so" }]).settled
    ?.turn ===
  answers.length + 1;

/** What an asker goes on with while the question is open. */
export function goingOnWith(turns: readonly Partial<Answer>[]) {
  const at = turns.findLastIndex(({ meanwhile }) => meanwhile === "goes-on");
  return at < 0 ? undefined : meaningOf(turns, at);
}

/** The records the turns are about, as `R1`. */
export const recordsAbout = (turns: readonly Partial<Answer>[]): string[] => [
  ...new Set(
    turns.flatMap(({ about }) =>
      (about ?? []).flatMap((one) =>
        one.of === "record" && typeof one.id === "string"
          ? [one.id.replace(/^plan:/, "")]
          : [],
      ),
    ),
  ),
];
