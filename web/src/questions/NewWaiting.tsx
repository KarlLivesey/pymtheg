// SPDX-License-Identifier: MIT
// The line that says something new waits: at the lower edge, for a while, and
// without taking the focus. The number at Home stays when it goes.
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  FeedbackPage,
  QuestionPage,
} from "../../../src/studio/questions-protocol";
import { counted } from "../app-helpers";
import { useRead } from "../home/useRead";
import { Button } from "../ui/Button";
import { QuestionSign } from "./QuestionSign";
import { lastWords } from "./question-words";
import type { News } from "./useNewWaiting";
import { asYou, useYourName } from "./your-name";
import "./new-waiting.css";

const shownFor = 20_000;

const onSeen = (notify: () => void) => {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
};

export function NewWaiting({
  news,
  onLook,
  onGone,
}: {
  /** The questions there is something new of. */
  news: readonly News[];
  /** Opens one; none is all of them. */
  onLook: (question: string) => void;
  onGone: (told: readonly News[]) => void;
}) {
  const only = news.length === 1 ? news[0]!.question : "";
  const as = asYou(useYourName());
  // Something else is said: it is told anew, and the older is not shown.
  const key = news.map((one) => `${one.question} ${one.said}`).join();
  const read = useRead<({ kind: "question" } & QuestionPage) | FeedbackPage>(
    only
      ? `questions/one?question=${encodeURIComponent(only)}&limit=1${as}`
      : null,
    0,
    key,
  );
  const one = only ? read.value : null;
  const text = one
    ? lastWords(one)
    : news.length > 1
      ? `${news.length} new for you`
      : only && read.error
        ? "Something new for you"
        : "";
  // What is told stays until the next is there: nothing goes from under the
  // pointer or the focus while it is read.
  const [told, setTold] = useState<{
    key: string;
    news: readonly News[];
    text: string;
    held: number;
  } | null>(null);
  if (!news.length) {
    if (told) setTold(null);
  } else if (text && told?.key !== key)
    setTold({
      key,
      news,
      text,
      held: one?.kind === "question" ? one.holdsUp.total : 0,
    });
  const isShown = !!told,
    toldKey = told?.key ?? "";
  // Its time stands still while one aims at it, has the focus in it, or does
  // not see the page at all.
  const [isAimedAt, setAimedAt] = useState(false),
    [hasFocus, setFocus] = useState(false);
  // What goes is left by neither: no event says so.
  if (!isShown && isAimedAt) setAimedAt(false);
  if (!isShown && hasFocus) setFocus(false);
  const isHidden = useSyncExternalStore(onSeen, () => document.hidden);
  const isHeld = isAimedAt || hasFocus || isHidden;
  /** What is left of the time of this piece of news. */
  const left = useRef({ key: "", time: 0 });
  const go = () => {
    if (!told) return;
    setTold(null);
    onGone(told.news);
  };
  const gone = useEffectEvent(go);
  useEffect(() => {
    if (!isShown || isHeld) return;
    if (left.current.key !== toldKey)
      left.current = { key: toldKey, time: shownFor };
    const from = performance.now(),
      timer = setTimeout(() => gone(), left.current.time);
    return () => {
      clearTimeout(timer);
      left.current.time -= performance.now() - from;
    };
  }, [isShown, isHeld, toldKey]);
  // It goes with the focus in it: the focus goes back to the work.
  const hadFocus = useRef(false);
  useLayoutEffect(() => {
    if (isShown || !hadFocus.current) return;
    hadFocus.current = false;
    if (document.activeElement === document.body)
      document.querySelector("main")?.focus({ preventScroll: true });
  }, [isShown]);
  const inFocus = (isIn: boolean) => {
    hadFocus.current = isIn;
    setFocus(isIn);
  };
  return (
    <section
      className="new-waiting"
      aria-label="New for you"
      data-shown={isShown || undefined}
      onPointerEnter={() => setAimedAt(true)}
      onPointerLeave={() => setAimedAt(false)}
      onFocus={() => inFocus(true)}
      onBlur={() => inFocus(false)}
    >
      <QuestionSign look="yours" />
      {/* Always in the page, so that what comes into it is read out. */}
      <p role="status">
        {told && (
          <span key={told.key}>
            <strong>{told.text}</strong>
            {told.held > 0 && (
              <small>Holds up {counted(told.held, "record", "records")}</small>
            )}
          </span>
        )}
      </p>
      {told && (
        <>
          <Button
            bar
            className="new-look"
            // Whoever types keeps the focus: else the line would move from
            // under the finger before the press is one.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              onLook(told.news.length === 1 ? told.news[0]!.question : "");
              go();
            }}
          >
            {/* All there is of the line while one types on a phone. */}
            <QuestionSign look="yours" />
            <span>Look</span>
          </Button>
          <Button bar className="new-later" onClick={go}>
            Later
          </Button>
        </>
      )}
    </section>
  );
}
