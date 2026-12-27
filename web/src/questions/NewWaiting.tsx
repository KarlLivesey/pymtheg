// SPDX-License-Identifier: MIT
// The line that says something new waits: at the lower edge, for a while, and
// without taking the focus. The number at Home stays when it goes.
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { QuestionPage } from "../../../src/studio/questions-protocol";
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
  onGone: () => void;
}) {
  const only = news.length === 1 ? news[0]!.question : "";
  const as = asYou(useYourName());
  // Something else is said: it is told anew, and the older is not shown.
  const key = news.map((one) => `${one.question} ${one.said}`).join();
  const read = useRead<QuestionPage>(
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
      ? `${news.length} new questions`
      : only && read.error
        ? "A new question"
        : "";
  const held = one?.holdsUp.total ?? 0;
  const isShown = !!text;
  // Its time stands still while one aims at it, has the focus in it, or does
  // not see the page at all.
  const [isAimedAt, setAimedAt] = useState(false),
    [hasFocus, setFocus] = useState(false);
  const isHidden = useSyncExternalStore(onSeen, () => document.hidden);
  const isHeld = isAimedAt || hasFocus || isHidden;
  /** What is left of the time of this piece of news. */
  const left = useRef({ key: "", time: 0 });
  const gone = useEffectEvent(onGone);
  const line = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!isShown || isHeld) return;
    if (left.current.key !== key) left.current = { key, time: shownFor };
    const from = performance.now(),
      timer = setTimeout(() => gone(), left.current.time);
    return () => {
      clearTimeout(timer);
      left.current.time -= performance.now() - from;
    };
  }, [isShown, isHeld, key]);
  /** It goes with the focus in it: the focus goes back to the work. */
  const leave = (go: () => void) => {
    const inside = line.current?.contains(document.activeElement);
    setAimedAt(false);
    setFocus(false);
    go();
    if (inside) document.querySelector("main")?.focus({ preventScroll: true });
  };
  return (
    <section
      ref={line}
      className="new-waiting"
      aria-label="New for you"
      data-shown={isShown || undefined}
      onPointerEnter={() => setAimedAt(true)}
      onPointerLeave={() => setAimedAt(false)}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
    >
      <QuestionSign look="yours" />
      {/* Always in the page, so that what comes into it is read out. */}
      <p role="status">
        {isShown && (
          <span key={key}>
            <strong>{text}</strong>
            {held > 0 && (
              <small>Holds up {counted(held, "record", "records")}</small>
            )}
          </span>
        )}
      </p>
      {isShown && (
        <>
          <Button
            bar
            className="new-look"
            onClick={() =>
              leave(() => {
                onLook(only);
                onGone();
              })
            }
          >
            {/* All there is of the line while one types on a phone. */}
            <QuestionSign look="yours" />
            <span>Look</span>
          </Button>
          <Button bar className="new-later" onClick={() => leave(onGone)}>
            Later
          </Button>
        </>
      )}
    </section>
  );
}
