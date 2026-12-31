// SPDX-License-Identifier: MIT
// The rail: the five places, and at its foot what concerns the whole of
// Studio. It folds to its signs (remembered). On a phone it is a bar at the
// bottom: all five places in reach of the thumb and in sight, which a drawer
// would hide; the foot is one menu there.
import { useState, useSyncExternalStore, type ReactNode } from "react";
import mark from "../../assets/icon.svg";
import { places, writeAddress, type Place } from "./address";
import { keepPreference, savedPreference } from "./preferences";
import { IconButton } from "./ui/IconButton";
import { Menu } from "./ui/Menu";
import { RunSign, type RunSaid } from "./RunMark";
import { WaitsCount } from "./ui/WaitsCount";
import { placeKeys } from "./useStudioKeys";
import "./rail.css";

const sign = (path: ReactNode) => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    {path}
  </svg>
);
export const signs: Record<Place, ReactNode> = {
  home: sign(<path d="M2 7.5 8 2.5l6 5V14H9.8v-4H6.2v4H2z" />),
  plan: sign(
    <>
      <circle cx="3.5" cy="4" r="1.5" />
      <circle cx="3.5" cy="12" r="1.5" />
      <path d="M8 4h6M8 8h6M8 12h6" />
    </>,
  ),
  documents: sign(<path d="M3.5 1.8h6l3 3v9.4h-9zM5.8 7.5h4.4M5.8 10.5h4.4" />),
  designs: sign(<path d="M5.5 3.5 2 8l3.5 4.5M10.5 3.5 14 8l-3.5 4.5" />),
  code: sign(
    <>
      <circle cx="8" cy="3.2" r="1.7" />
      <circle cx="3.5" cy="12.5" r="1.7" />
      <circle cx="12.5" cy="12.5" r="1.7" />
      <path d="M7.2 4.8 4.3 11M8.8 4.8l2.9 6.2" />
    </>,
  ),
};
export const placeNames: Record<Place, string> = {
  home: "Home",
  plan: "Plan",
  documents: "Documents",
  designs: "Designs",
  code: "Code",
};

/** Unset, it follows the width of the window. */
const readFolded = () => savedPreference("rail") ?? null;
const narrow = window.matchMedia("(max-width: 1200px)");
const onWidth = (notify: () => void) => {
  narrow.addEventListener("change", notify);
  return () => narrow.removeEventListener("change", notify);
};

export function Rail({
  project,
  title,
  current,
  waits,
  run,
  inert,
  onGo,
  foot,
}: {
  /** Its name; none before it is read. */
  project: string;
  /** The project's full path or name, shown on its name. */
  title: string | undefined;
  current: Place;
  /** How many questions wait for whoever is here. */
  waits: number;
  /** A check whose words have no place in the header of a phone. */
  run: RunSaid | undefined;
  inert: boolean;
  onGo: (place: Place) => void;
  foot: readonly {
    label: string;
    /** It waits for an answer: the phone's menu says so. */
    asks?: boolean;
    key?: string;
    icon: ReactNode;
    onSelect: () => void;
  }[];
}) {
  const [chosen, setChosen] = useState(readFolded);
  const small = useSyncExternalStore(onWidth, () => narrow.matches);
  const folded = chosen === null ? small : chosen === "folded";
  return (
    <nav
      className={`rail ${chosen === null ? "auto" : ""} ${folded ? "folded" : ""}`}
      aria-label="Studio"
      inert={inert}
    >
      <a
        href={writeAddress({ view: "home" })}
        className="rail-project"
        aria-label={project ? `Pymtheg, ${project}: Home` : "Pymtheg: Home"}
        title={title}
        onClick={(event) => follow(event, () => onGo("home"))}
      >
        <img className="brand-mark" src={mark} alt="" />
        <span className="rail-name project-title">{project}</span>
      </a>
      <div className="rail-places">
        {places.map((place) => (
          <a
            key={place}
            href={writeAddress({ view: place })}
            aria-label={placeNames[place]}
            aria-current={current === place ? "page" : undefined}
            title={`${placeNames[place]} (G ${placeKeys[place]})`}
            aria-description={
              place === "home" && waits
                ? waits === 1
                  ? "1 waits for you"
                  : `${waits} wait for you`
                : place === "designs"
                  ? run?.whole
                  : undefined
            }
            onClick={(event) => follow(event, () => onGo(place))}
          >
            {signs[place]}
            <span className="rail-name">{placeNames[place]}</span>
            {place === "home" && <WaitsCount waits={waits} />}
            {place === "designs" && run && (
              <span className="rail-run">
                <RunSign tone={run.mark.tone} />
              </span>
            )}
          </a>
        ))}
      </div>
      <div className="rail-foot">
        {foot.map(({ label, key, icon, onSelect }) => (
          <button
            key={label}
            type="button"
            title={key ? `${label} (${key})` : label}
            aria-label={label}
            onClick={onSelect}
          >
            {icon}
            <span className="rail-name">{label}</span>
          </button>
        ))}
        <IconButton
          className="rail-fold"
          label={folded ? "Unfold the rail" : "Fold the rail"}
          aria-expanded={!folded}
          onClick={() => {
            const next = folded ? "open" : "folded";
            setChosen(next);
            keepPreference("rail", next);
          }}
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path d={folded ? "M6 4l4 4-4 4" : "M10 4 6 8l4 4"} />
          </svg>
        </IconButton>
      </div>
      <Menu
        className="rail-more"
        hasArrow={false}
        label={
          <>
            {sign(<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />)}
            <span>
              More<span className="sr-only"> of Studio</span>
              {foot.some(({ asks }) => asks) && (
                <>
                  {" "}
                  <span className="asks">!</span>
                  <span className="sr-only">, a question waits for you</span>
                </>
              )}
            </span>
          </>
        }
        items={foot.map(({ label, onSelect }) => ({ label, onSelect }))}
      />
    </nav>
  );
}

/** A plain click stays in this tab; any other is the browser's own. */
export function follow(event: React.MouseEvent, go: () => void) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  go();
}

export const footSigns = {
  say: sign(<path d="M3.5 14.2V2.8h9.2l-2 3.1 2 3.1H3.5" />),
  agent: sign(<path d="M6 2v3M10 2v3M4 5h8v3.5a4 4 0 0 1-8 0zM8 12.5V15" />),
  settings: sign(
    <>
      <path d="M2 4.5h7M12.5 4.5H14M2 11.5h1.5M7 11.5h7" />
      <circle cx="10.7" cy="4.5" r="1.7" />
      <circle cx="5.2" cy="11.5" r="1.7" />
    </>,
  ),
  guide: sign(
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M6.2 6.3a1.9 1.9 0 1 1 2.5 2c-.5.2-.7.5-.7 1.1M8 11.4v.2" />
    </>,
  ),
};
