// SPDX-License-Identifier: MIT
// Asks why, where nothing says it. It goes to anyone: only who decided it knows,
// and that is seldom an agent.
import { useId, useRef, useState } from "react";
import type { AskResult } from "../../../src/studio/questions-protocol";
import { api } from "../api";
import { keepFocus } from "../home/NotRead";
import { Button } from "../ui/Button";
import { withMod } from "../ui/keys";
import { tellDone } from "../ui/undo";
import { withdrawAsked } from "./AskForm";
import { dropWhyDraft, keepWhyDraft, useWhyDraft } from "./answer-drafts";
import type { AskedAbout } from "./asked-about";
import { forWhom } from "./question-words";
import { WhoAreYou } from "./WhoAreYou";
import { useYourName } from "./your-name";

const targets = ["anyone", "person", "agent"];

/** Most letters a question has, and how much of them a name may take. */
const most = 240,
  mostName = 200;
function shortened(name: string) {
  if (name.length <= mostName) return name;
  const start = name.slice(0, mostName),
    end = start.lastIndexOf(" ");
  return `${end > 0 ? start.slice(0, end) : start}…`;
}

/** What a draft belongs to: a symbol by its name in the graph, which stays when
 * its lines change; a line that was typed by its number and its words. */
const keyOf = (
  about: AskedAbout | null,
  title: string,
  symbol: string | undefined,
) =>
  JSON.stringify(
    symbol
      ? ["symbol", symbol, about?.of === "record" ? about.id : ""]
      : !about
        ? ["words", title]
        : about.of === "record"
          ? ["record", about.id]
          : ["file", about.path, about.text ?? "", about.line ?? 0],
  );

/** Whether something was begun about it and not asked yet. */
export const useIsWhyBegun = (about: AskedAbout | null, title: string) =>
  !!useWhyDraft(keyOf(about, title, undefined));

export interface Asked {
  question: string;
  title: string;
}

export function AskWhy({
  title,
  about,
  symbol,
  you: inGit,
  isOpen,
  isSaid,
  onOpen,
  onAsked,
  onTakenBack,
}: {
  title: string;
  /** Null: a question about nothing in the project. */
  about: AskedAbout | null;
  /** The symbol it is about, as the graph calls it. */
  symbol: string | undefined;
  /** Git's name for whoever is here. */
  you: string | null;
  isOpen: boolean;
  /** Something says why: only what was begun is gone on with. */
  isSaid: boolean;
  onOpen: (isOpen: boolean) => void;
  onAsked: (asked: Asked) => void;
  onTakenBack: () => void;
}) {
  const id = useId(),
    name = useYourName();
  /** Who Git says one is, and what it is about, from when it was opened. */
  const [begun, setBegun] = useState<
      | {
          you: string | null;
          about: AskedAbout | null;
          key: string;
        }
      | undefined
    >(() =>
      isOpen
        ? { you: inGit, about, key: keyOf(about, title, symbol) }
        : undefined,
    ),
    [isEmptied, setEmptied] = useState(false),
    [isSaving, setSaving] = useState(false),
    [trouble, setTrouble] = useState("");
  const form = useRef<HTMLFormElement>(null);
  // What one writes stays in this tab until it is asked.
  const subject = isOpen && begun ? begun.about : about,
    now = keyOf(about, title, symbol),
    key = isOpen && begun ? begun.key : now,
    draft = useWhyDraft(key);
  const [chosen, setTarget] = useState("anyone"),
    target = draft?.target ?? chosen;
  // Until somebody changes it, it goes by what the thing is called now.
  const called = `Why ${subject ? "is " : ""}“${shortened(title)}”`,
    words = isEmptied
      ? ""
      : (draft?.words ?? called + (subject ? " as it is?" : "?"));
  if (!isOpen && isSaid && !draft) return null;
  if (!isOpen)
    return (
      <Button
        autoFocus={!!begun}
        onClick={() => {
          setBegun({ you: inGit, about, key: now });
          setEmptied(false);
          onOpen(true);
        }}
      >
        {draft ? "Go on with your question" : "Ask why"}
      </Button>
    );
  const you = begun?.you;
  if (!you && !name)
    return <WhoAreYou before="" onNamed={() => {}} autoFocus />;
  const own = words.trim();
  function failed(why: string) {
    setTrouble(why);
    // Nobody sees it here any more.
    if (!form.current)
      tellDone({
        text: `${why} It is kept: Why “${shortened(title)}”.`,
        here: () => false,
      });
  }
  async function send() {
    if (!own || isSaving) return;
    setSaving(true);
    setTrouble("");
    // Sent again after a lost answer, or a reload, it is the same question.
    const sending = {
      words,
      target,
      asKey: draft?.asKey ?? crypto.randomUUID(),
    };
    keepWhyDraft(key, sending);
    try {
      const result = (await api("questions/ask", {
        ask: {
          title: own,
          for: target,
          about: subject ? [subject] : [],
        },
        key: sending.asKey,
        ...(you ? {} : { by: name }),
      })) as AskResult;
      // Asked, it stands here as not decided yet.
      if ("refused" in result) failed(result.message);
      else {
        dropWhyDraft(key, sending);
        const at = form.current?.closest("section")?.parentElement;
        const { question, already } = result.saved;
        tellDone({
          text: already ? "That is asked already" : `Asked: ${own}`,
          undo: already
            ? undefined
            : async () => {
                await withdrawAsked(question, you ? undefined : name);
                onTakenBack();
              },
          here: () => !!at?.getClientRects().length,
        });
        onAsked({ question, title: own });
      }
    } catch (error) {
      failed(
        `Not asked: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <form
      ref={(node) => {
        form.current = node;
        const leave = keepFocus(node);
        return () => {
          form.current = null;
          leave();
        };
      }}
      className="why-ask"
      aria-busy={isSaving}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || isSaving) return;
        // What was written stays for when it is opened again.
        event.stopPropagation();
        onOpen(false);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <label htmlFor={id}>Your question</label>
      <textarea
        id={id}
        className="text-input"
        rows={2}
        maxLength={most}
        autoFocus
        value={words}
        readOnly={isSaving}
        onChange={(event) => {
          const next = event.target.value.replace(/\n/g, " ");
          setEmptied(!next);
          keepWhyDraft(key, { words: next, target });
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey))
            return;
          event.preventDefault();
          void send();
        }}
      />
      {trouble && <p role="alert">{trouble}</p>}
      <div>
        <label>
          To{" "}
          <select
            className="text-input"
            value={target}
            onChange={({ target: { value } }) => {
              setTarget(value);
              if (draft)
                keepWhyDraft(key, { words: draft.words, target: value });
            }}
          >
            {targets.map((one) => (
              <option key={one} value={one}>
                {forWhom(one)}
              </option>
            ))}
          </select>
        </label>
        <span className="why-quiet">All who have the project read it.</span>
        <Button onClick={() => onOpen(false)}>Cancel</Button>
        <Button
          type="submit"
          look={own ? "primary" : "secondary"}
          reason={isSaving ? "Asking…" : own ? undefined : "Write it first"}
          title={withMod("Enter")}
        >
          Ask
        </Button>
      </div>
    </form>
  );
}
