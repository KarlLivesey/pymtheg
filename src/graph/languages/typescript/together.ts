// SPDX-License-Identifier: MIT
// Many walks over one program, moved together. A question to the native
// compiler costs far more alone than among others, so a rule is a generator
// that yields each question (every method of the compiler's API has such a
// form, `method.gen`), and one round sends the questions all walks are
// waiting on as one request.
import type { API, APIRequestGeneratorYield } from "typescript-native/sync";

type Question = Extract<APIRequestGeneratorYield, readonly unknown[]>[number];
type Answer = { result: unknown; error?: string | undefined };

/** An answer several walks want, worked out by the first of them. */
type Shared<T> = {
  done: boolean;
  value: T | undefined;
  waiting: Task[];
};
type Step =
  | APIRequestGeneratorYield
  | { readonly waitFor: Shared<unknown> }
  | { readonly settled: Shared<unknown> };
/** A rule: yields its questions, returns what it found. What a yield gives
 * back is typed by the API method it stands in (`yield* method.gen()`). */
export type Walk<T> = Generator<Step, T, never>;

/** What became of a walk: a question that fails ends only its own. */
export type Outcome<T> = { value: T } | { error: unknown };

/** A walk under way, what it is given next, and who takes its outcome. */
type Task = {
  readonly walk: Generator<Step, unknown, unknown>;
  next: Outcome<unknown>;
  readonly finish: (outcome: Outcome<unknown>) => void;
};

/** Questions one request carries at most, so no answer outgrows a string. */
const QUESTIONS_PER_REQUEST = 20_000;

/** The rounds and questions a run took, for tests and measurements. */
export type Count = { rounds: number; questions: number };

/** Runs `walks` to their ends and answers their outcomes in order. */
export function together<T>(
  api: Pick<API, "batch">,
  walks: Iterable<Walk<T>>,
  count: Count = { rounds: 0, questions: 0 },
): Outcome<T>[] {
  const ready: Task[] = [];
  const parked = new Set<Task>();
  let asking: { task: Task; questions: readonly Question[]; one: boolean }[] =
    [];

  const resume = (task: Task, next: Outcome<unknown>) => {
    task.next = next;
    ready.push(task);
  };
  const begin = (walk: Walk<unknown>, finish: Task["finish"]) =>
    ready.push({
      walk: walk as Task["walk"],
      next: { value: undefined },
      finish,
    });
  /** Runs `parts` for `task`, which goes on with all their values. */
  const beginAll = (task: Task, parts: readonly Walk<unknown>[]) => {
    const values = new Array<unknown>(parts.length);
    let left = parts.length;
    if (!left) return resume(task, { value: values });
    parts.forEach((walk, index) =>
      begin(walk, (outcome) => {
        if ("error" in outcome) {
          // The first failure is the task's; later parts change nothing.
          if (left > 0) resume(task, outcome);
          left = -1;
        } else {
          values[index] = outcome.value;
          if (--left === 0) resume(task, { value: values });
        }
      }),
    );
  };
  const advance = (task: Task) => {
    let step: IteratorResult<Step, unknown>;
    try {
      step =
        "error" in task.next
          ? task.walk.throw(task.next.error)
          : task.walk.next(task.next.value);
    } catch (error) {
      return task.finish({ error });
    }
    if (step.done) return task.finish({ value: step.value });
    const wanted = step.value;
    if ("waitFor" in wanted) {
      if (wanted.waitFor.done) return resume(task, { value: undefined });
      wanted.waitFor.waiting.push(task);
      parked.add(task);
    } else if ("settled" in wanted) {
      resume(task, { value: undefined });
      for (const waiter of wanted.settled.waiting.splice(0))
        if (parked.delete(waiter)) resume(waiter, { value: undefined });
    } else if ("length" in wanted)
      asking.push({ task, questions: wanted, one: false });
    else if (wanted.method === "__all")
      beginAll(task, wanted.generators as readonly Walk<unknown>[]);
    else if (wanted.method === "__defer") {
      begin(wanted.deferred as Walk<unknown>, () => {});
      resume(task, { value: undefined });
    } else asking.push({ task, questions: [wanted], one: true });
  };

  const outcomes: Outcome<T>[] = [];
  let index = 0;
  for (const walk of walks) {
    const at = index++;
    begin(walk, (outcome) => (outcomes[at] = outcome as Outcome<T>));
  }
  for (;;) {
    for (let task = ready.pop(); task; task = ready.pop()) advance(task);
    if (asking.length) {
      const asked = asking;
      asking = [];
      const answers = ask(
        api,
        asked.flatMap(({ questions }) => questions),
        count,
      );
      let from = 0;
      for (const { task, questions, one } of asked) {
        const own = answers.slice(from, (from += questions.length));
        if (!one) resume(task, { value: own });
        else if (own[0]!.error) resume(task, { error: Error(own[0]!.error) });
        else resume(task, { value: own[0]!.result });
      }
    } else if (parked.size) {
      // Walks that wait for one another: each works its answer out itself.
      const stuck = [...parked];
      parked.clear();
      for (const task of stuck) resume(task, { value: undefined });
    } else return outcomes;
  }
}

/** One round: each different question once, its answer to all who asked. */
function ask(
  api: Pick<API, "batch">,
  questions: readonly Question[],
  count: Count,
): Answer[] {
  const places = new Map<string, number>();
  const different: Question[] = [];
  const at = questions.map((question) => {
    const key = JSON.stringify(question);
    let place = places.get(key);
    if (place === undefined) {
      place = different.push(question) - 1;
      places.set(key, place);
    }
    return place;
  });
  count.rounds++;
  count.questions += different.length;
  const answers: Answer[] = [];
  for (let i = 0; i < different.length; i += QUESTIONS_PER_REQUEST) {
    const request = different.slice(i, i + QUESTIONS_PER_REQUEST);
    const [page] = api.batch(
      (function* (): Generator<readonly Question[], Answer[], Answer[]> {
        return yield request;
      })(),
    );
    for (const answer of page) answers.push(answer);
  }
  return at.map((place) => answers[place]!);
}

/** Answers worked out once, by key, for the walks of one program. */
export type Known<Key, T> = Map<Key, Shared<T>>;

/**
 * The answer for `key`, worked out by `make` once: a walk that wants it
 * meanwhile waits. Two walks that wait for each other each work it out.
 */
export function* once<Key, T>(
  known: Known<Key, T>,
  key: Key,
  make: () => Walk<T>,
): Walk<T> {
  const found = known.get(key);
  if (found) {
    if (!found.done) yield { waitFor: found };
    return found.done ? found.value! : yield* make();
  }
  const shared: Shared<T> = { done: false, value: undefined, waiting: [] };
  known.set(key, shared);
  try {
    shared.value = yield* make();
    shared.done = true;
  } catch (error) {
    // Those who wait work it out themselves, and fail on their own.
    known.delete(key);
    yield { settled: shared };
    throw error;
  }
  yield { settled: shared };
  return shared.value;
}
