// SPDX-License-Identifier: MIT
// The answer to "Why …?" in the search, in place of what was found.
import { useEffect, useId, useRef, useState } from "react";
import { readAddress, type Address } from "../address";
import { aboutOf } from "../questions/asked-about";
import { useWhy, WhyPart } from "../questions/WhyPart";
import { follow } from "../Rail";

export interface AskedWhy {
  about: string;
  /** As one calls it. */
  title: string;
}

export function FoundWhy({
  asked: { about, title },
  onAsk,
  onBack,
  onFollow,
  onType,
}: {
  asked: AskedWhy;
  onAsk: (next: AskedWhy) => void;
  onBack: () => void;
  onFollow: (address: Address) => void;
  /** One goes on typing: it belongs to the search. */
  onType: () => void;
}) {
  const [again, setAgain] = useState(0);
  const read = useWhy(about, again);
  const id = useId();
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => answer.current?.focus({ preventScroll: true }), []);
  return (
    <div
      ref={answer}
      className="search-why"
      role="group"
      aria-labelledby={id}
      tabIndex={-1}
      onKeyDown={(event) => {
        const { key, target, currentTarget } = event;
        const isTyped = key.length === 1 && key !== " ";
        if (isTyped && target === currentTarget)
          if (!event.ctrlKey && !event.metaKey && !event.altKey) onType();
        if (key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}
      onClick={(event) => {
        const link = (event.target as Element).closest("a");
        const address = link && readAddress(link.hash);
        if (address) follow(event, () => onFollow(address));
      }}
    >
      <button type="button" className="button way-back" onClick={onBack}>
        ← Back
      </button>
      <h2 id={id}>Why “{title}”</h2>
      <WhyPart
        read={read}
        title={title}
        about={read.value && aboutOf(read.value)}
        heading={null}
        onAsk={(fit) => onAsk({ about: fit.id, title: fit.title })}
        onAgain={() => setAgain((n) => n + 1)}
      />
    </div>
  );
}
