// SPDX-License-Identifier: MIT
/** A finding of a design's check, with what it is about. In a file of its own:
 * the code graph hashes identity.ts with each language, so a change there
 * reads everybody's code again. */
import {
  finding as plainFinding,
  type Finding as PlainFinding,
  type Span,
} from "./identity.js";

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
  B018:
    | {
        kind: "not-tried";
        name: string;
        /** The operation that works outside of the design, or the reason in
         * words. */
        because: { operation: string } | { reason: string };
      }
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
  };
  U001: { kind: "undecided"; what: string };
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
