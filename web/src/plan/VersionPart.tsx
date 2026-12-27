// SPDX-License-Identifier: MIT
// A part of a version's page that is seldom needed: its name, and all of it
// one press away. What was typed in it stays while it is closed.
import { useState, type ReactNode, type Ref } from "react";

export function VersionPart({
  name,
  about,
  isOpen,
  onOpen,
  summaryRef,
  children,
}: {
  name: string;
  /** What is in it, in a few words. */
  about: string;
  isOpen: boolean;
  onOpen: (isOpen: boolean) => void;
  /** Its name, for whoever is led there. */
  summaryRef?: Ref<HTMLElement>;
  children: ReactNode;
}) {
  // Nothing is read for what nobody has opened.
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen && !wasOpen) setWasOpen(true);
  return (
    <details
      className="version-part"
      open={isOpen}
      onToggle={(event) => onOpen(event.currentTarget.open)}
    >
      <summary ref={summaryRef}>
        <strong>{name}</strong> <small>{about}</small>
      </summary>
      {wasOpen && children}
    </details>
  );
}
