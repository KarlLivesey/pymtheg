// SPDX-License-Identifier: MIT
// The plan as a map: the roof with names on its slates. A course for each
// group of the open version, for each record with parts and for the rest. The
// chosen record is dark, what goes with it white with lines to it, and all
// else steps back.
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type {
  MapCourse,
  MapSlate,
  MapTies,
  PlanMap as Plan,
  TieKind,
} from "../../../src/shared/plan-map";
import type { SlateKind } from "../../../src/shared/plan-list";
import { writeAddress } from "../address";
import { cutOf, lookOf, type IsYours } from "../plan/slates";
import { follow } from "../Rail";
import { StateMark } from "../ui/StateMark";
import {
  drifted,
  shownItemState,
  waitsForYou,
  type ShownState,
} from "../ui/state";
import { filesCourse } from "./design-files";
import { MapLines } from "./MapLines";
import { namesOn } from "./map-names";
import "../plan/roof.css";

/** Finds a record on the map. */
export const slateOf = (id: string) => `[data-slate="${CSS.escape(id)}"]`;

/** How it goes with the chosen one, said after its name. */
const goesAs: Record<TieKind, string> = {
  needs: "needed by it",
  neededBy: "needs it",
  linked: "connected with it",
  family: "the one is part of the other",
};

export function PlanMap({
  plan,
  chosen,
  ties,
  isYours,
  onChoose,
  onOpen,
  onList,
}: {
  plan: Plan;
  /** The record one looks at. */
  chosen: string | undefined;
  /** What goes with it, once that is read. */
  ties: MapTies | undefined;
  isYours: IsYours;
  onChoose: (id: string) => void;
  /** One whose ID is there twice has no place here. */
  onOpen: (id: string) => void;
  /** To the list of all records, or of one group. */
  onList: (group?: string) => void;
}) {
  const map = useRef<HTMLDivElement>(null);
  const around = ties?.id === chosen ? ties : undefined;
  const courses = useMemo(() => withTies(plan.courses, around), [plan, around]);
  const names = useMemo(() => namesOn(courses, around), [courses, around]);
  const goingWith = new Map(around?.ties.map(({ id, how }) => [id, how]));
  // One stop for Tab: the record one was on, or the chosen one.
  const [at, setAt] = useState<string>();
  const ids = new Set(courses.flatMap(({ slates }) => slates.map((s) => s.id)));
  const [firstOfAll] = ids;
  const stop = [at, chosen, firstOfAll].find(
    (id) => id !== undefined && ids.has(id),
  );
  const others = plan.others + plan.courses.length - courses.length;
  const loose = plan.version ? `Not in ${plan.version.title}` : "No group";
  // As the list says it.
  const ungrouped = courses.some(({ of }) => of === "group")
    ? "No group"
    : (plan.version?.title ?? "No group");
  // What one came to by the search or by a name beside the map is in sight.
  useEffect(() => {
    if (around?.id !== undefined)
      map.current
        ?.querySelector("[aria-current]")
        ?.scrollIntoView({ block: "nearest" });
  }, [around?.id]);
  // A record that gets or loses its name is drawn anew: the focus stays on it.
  const focused = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (!focused.current || document.activeElement !== document.body) return;
    const find = (what: string) =>
      map.current?.querySelector<HTMLElement>(what);
    // One that is gone gives way to the one that Tab leads to.
    (find(slateOf(focused.current)) ?? find('[tabindex="0"]'))?.focus({
      preventScroll: true,
    });
  }, [names]);
  const slate = (one: MapSlate, isFile: boolean) => {
    const { look, word } = lookOf(one, isYours),
      isNamed = names.has(one.id);
    const how = goingWith.get(one.id),
      goes = how && goesAs[how];
    const says = `${one.title}, ${isFile ? one.kind : word}`;
    return (
      <a
        key={one.id}
        href={writeAddress({
          view: "plan",
          // Of two with one ID each has its place in the list alone.
          ...(one.conflict ? {} : { show: "map" }),
          [isFile ? "selected" : "record"]: one.id,
        })}
        className={isNamed ? "map-slate" : `roof-slate ${isFile ? "" : look}`}
        data-slate={one.id}
        data-look={isFile ? "file" : look}
        data-goes={goes ? "" : undefined}
        aria-current={one.id === chosen ? "true" : undefined}
        aria-label={goes ? `${says}, ${goes}` : says}
        data-says={isNamed ? undefined : says}
        title={isNamed ? one.title : undefined}
        style={isNamed ? undefined : toneOf(one.id)}
        tabIndex={one.id === stop ? 0 : -1}
        onFocus={() => {
          focused.current = one.id;
          setAt(one.id);
        }}
        onBlur={({ relatedTarget }) => {
          if (relatedTarget) focused.current = undefined;
        }}
        onClick={(event) =>
          follow(event, () => (one.conflict ? onOpen : onChoose)(one.id))
        }
      >
        {isNamed && (
          <>
            {!isFile && (
              <StateMark state={stateOf(one, isYours)}>{""}</StateMark>
            )}
            <span>{one.title}</span>
            {isFile && <small>{one.kind}</small>}
          </>
        )}
      </a>
    );
  };
  return (
    <div
      ref={map}
      className="plan-map"
      data-chosen={around ? "" : undefined}
      data-large={names.isAll ? undefined : ""}
      role="group"
      aria-label="The plan by its groups"
      onKeyDown={goBetween}
    >
      {courses.map((course) => {
        const named = course.slates.filter(({ id }) => names.has(id)),
          rest = course.slates.filter(({ id }) => !names.has(id)),
          left = course.total - course.slates.length;
        const name =
            course.name || (course.of === "ungrouped" ? ungrouped : loose),
          inGroup: { group?: string } =
            course.of === "group" ? { group: name } : {},
          all = course.total.toLocaleString("en"),
          isFiles = course.id === filesCourse,
          said =
            isFiles || plan.builtUnknown
              ? all
              : `${course.done.toLocaleString("en")} of ${all} done`;
        return (
          <div
            key={course.id}
            role="group"
            className="map-course"
            aria-label={`${name}, ${said}`}
            data-quiet={around && !named.length ? "" : undefined}
          >
            <h2>
              {course.of === "group" ? (
                <a
                  href={writeAddress({ view: "plan", group: name })}
                  onClick={(event) => follow(event, () => onList(name))}
                >
                  {name}
                </a>
              ) : course.of === "part" && !isFiles ? (
                <a
                  href={writeAddress({
                    view: "plan",
                    show: "map",
                    record: course.id,
                  })}
                  onClick={(event) => follow(event, () => onChoose(course.id))}
                >
                  {name}
                </a>
              ) : (
                name
              )}{" "}
              <small>{said}</small>
            </h2>
            <div className="map-slates">
              {named.map((one) => slate(one, isFiles))}
              {rest.length > 0 && (
                <span className="map-rest">
                  {rest.map((one) => slate(one, isFiles))}
                </span>
              )}
              {left > 0 && (
                <a
                  className="map-left"
                  href={writeAddress({ view: "plan", ...inGroup })}
                  onClick={(event) =>
                    follow(event, () => onList(inGroup.group))
                  }
                >
                  {course.slates.length > 0 &&
                    `and ${left.toLocaleString("en")} more `}
                  in the list
                </a>
              )}
            </div>
          </div>
        );
      })}
      {others > 0 && (
        <p className="map-left">
          {others.toLocaleString("en")} more {others === 1 ? "group" : "groups"}
          :{" "}
          <a
            href={writeAddress({ view: "plan" })}
            onClick={(event) => follow(event, () => onList())}
          >
            all records in the list
          </a>
        </p>
      )}
      {around && <MapLines map={map} ties={around} laid={names} />}
    </div>
  );
}

/** With what goes with the chosen record put where it belongs, and itself: of a
 * large plan not all is there. */
function withTies(
  courses: readonly MapCourse[],
  around: MapTies | undefined,
): readonly MapCourse[] {
  if (!around) return courses;
  const { ties, own, id, title, course } = around;
  const all = [
    ...(own ? [{ ...own, id, title, course, ties: ties.length }] : []),
    ...ties,
  ];
  const added = around.courses
    .filter((one) => courses.every((other) => other.id !== one.id))
    .map((one) => ({ ...one, counts: [], slates: [] }));
  return [...courses, ...added].map((one) => {
    const there = new Set(one.slates.map((slate) => slate.id));
    const more = all.filter(
      (slate) => slate.course === one.id && !there.has(slate.id),
    );
    return more.length ? { ...one, slates: [...one.slates, ...more] } : one;
  });
}

/** How a record stands, as the list says it. */
export function stateOf(one: SlateKind, isYours: IsYours): ShownState {
  if (lookOf(one, isYours).look === "waits") return waitsForYou;
  const own = shownItemState(one.state, one.kind);
  return one.drift ? drifted(own) : own;
}

function toneOf(id: string): React.CSSProperties {
  const { tone } = cutOf(id);
  return {
    "--tone": tone ? `var(--slate-${tone + 1})` : "var(--slate)",
  } as React.CSSProperties;
}

/** The arrow keys go along the records, and up and down to what lies
 * nearest in the next row. */
function goBetween(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const from = (event.target as HTMLElement).closest<HTMLElement>(
    "[data-slate]",
  );
  if (!from) return;
  const all = [
    ...event.currentTarget.querySelectorAll<HTMLElement>("[data-slate]"),
  ];
  const place = all.indexOf(from);
  let next: HTMLElement | undefined;
  if (event.key === "ArrowRight") next = all[place + 1];
  else if (event.key === "ArrowLeft") next = all[place - 1];
  else if (event.key === "Home") next = all[0];
  else if (event.key === "End") next = all.at(-1);
  else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const own = from.getBoundingClientRect(),
      down = event.key === "ArrowDown";
    let best = Infinity;
    for (const other of all) {
      const box = other.getBoundingClientRect();
      const away = down ? box.top - own.bottom : own.top - box.bottom;
      if (away < 0) continue;
      const aside = Math.abs(
        (box.left + box.right) / 2 - (own.left + own.right) / 2,
      );
      const far = away * 1000 + aside;
      if (far < best) [best, next] = [far, other];
    }
  } else return;
  event.preventDefault();
  next?.focus();
}
