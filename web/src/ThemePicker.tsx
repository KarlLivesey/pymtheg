// SPDX-License-Identifier: MIT
import { useState } from "react";
import { chooseTheme, savedTheme, type Theme } from "./theme";

export function ThemePicker() {
  const [theme, setTheme] = useState(savedTheme);
  return (
    <label className="theme-picker" title="Colour theme">
      <select
        aria-label="Colour theme"
        value={theme}
        onChange={(event) => {
          const value = event.currentTarget.value as Theme;
          setTheme(value);
          chooseTheme(value);
        }}
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
}
