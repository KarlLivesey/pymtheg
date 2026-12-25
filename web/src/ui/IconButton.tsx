// SPDX-License-Identifier: MIT
// A button of one sign. Its name is read out and shown as its tooltip.
import type { ComponentProps } from "react";
import "./button.css";

export function IconButton({
  label,
  className = "",
  ...button
}: Omit<ComponentProps<"button">, "aria-label"> & { label: string }) {
  return (
    <button
      type="button"
      title={label}
      {...button}
      aria-label={label}
      className={`icon-button ${className}`.trim()}
    />
  );
}
