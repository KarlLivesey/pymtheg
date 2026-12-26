// SPDX-License-Identifier: MIT
// A button that saves something of the plan. While nothing can be saved, as
// the design files cannot be read, each of them is off and says why, so nobody
// is refused after typing.
import { createContext, useContext, type ComponentProps } from "react";
import { Button } from "./ui/Button";

/** Why the plan cannot be saved now. */
export const SavingWaits = createContext<string | undefined>(undefined);
export const useSavingWaits = () => useContext(SavingWaits);

export function SaveButton(props: ComponentProps<typeof Button>) {
  const reason = useSavingWaits();
  return <Button {...props} {...(reason && { disabled: false, reason })} />;
}
