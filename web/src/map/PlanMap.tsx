// SPDX-License-Identifier: MIT
// The plan as a map: the roof with names on its slates. What is in the open
// version comes first, a course for each of its groups; then, for each record
// with parts and for the rest, what is not in it. The chosen record is dark,
// what goes with it white with lines to it, and all else steps back.
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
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
import { MapLines } from "./MapLines";
import { rowOf, rowsOf } from "./map-lines";
import { namesInLine, namesOn } from "./map-names";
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
  const bands =
    plan.version &&
    bandsOf(courses, plan.version, {
      // Of a plan with more courses than these the sums are not known.
      isAll: others === 0,
      isBuiltKnown: !plan.builtUnknown,
    });
  const width = useWidth(map, !!around && !names.isAll),
    laid = useMemo(() => ({ names, width }), [names, width]);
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
  /** Large with its name on it, or a small slate, alone or before its name. */
  const slate = (one: MapSlate, isFile: boolean, isInLine = false) => {
    const { look, word } = lookOf(one, isYours),
      isNamed = names.has(one.id);
    const how = goingWith.get(one.id),
      goes = how && goesAs[how];
    const says = `${one.title}, ${isFile ? one.kind : word}`,
      small = `roof-slate ${isFile ? "" : look}`;
    return (
      <a
        key={one.id}
        href={writeAddress({
          view: "plan",
          // Of two with one ID each has its place in the list alone.
          ...(one.conflict ? {} : { show: "map" }),
          [isFile ? "selected" : "record"]: one.id,
        })}
        className={isNamed ? "map-slate" : isInLine ? "map-name" : small}
        data-slate={one.id}
        data-look={isFile ? "file" : look}
        data-goes={goes ? "" : undefined}
        aria-current={one.id === chosen ? "true" : undefined}
        aria-label={goes ? `${says}, ${goes}` : says}
        data-says={isNamed || isInLine ? undefined : says}
        title={isNamed ? one.title : isInLine ? says : undefined}
        style={isNamed || isInLine ? undefined : toneOf(one.id)}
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
        {isInLine && (
          <>
            <span className={small} style={toneOf(one.id)} />
            <span>{one.title}</span>
          </>
        )}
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
        const lined = width ? namesInLine(named, rest, width) : 0;
        const band = bands?.get(course.id),
          Heading = bands ? "h3" : "h2";
        const name =
            course.name ||
            (course.of === "ungrouped"
              ? ungrouped
              : plan.version
                ? "Part of nothing"
                : "No group"),
          inGroup: { group?: string } =
            course.of === "group" ? { group: name } : {},
          all = course.total.toLocaleString("en"),
          isFiles = course.of === "files",
          count =
            isFiles || plan.builtUnknown
              ? all
              : `${course.done.toLocaleString("en")} of ${all} done`,
          // A group of the version can have the same name.
          said = course.record && course.isOpen ? `${count}, no group` : count;
        return (
          <Fragment key={course.id}>
            {band && (
              <h2 className="map-band">
                <span>
                  {band.name} <small>{band.said}</small>
                </span>
              </h2>
            )}
            <div
              role="group"
              className="map-course"
              aria-label={`${name}, ${said}`}
              data-quiet={around && !named.length ? "" : undefined}
            >
              {/* The design files are named by what stands above them. */}
              {isFiles && band ? (
                <span />
              ) : (
                <Heading>
                  {course.of === "group" ? (
                    <a
                      href={writeAddress({ view: "plan", group: name })}
                      onClick={(event) => follow(event, () => onList(name))}
                    >
                      {name}
                    </a>
                  ) : course.record !== undefined ? (
                    <a
                      href={writeAddress({
                        view: "plan",
                        show: "map",
                        record: course.record,
                      })}
                      onClick={(event) =>
                        follow(event, () => onChoose(course.record!))
                      }
                    >
                      {name}
                    </a>
                  ) : (
                    name
                  )}{" "}
                  <small>{said}</small>
                </Heading>
              )}
              <div className="map-slates">
                {named.map((one) => slate(one, isFiles))}
                {rest.length > 0 && (
                  <span className="map-rest">
                    {rest.map((one, i) => slate(one, isFiles, i < lined))}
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
          </Fragment>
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
      {around && <MapLines map={map} ties={around} laid={laid} />}
    </div>
  );
}

/** What stands above the first course of each part of the map: the open
 * version, what is not in it, and what is no part of the plan. */
function bandsOf(
  courses: readonly MapCourse[],
  { id, title }: NonNullable<Plan["version"]>,
  { isAll, isBuiltKnown }: { isAll: boolean; isBuiltKnown: boolean },
): ReadonlyMap<string, { name: string; said: string }> {
  const parts = [
    {
      name: title && title !== id ? `${id} ${title}` : id,
      of: courses.filter((course) => partOf(course) === 0),
    },
    {
      name: `Not in ${id}`,
      of: courses.filter((course) => partOf(course) === 1),
    },
    {
      name: "Design files",
      of: courses.filter((course) => partOf(course) === 2),
    },
  ];
  return new Map(
    parts.flatMap(({ name, of }) => {
      const [first] = of,
        sum = (what: "done" | "total") =>
          of.reduce((n, course) => n + course[what], 0).toLocaleString("en");
      if (!first) return [];
      const said =
        first.of === "files"
          ? sum("total")
          : !isAll
            ? ""
            : isBuiltKnown
              ? `${sum("done")} of ${sum("total")} done`
              : sum("total");
      return [[first.id, { name, said }]];
    }),
  );
}

/** How wide the courses are, while somebody asks. */
function useWidth(map: RefObject<HTMLElement | null>, isAsked: boolean) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const course = isAsked && map.current?.querySelector(".map-slates");
    if (!course) return;
    const seen = new ResizeObserver(([entry]) =>
      setWidth(Math.floor(entry!.contentRect.width)),
    );
    seen.observe(course);
    return () => seen.disconnect();
  }, [map, isAsked]);
  return isAsked ? width : 0;
}

/** The parts of the map in their order: what is in the open version, what is
 * not, and the design files. */
const partOf = ({ isOpen, of }: MapCourse) =>
  of === "files" ? 2 : isOpen ? 0 : 1;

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
  // One that comes with it stands in its own part of the map, not at the end.
  const inOrder = [...courses, ...added].toSorted(
    (a, b) => partOf(a) - partOf(b),
  );
  return inOrder.map((one) => {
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
    // Of the next row, whatever the height of its slates, the one nearest.
    const boxes = all.map((one) => one.getBoundingClientRect()),
      rows = rowsOf(
        boxes.map(({ left, right, top, bottom }) => ({
          left,
          right,
          top,
          bottom,
        })),
      ),
      own = boxes[place]!,
      row = rowOf(rows, own) + (event.key === "ArrowDown" ? 1 : -1);
    let nearest = Infinity;
    for (const [i, box] of boxes.entries()) {
      const aside = Math.abs(box.left + box.right - own.left - own.right);
      if (aside < nearest && rowOf(rows, box) === row)
        [nearest, next] = [aside, all[i]];
    }
  } else return;
  event.preventDefault();
  next?.focus();
}
