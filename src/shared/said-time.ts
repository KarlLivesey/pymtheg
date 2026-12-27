// SPDX-License-Identifier: MIT
// A time as one says it, in one's own days.
const day = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
/** "today", "yesterday", "12 December". */
export function dayName(date: Date, now: Date): string {
  const days = Math.round((day(now) - day(date)) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}
/** "yesterday, 17:40"; of today the time alone. */
export function moment(iso: string, now: Date): string {
  const date = new Date(iso),
    name = dayName(date, now),
    clock = date.toLocaleTimeString("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
    });
  return name === "today" ? clock : `${name}, ${clock}`;
}
/** The midnight that so many days before `now` began with. */
export const midnightBefore = (now: Date, days: number): Date =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
/** `2026-12-20`, as a command takes it. */
export const dayOf = (iso: string): string => {
  const date = new Date(iso),
    two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
};
