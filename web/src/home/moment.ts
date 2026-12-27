// SPDX-License-Identifier: MIT
// A time as one says it.
const day = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
/** "today", "yesterday", "12 December". */
export function dayName(date: Date, now: Date) {
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}
export const clock = (date: Date) =>
  date.toLocaleTimeString("en", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
/** "yesterday, 17:40". */
export const moment = (iso: string, now = new Date()) =>
  `${dayName(new Date(iso), now)}, ${clock(new Date(iso))}`;
/** The time today, the day before that. */
export const shortMoment = (iso: string, now = new Date()) =>
  day(new Date(iso)) === day(now)
    ? clock(new Date(iso))
    : dayName(new Date(iso), now);
