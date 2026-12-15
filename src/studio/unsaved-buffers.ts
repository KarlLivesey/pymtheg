// SPDX-License-Identifier: MIT
type DiskSource = {
  path: string;
  text: string;
  exists?: boolean | undefined;
  loaded?: boolean | undefined;
};

/** Cached source is not an edit. Share this distinction across checks, recovery and imports. */
export function unsavedBufferEntries(
  buffers: Readonly<Record<string, string>>,
  byPath: ReadonlyMap<string, DiskSource>,
) {
  return Object.entries(buffers).filter(([path, text]) => {
    const original = byPath.get(path);
    return (
      !original ||
      original.exists === false ||
      original.loaded === false ||
      original.text !== text
    );
  });
}

export function unsavedBuffers(
  buffers: Readonly<Record<string, string>>,
  files: readonly DiskSource[],
): Record<string, string> {
  const byPath = new Map(files.map((file) => [file.path, file]));
  return Object.fromEntries(unsavedBufferEntries(buffers, byPath));
}
