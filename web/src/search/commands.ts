// SPDX-License-Identifier: MIT
// What Studio can do, as lines of the search over everything: each command
// is one that a button or menu has already, under the same name.
import { places, type Place } from "../address";
import { placeNames } from "../Rail";
import { chooseTheme } from "../theme";
import { placeKeys } from "../useStudioKeys";
import { commandRow, type FoundRow } from "./found-rows";

export interface CommandActions {
  go: (place: Place) => void;
  showInPlan: (view: "versions" | "attention" | "next" | "changes") => void;
  showMap: () => void;
  newRecord: () => void;
  newDesign: () => void;
  /** Absent while there is no design file, or a check is at work. */
  check: (() => void) | undefined;
  /** Absent when nothing is unsaved. */
  save: (() => void) | undefined;
  reindex: () => void;
  settings: () => void;
  setup: (() => void) | undefined;
  connect: () => void;
  keys: () => void;
  guide: () => void;
}

/** All of them, and those for the place shown, which come first there. */
export function studioCommands(
  place: Place,
  act: CommandActions,
): { all: FoundRow[]; here: FoundRow[] } {
  const optional = (
    name: string,
    run: (() => void) | undefined,
    more?: Parameters<typeof commandRow>[2],
  ) => (run ? [commandRow(name, run, more)] : []);
  const record = commandRow("New record", act.newRecord, {
    also: ["add record", "create record"],
  });
  const design = commandRow("New design", act.newDesign, {
    also: ["add design file", "create design"],
  });
  const check = optional("Check this design", act.check, {
    keys: "Ctrl / ⌘ Enter",
    also: ["run check"],
  });
  const save = optional("Save this design", act.save, {
    keys: "Ctrl / ⌘ S",
  });
  const map = commandRow("Show the map of the plan", act.showMap, {
    also: ["design graph"],
  });
  const attention = commandRow(
    "Show what needs attention",
    () => act.showInPlan("attention"),
    { also: ["drift", "open work"] },
  );
  const next = commandRow("Show what can be built next", () =>
    act.showInPlan("next"),
  );
  const versions = commandRow("Show the versions", () =>
    act.showInPlan("versions"),
  );
  const reindex = commandRow("Reindex code", act.reindex, {
    also: ["index code again", "refresh code"],
  });
  const theme = (["dark", "light", "system"] as const).map((name) =>
    commandRow(
      `${name[0]!.toUpperCase()}${name.slice(1)} theme`,
      () => chooseTheme(name),
      { also: [`theme ${name}`, `colours ${name}`] },
    ),
  );
  const go = places
    .filter((to) => to !== place)
    .map((to) =>
      commandRow(`Go to ${placeNames[to]}`, () => act.go(to), {
        keys: `G ${placeKeys[to]}`,
        also: [placeNames[to]],
      }),
    );
  const here: Record<Place, FoundRow[]> = {
    home: [record, next, attention],
    plan: [record, next, attention, map],
    documents: [record, attention],
    designs: [...check, ...save, design],
    code: [reindex, map, record],
  };
  return {
    here: here[place],
    all: [
      record,
      design,
      ...check,
      ...save,
      reindex,
      map,
      next,
      attention,
      versions,
      commandRow("Show the history of the plan", () =>
        act.showInPlan("changes"),
      ),
      ...go,
      ...theme,
      commandRow("Settings", act.settings, { also: ["preferences"] }),
      ...optional("Project setup", act.setup, { also: ["trust"] }),
      commandRow("Connect agent", act.connect, { also: ["mcp"] }),
      commandRow("List of keys", act.keys, {
        keys: "?",
        also: ["shortcuts", "keyboard"],
      }),
      commandRow("Guide", act.guide, { also: ["help"] }),
    ],
  };
}
