// SPDX-License-Identifier: MIT
/** How long ago a time was, in the reader's language. */
export function ago(iso: string, now = Date.now()) {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  const say = new Intl.RelativeTimeFormat(undefined, {
    numeric: "auto",
    style: "short",
  });
  for (const [unit, size] of [
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ] as const)
    if (Math.abs(seconds) >= size)
      return say.format(Math.round(seconds / size), unit);
  return say.format(seconds, "second");
}
