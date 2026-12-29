// SPDX-License-Identifier: MIT
/** One ID, and more than one that has it: which one this is. */
export const DefinedTwice = ({
  name,
  document,
}: {
  name: string;
  document: string;
}) => (
  <p role="alert" className="message error-message">
    {name} is there more than once. This one is from {document}.
  </p>
);
