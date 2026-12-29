// SPDX-License-Identifier: MIT
import { saidId } from "../../../src/shared/said-id";

/** One ID, and more than one that has it: which one this is. */
export const DefinedTwice = ({
  id,
  document,
}: {
  /** The one that they share. */
  id: string;
  document: string;
}) => (
  <p role="alert" className="message error-message">
    {saidId(id)} is there more than once. This one is from {document}.
  </p>
);
