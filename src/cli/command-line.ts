// SPDX-License-Identifier: MIT
/** A command that is printed to be run again. Built from what was given, so
 * that it does what was shown, also with options that come later. */

const quoted = (word: string) =>
  /^[a-zA-Z0-9_./:@=-]+$/.test(word)
    ? word
    : "'" + word.replaceAll("'", "'\\''") + "'";
/** Words as a shell takes them. */
export const commandLine = (words: readonly string[]) =>
  words.map(quoted).join(" ");

type Given = Readonly<
  Record<string, string | boolean | readonly (string | boolean)[] | undefined>
>;
/** Options as they are written, but those in `without`. */
export const optionWords = (
  given: Given,
  without: readonly string[] = [],
): string[] =>
  Object.entries(given).flatMap(([name, value]) =>
    without.includes(name) || value === undefined
      ? []
      : [value].flat().flatMap((one) =>
          typeof one !== "string"
            ? one
              ? [`--${name}`]
              : []
            : // A value like an option is only taken so.
              one.startsWith("-")
              ? [`--${name}=${one}`]
              : [`--${name}`, one],
        ),
  );
