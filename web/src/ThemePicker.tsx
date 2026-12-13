// SPDX-License-Identifier: MIT
import { useLayoutEffect, useState } from "react";

const key = "pymtheg.theme";

function savedTheme() {
  try {
    const value = localStorage.getItem(key);
    if (value === "light" || value === "dark") return value;
  } catch {
    // Storage can be disabled in a private browser.
  }
  return "system";
}

export function ThemePicker() {
  const [theme, setTheme] = useState<string>(savedTheme);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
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
          const value = event.currentTarget.value;
          setTheme(value);
          try {
            localStorage.setItem(key, value);
          } catch {
            // The choice still works in this tab.
          }
        }}
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
}
