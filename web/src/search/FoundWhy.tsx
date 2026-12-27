// SPDX-License-Identifier: MIT
// The answer to "Why …?" in the search, in place of what was found.
import { useEffect, useRef, useState } from "react";
import type { WhyPage } from "../../../src/studio/questions-protocol";
import { readAddress, type Address } from "../address";
import type { AskedAbout } from "../questions/asked-about";
import { useWhy, WhyPart } from "../questions/WhyPart";
import { follow } from "../Rail";

export interface AskedWhy {
  about: string;
  /** As one calls it. */
  title: string;
}

/** What a question from here is about: what the words were taken for. */
function aboutOf({ is, about, place }: WhyPage): AskedAbout | null {
  if (is === "record") return { of: "record", id: about.replace(/^plan:/, "") };
  return place ? { of: "file", path: place.path, ...place.asks } : null;
}

export function FoundWhy({
  asked: { about, title },
  onAsk,
  onBack,
  onFollow,
}: {
  asked: AskedWhy;
  onAsk: (next: AskedWhy) => void;
  onBack: () => void;
  onFollow: (address: Address) => void;
}) {
  const [again, setAgain] = useState(0);
  const read = useWhy(about, again);
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => answer.current?.focus({ preventScroll: true }), []);
  return (
    <div
      ref={answer}
      className="search-why"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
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
      <button type="button" className="text-link" onClick={onBack}>
        ‹ Back
      </button>
      <h2>Why “{title}”</h2>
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
