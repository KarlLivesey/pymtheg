// SPDX-License-Identifier: MIT
import { useState } from "react";
import { chooseTheme, savedTheme, type Theme } from "./theme";

export function ThemePicker() {
  const [theme, setTheme] = useState(savedTheme);
  return (
    <label className="theme-picker" title="Colour theme">
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
        <circle cx="8" cy="8" r="6.5" stroke="currentColor" fill="none" />
        <path d="M8 1.5a6.5 6.5 0 0 1 0 13Z" fill="currentColor" />
      </svg>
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
