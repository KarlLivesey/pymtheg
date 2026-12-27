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
import { withdrawAsked } from "./AskDialog";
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

export function AskWhy({
  title,
  about,
  you: inGit,
  isOpen,
  onOpen,
  onAsked,
  onTakenBack,
}: {
  title: string;
  about: AskedAbout;
  /** Git's name for whoever is here. */
  you: string | null;
  isOpen: boolean;
  onOpen: (isOpen: boolean) => void;
  onAsked: () => void;
  onTakenBack: () => void;
}) {
  const id = useId(),
    name = useYourName();
  const [written, setWritten] = useState<string>(),
    [target, setTarget] = useState("anyone");
  // Until somebody changes it, it goes by what the thing is called now.
  const words = written ?? `Why is “${shortened(title)}” as it is?`;
  /** Who Git says one is, from when it was opened. */
  const [you, setYou] = useState<string | null>(),
    [isSaving, setSaving] = useState(false),
    [trouble, setTrouble] = useState("");
  const form = useRef<HTMLFormElement>(null);
  if (!isOpen)
    return (
      <Button
        autoFocus={you !== undefined}
        onClick={() => {
          setYou(inGit);
          onOpen(true);
        }}
      >
        Ask why
      </Button>
    );
  if (!you && !name)
    return <WhoAreYou before="" onNamed={() => {}} autoFocus />;
  const own = words.trim();
  async function send() {
    if (!own || isSaving) return;
    setSaving(true);
    setTrouble("");
    try {
      const result = (await api("questions/ask", {
        ask: { title: own, for: target, about: [about] },
        ...(you ? {} : { by: name }),
      })) as AskResult;
      // Asked, it stands here as not decided yet.
      if ("refused" in result) setTrouble(result.message);
      else {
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
        onAsked();
      }
    } catch (error) {
      setTrouble(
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
        return keepFocus(node);
      }}
      className="why-ask"
      aria-busy={isSaving}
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
        onChange={(event) => setWritten(event.target.value.replace(/\n/g, " "))}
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
            onChange={(event) => setTarget(event.target.value)}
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
