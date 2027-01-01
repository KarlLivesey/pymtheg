// SPDX-License-Identifier: MIT
// What a lookup of object producers (object-producers.ts) takes from a
// function's body: what it returns, and what a variable it names is given.
// Nothing else there is followed, so an edit beside these is none for it. A
// write is no part of this: writes are compared as such, for every lookup
// (scoped.ts `scannedSurface`). What an edit changed of it: looked-changes.ts.
import ts from "typescript";
import { placeOf } from "./function-bodies.js";

/** Stands for what a body's functions return; no name is empty. */
export const RETURNS = "";
/** A thing in a file that a lookup rests on. */
export interface LookedPlace {
  readonly file: ts.SourceFile;
  /** The number of an outermost body, -1 for what is outside all of them. */
  readonly body: number;
  /** A variable's name, or `RETURNS`. Outside, a variable whose writes count:
   * all else there is compared as such. */
  readonly item: string;
}
export const OUTSIDE = -1;
const places = new WeakMap<ts.SourceFile, Map<string, LookedPlace>>();
let looking: Set<LookedPlace> | undefined;

function note(node: ts.Node, item: string, outside = RETURNS): void {
  if (!looking) return;
  const { file, body: at } = placeOf(node);
  // A module as a value is what it exports: that stands outside.
  const body = typeof at === "number" ? at : OUTSIDE;
  if (body === OUTSIDE) item = outside;
  const key = `${body} ${item}`;
  const known = places.get(file) ?? new Map<string, LookedPlace>();
  places.set(file, known);
  let place = known.get(key);
  if (!place) known.set(key, (place = { file, body, item }));
  looking.add(place);
}
/** Notes the file of a node a lookup comes to, and what is outside there. */
export const noteFile = (node: ts.Node): void => note(node.getSourceFile(), "");
/** Notes that a lookup asks what a name stands for, where it is written. */
export const noteNamed = (name: ts.Node & { text: string }): void =>
  note(name, name.text);
/** Notes that it asks for all that is written to what is declared there, by its
 * name. A function's name stands around it, and is not its body's. */
export const noteWritten = (declaration: ts.Declaration, name: string): void =>
  note(
    ts.isFunctionDeclaration(declaration) ? declaration.parent : declaration,
    name,
    name,
  );
/** Notes that it asks what a function returns. */
export const noteReturns = (fn: ts.Node): void => note(fn, RETURNS);

/** Runs `run`, collecting what its lookups rest on. */
export function collectLooked<T>(run: () => T): {
  value: T;
  looked: ReadonlySet<LookedPlace>;
} {
  const before = looking;
  const looked = (looking = new Set<LookedPlace>());
  try {
    return { value: run(), looked };
  } finally {
    looking = before;
  }
}
