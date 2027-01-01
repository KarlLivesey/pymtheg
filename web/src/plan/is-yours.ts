// SPDX-License-Identifier: MIT
// Whether a question is one that whoever looks is to answer, for a field that
// finds records wherever it is needed.
import { createContext } from "react";
import type { IsYours } from "./slates";

export const IsYoursHere = createContext<IsYours>(() => false);
