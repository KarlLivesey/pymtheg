// SPDX-License-Identifier: MIT
// Where Git has no name for whoever is here, they say it before anything else:
// who one is says what a press would do.
import { useState } from "react";
import { Button } from "../ui/Button";
import { setYourName } from "./your-name";

export function WhoAreYou({
  before,
  onNamed,
  autoFocus = false,
}: {
  /** The name to be changed. */
  before: string;
  onNamed: () => void;
  /** Asked for by a press that led here. */
  autoFocus?: boolean;
}) {
  const [name, setName] = useState(before);
  return (
    <form
      className="who-are-you"
      onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        onNamed();
        setYourName(name);
      }}
    >
      <label className="field">
        <span>Who are you?</span>
        <input
          className="text-input"
          autoFocus={autoFocus}
          value={name}
          maxLength={120}
          autoComplete="name"
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <Button
        type="submit"
        look={name.trim() ? "primary" : "secondary"}
        reason={name.trim() ? undefined : "Write your name first"}
      >
        That’s me
      </Button>
      <small>
        Git has no name for you here. It says who may decide this, and stands
        beside what you say in the plan.
      </small>
    </form>
  );
}
