// SPDX-License-Identifier: MIT
/** A finding of a design's check, with what it is about. In a file of its own:
 * the code graph hashes identity.ts with each language, so a change there
 * reads everybody's code again. */
import {
  finding as plainFinding,
  type Finding as PlainFinding,
  type Span,
} from "./identity.js";

/** The input with the most values to try. */
export interface Widest {
  name: string;
  values: number;
}
/** Why a flow or machine cannot be tried out: the operation that works outside
 * of the design; more states, or more ways to put its inputs together, than
 * are gone through; an input, or what an operation gives back, that alone would
 * be put together out of so many parts, before a condition is looked at; or that something it is made of is wrong or open. */
export type Untried =
  | { operation: string }
  /** `hasLoops`: no input has more than one value, and it has loops. */
  | { states: number; widest?: Widest; hasLoops?: true }
  | { inputs: number; widest?: Widest }
  | { things: number; of: string; isGivenBack: boolean }
  | { isUnsettled: true };
interface NotTried {
  kind: "not-tried";
  name: string;
  because: Untried | { reason: string };
}
/** What a finding is about, as data, by its code: what a person reads is made
 * of it (reporting/explain-about.ts). It holds only what the finder knows, each
 * part true wherever it is given; what is not known is left out. The message is
 * for agents and other tools and is never taken apart for its names. */
interface AboutByCode {
  W001: {
    kind: "repeated-call";
    calls: string;
    /** In how many places the flow writes it in the same words; where it is
     * one, that stands in a loop. */
    places: number;
    /** It is given the same and answers the same, each time. */
    isSame: boolean;
  };
  B010: {
    kind: "broken-rule";
    rule: string;
    /** No way there has fewer steps. The steps are the finding's path. */
    isShortest: boolean;
    /** What the rule speaks of, as it is then and as the design writes it. */
    then: { name: string; value: string | boolean }[];
  };
  B015: {
    kind: "never-comes";
    rule: string;
    /** So many steps, the last ones, come again and again; without it nothing
     * more can happen after the last. */
    repeats?: number;
  };
  /** Every state was tried, and in none was what the rule waits for. */
  B016: { kind: "never-asked"; rule: string };
  B018:
    | NotTried
    | {
        kind: "stops-at";
        name: string;
        /** The kind of statement that cannot be tried out. */
        statement: string;
      };
  O004:
    | {
        kind: "left-open";
        /** What it is called and of which resource it is, and in what it
         * lives. */
        name: string;
        resource: string;
        within: string;
        /** The name is that of a result, in which it can be. */
        inResult?: true;
        /** The name is that of a list, each of which has to be settled. */
        isSome: boolean;
        /** The states it may still be in, as far as the check sees, and those
         * in which it is settled. */
        states: string[];
        settled: string[];
        /** Where that is: what is given back there, where that has a name. */
        at: {
          exit: "return" | "error" | "cancel" | "end" | "block" | "round";
          gives?: string;
        };
      }
    | {
        kind: "thrown-away";
        calls: string;
        /** Of which resource it is, or what it holds: each of a list, or the
         * one in a result. */
        resource: string;
        isSome: boolean;
        inResult?: true;
        settled: string[];
      };
  K002: {
    kind: "over-budget";
    name: string;
    metric: string;
    /** As the design writes it, and what the check counts, which the work never
     * exceeds and need not reach; times with their units. */
    allowed: string;
    work: string;
    /** Inputs that the flow can be given, and what both are with them. Left
     * out where it does not hang on an input. */
    example?: {
      inputs: { name: string; value: string }[];
      work: string;
      allowed: string;
    };
  };
  U001: { kind: "undecided"; what: string };
  /** A value is called as an outcome of that type is. */
  N001: { kind: "covers-outcome"; name: string; type: string };
  N002:
    | {
        kind: "not-declared";
        name: string;
        /** One that is declared and is written much like it. */
        near?: string;
        /** Another file that was read and has what is looked for under that
         * name, as an import here has to write it. */
        file?: string;
      }
    | { kind: "declared-often"; name: string; times: number }
    /** A member of a type that holds a value, written without one. */
    | { kind: "needs-value"; name: string; type?: string }
    /** It may be in a text that cannot be read. */
    | { kind: "not-found-yet"; name: string };
  K006: {
    kind: "not-compared";
    name: string;
    metric: string;
    allowed: string;
    /** What the check counts, where it can count all of it. */
    work?: string;
    /** Sizes in it that nothing bounds. */
    open: string[];
    /** Those that only their type bounds, which the count does not take. */
    byType?: { name: string; most: string }[];
  };
  B001: NotTried;
  E001: {
    kind: "not-in-expression";
    name: string;
    isFlow: boolean;
    /** The rule that calls it. */
    rule?: string;
    /** The call as it is written, where a flow could make it as a step. */
    step?: string;
  };
  E002: {
    kind: "effect-not-named";
    name: string;
    isRule: boolean;
    effect: string;
    /** The operation that has it, where another is called for it. */
    from?: string;
  };
  L003: {
    kind: "file-left-out";
    file: string;
    because: string;
    /** Some of it was read, and what was found there counts. */
    isPart?: true;
  };
  P002: {
    kind: "not-read";
    /** The first and the last line of what was left out for it. */
    from: number;
    to: number;
    /** The line it is in. */
    at: number;
    /** The one sign that is surely missing, and where. */
    missing?: string;
    /** Nothing in the file could be read. */
    isAll?: true;
  };
  T002:
    | {
        kind: "wrong-type";
        wanted: string;
        got: string;
        /** It is what a subtraction gives. */
        isSubtraction?: true;
      }
    | {
        kind: "out-of-range";
        value: string;
        range: string;
        from: string;
        to: string;
      };
}
export type FindingAbout = AboutByCode[keyof AboutByCode];
/** What a finding of this code can be about: nothing for a code without. */
export type AboutFor<C extends string> = C extends keyof AboutByCode
  ? AboutByCode[C]
  : never;
export interface Finding extends PlainFinding {
  about?: FindingAbout;
  /** It rests on a declaration in which something is wrong. Whether it is
   * still there when that is mended is not known. */
  follows?: true;
}
export function finding<C extends string>(
  code: C,
  message: string,
  span: Span,
  severity?: Finding["severity"],
  related?: Span[],
  path?: string[],
  about?: AboutFor<C>,
): Finding {
  return {
    ...plainFinding(code, message, span, severity, related, path),
    ...(about && { about }),
  };
}
