// SPDX-License-Identifier: MIT
export function GraphReadError({
  error,
  label,
  retry,
}: {
  error: string;
  label: string;
  retry: () => void;
}) {
  if (!error) return null;
  return (
    <p className="message error-message">
      {error}{" "}
      <button type="button" className="text-link" onClick={retry}>
        {label}
      </button>
    </p>
  );
}
