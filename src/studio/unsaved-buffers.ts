// SPDX-License-Identifier: MIT
type DiskSource = {
  path: string;
  text: string;
  exists?: boolean | undefined;
  loaded?: boolean | undefined;
};

/** Missing and unloaded files have no disk text to compare, even for an empty draft. */
export function isUnsavedBuffer(
  text: string | undefined,
  original: DiskSource | undefined,
) {
  return (
    text !== undefined &&
    (!original ||
      original.exists === false ||
      original.loaded === false ||
      original.text !== text)
  );
}

export function unsavedBufferEntries(
  buffers: Readonly<Record<string, string>>,
  byPath: ReadonlyMap<string, DiskSource>,
) {
  return Object.entries(buffers).filter(([path, text]) =>
    isUnsavedBuffer(text, byPath.get(path)),
  );
}

export function unsavedBuffers(
  buffers: Readonly<Record<string, string>>,
  files: readonly DiskSource[],
): Record<string, string> {
  const byPath = new Map(files.map((file) => [file.path, file]));
  return Object.fromEntries(unsavedBufferEntries(buffers, byPath));
}
