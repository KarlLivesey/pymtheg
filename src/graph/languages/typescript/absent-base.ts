// SPDX-License-Identifier: MIT
/** A base that a config names in `extends` and that is not there. */
export interface AbsentBase {
  readonly config: string;
  /** As it is written, and where it would be, from the project's root. */
  readonly named: string;
  readonly path: string;
}
/** Why a file of such a project is read in part. */
export const absentBaseText = ({ config, named }: AbsentBase) =>
  `TypeScript config ${config} extends "${named}", which is not there. If a step of the project generates it, run that step for more links.`;

const PREFIX = "config-base-not-there: ";
/** What a link rests on that leads out of such a project: the base can say
 * where a name that is not relative leads (`paths`, `types`, `lib`). */
export const absentBaseAssumption = ({ path }: AbsentBase) => PREFIX + path;
/** The same, for a person; undefined for another assumption. */
export const absentBaseAssumptionText = (assumption: string) =>
  assumption.startsWith(PREFIX)
    ? `${assumption.slice(PREFIX.length)}, which the project's config extends, is not there: it could lead this name elsewhere.`
    : undefined;
