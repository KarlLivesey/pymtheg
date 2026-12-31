// SPDX-License-Identifier: MIT
// The documents as they are listed: by title, in their folders.

export interface ListedDocument {
  path: string;
  /** Its first heading, or its file name. */
  title: string;
  folder: string;
  file: string;
}
/** One of them, also one that the list leaves out. */
export const listed = (
  path: string,
  titles: Readonly<Record<string, string>>,
): ListedDocument => {
  const at = path.lastIndexOf("/") + 1,
    file = path.slice(at);
  return {
    path,
    title: (Object.hasOwn(titles, path) && titles[path]) || file,
    folder: path.slice(0, Math.max(0, at - 1)),
    file,
  };
};

const plain = (text: string) =>
  text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
/** Whether the name of its file says more than its title does. */
export const saysMore = (file: string, title: string) =>
  plain(file.replace(/\.[^.]+$/, "")) !== plain(title) &&
  plain(file) !== plain(title);

const { compare } = new Intl.Collator("en", { numeric: true });
/** Folder by folder, each before those inside it, by the names of the files:
 * `part-5` before `part-25`. */
export function documentsOf(
  paths: readonly string[],
  titles: Readonly<Record<string, string>>,
): ListedDocument[] {
  const folders = new Map<string, ListedDocument[]>();
  for (const path of paths) {
    const one = listed(path, titles);
    const others = folders.get(one.folder);
    if (others) others.push(one);
    else folders.set(one.folder, [one]);
  }
  return [...folders]
    .sort(([a], [b]) => compare(a, b))
    .flatMap(([, documents]) =>
      documents.sort((a, b) => compare(a.file, b.file)),
    );
}

/** Where one begins, by a plain rule: the README, or else the index, nearest to
 * the top. None where more than one is as near: that would be a guess. */
export function beginningOf(
  documents: readonly ListedDocument[],
): ListedDocument | undefined {
  for (const name of [/^readme(\.[a-z]+)?$/i, /^index\.[a-z]+$/i]) {
    const all = documents.filter(({ file }) => name.test(file)),
      depth = ({ path }: ListedDocument) => path.split("/").length,
      nearest = Math.min(...all.map(depth)),
      first = all.filter((one) => depth(one) === nearest);
    if (first.length) return first.length === 1 ? first[0] : undefined;
  }
  return undefined;
}

/** Those whose title or path has these words, the titles first. */
export function documentsNamed(
  documents: readonly ListedDocument[],
  words: string,
): ListedDocument[] {
  const needle = words.trim().toLowerCase();
  const byTitle = documents.filter(({ title }) =>
    title.toLowerCase().includes(needle),
  );
  const found = new Set(byTitle);
  return [
    ...byTitle,
    ...documents.filter(
      (one) => !found.has(one) && one.path.toLowerCase().includes(needle),
    ),
  ];
}
