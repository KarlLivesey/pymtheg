// SPDX-License-Identifier: MIT
// Why it is not known where a link in the code leads, in words for whoever
// does not know the analysis's terms. They say what is not known and claim no
// more; terms that mean the same to a person have the same words.

export interface NotKnownWords {
  why: string;
  /** What can be done about it, where something can. */
  help?: string;
  /** The analysis's own terms, for who wants to look closer. */
  terms: readonly string[];
}

const install = "Install the project's packages, then read the code again.";
/** By language, where that is one command, which runs only where it is said to
 * be missing (`commandFor`). */
const commands: Record<string, string> = {
  go: "go mod download",
  rust: "cargo fetch",
};
export const commandFor = (language: string | null) =>
  language !== null && Object.hasOwn(commands, language)
    ? commands[language]
    : undefined;
interface Meaning extends Omit<NotKnownWords, "terms"> {
  /** A term of one language only is written after its name. */
  of: readonly string[];
}
const meanings: readonly Meaning[] = [
  {
    why: "It could not be worked out what kind of value this belongs to.",
    of: [
      "any-receiver",
      "unknown-receiver",
      "path-type-unverified",
      "receiver-type-unknown",
      "receiver-type-unverified",
      "untyped-require",
    ],
  },
  {
    why: "It is not certain which object stands behind this value.",
    of: [
      "multiple-object-producers",
      "object-producer-unverified",
      "receiver-unverified",
      "reduced-receiver",
    ],
  },
  {
    why: "What is called here depends on the value or the type it is given.",
    of: ["function-value", "go local", "trait-dispatch", "type-parameter"],
  },
  {
    why: "It is set again in the code; which value counts here is not certain.",
    of: ["library-member-written"],
  },
  {
    why: "It is looked up in a table by its name, and any name could be there.",
    of: ["index-signature"],
  },
  {
    why: "The name is put together or changed while the program runs.",
    of: ["computed-specifier", "dynamic-scope"],
  },
  {
    why: "It leads out of the project; where to exactly is not certain.",
    of: ["library-member-unproven", "typescript external"],
  },
  {
    why: "It leads to a place in this project that has no name to list it by.",
    of: ["typescript local"],
  },
  {
    why: "No declaration was found for what is written here.",
    of: ["declaration-not-found", "no-symbol"],
  },
  {
    why: "It is not certain what this name stands for here.",
    of: [
      "ambiguous-library-declaration",
      "associated-member-lookup-unverified",
      "import-cycle-unverified",
      "inherent-applicability-unverified",
      "later-probe-step",
      "lexical-binding-unverified",
      "name-binding-unverified",
      "namespace-binding-unverified",
      "qualifier-package-unproven",
      "several-possible-targets",
    ],
  },
  {
    why: "This rests on code that is made only during a build.",
    of: [
      "item-under-opaque-attribute",
      "macro-argument-unverified",
      "macro-use-exports-unverified",
      "opaque-item-may-shadow-name",
    ],
  },
  {
    why: "It is there in some builds of the project and not in others.",
    of: ["conditional-name-may-be-absent"],
  },
  {
    why: "It is not known which part of the project this file belongs to.",
    of: ["crate-placement-unavailable", "module-layout-unverified"],
  },
  {
    why: "What is imported here leads to no code that was read.",
    help: "Check the path. If a build makes the file, run it, then read the code again.",
    of: ["import-unresolved", "missing-module", "unresolved-alias"],
  },
  {
    why: "The package it comes from was not found, or does not say what is in it.",
    help: install,
    of: [
      "dependency-not-downloaded",
      "dependency-presence-unverified",
      "external-package",
    ],
  },
  {
    why: "Descriptions that the whole project rests on were not found.",
    help: install,
    of: ["missing-global-types"],
  },
  {
    why: "The project's settings could not be read whole, so this may lead elsewhere.",
    help: "Check that what they build on is there, packages too, then read the code again.",
    of: ["incomplete-config"],
  },
  {
    why: "Another package of this project is not built, or its start was not found.",
    help: "Build it, then read the code again.",
    of: ["workspace-build-output-missing", "workspace-entry-unavailable"],
  },
  {
    why: "A file that matters here could not be read whole.",
    help: "Mend the files that could not be read, then read the code again.",
    of: [
      "declarations-may-be-unseen",
      "failed-file-unseen-declarations",
      "invalid-code",
      "target-unavailable",
    ],
  },
];
const byTerm = new Map(
  meanings.flatMap((one) => one.of.map((term) => [term, one] as const)),
);

/** The words for a link's reasons, of which the first that has any counts.
 * Without its language, a term that means different things has none. */
export function whyNotKnown(
  terms: readonly string[],
  language = "",
): NotKnownWords {
  for (const term of terms) {
    const found = byTerm.get(term) ?? byTerm.get(`${language} ${term}`);
    if (found)
      return {
        why: found.why,
        // Where a command is named, this would help nobody.
        ...(found.help && !(found.help === install && commandFor(language))
          ? { help: found.help }
          : {}),
        terms,
      };
  }
  return { why: "Where this leads could not be settled.", terms };
}
/** Whether a term has words of its own. */
export const hasWords = (term: string, language = "") =>
  byTerm.has(term) || byTerm.has(`${language} ${term}`);
