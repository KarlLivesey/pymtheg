// SPDX-License-Identifier: MIT
// A time as one says it.
import { dayName, dayStart } from "../../../src/shared/said-time";
export { dayName };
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
  dayStart(new Date(iso)) === dayStart(now)
    ? clock(new Date(iso))
    : dayName(new Date(iso), now);
