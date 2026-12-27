// SPDX-License-Identifier: MIT
/** What happened in the project since the times asked for, for Home. What is
 * counted and how, is architecture/happened.ts. */
import { z } from "zod";
import { happened } from "../architecture/happened.js";
import { abortOnClose, type StudioRoute } from "./server-http.js";
import { StudioError } from "./service.js";

/** Two times thirty days, and the time before a period. */
const most = 62;
/** Of each kind: the days behind Home show more of them step by step. */
const linesMost = 1000;
const askedSchema = z.object({
  /** In order, with a comma between them. */
  bounds: z
    .string()
    .transform((text) => text.split(","))
    .pipe(z.array(z.iso.datetime()).min(1).max(most))
    .refine((times) => times.every((at, i) => !i || times[i - 1]! < at)),
  lines: z.coerce.number().int().min(1).max(linesMost),
});

export async function happenedRoute({
  req,
  res,
  url,
  service,
  send,
}: StudioRoute): Promise<boolean> {
  if (req.method !== "GET" || url.pathname !== "/api/happened") return false;
  const asked = askedSchema.safeParse(Object.fromEntries(url.searchParams));
  if (!asked.success) throw new StudioError(400, "Say since when, in order.");
  const { bounds, lines } = asked.data;
  const { signal } = abortOnClose(res);
  return send(
    await happened({ root: service.root, signal, bounds, most: lines }),
  );
}
