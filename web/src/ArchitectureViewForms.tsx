// SPDX-License-Identifier: MIT
import { api } from "./api";
import { SaveButton } from "./SaveButton";

/** Saves the current architecture as a named version. */
export function ArchitectureViewNaming({
  revision,
  versionName,
  setVersionName,
  busy,
  setBusy,
  setError,
  setNotice,
  load,
  setNaming,
}: {
  revision: string;
  versionName: string;
  setVersionName: (name: string) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (message: string) => void;
  setNotice: (message: string) => void;
  load: () => Promise<unknown>;
  setNaming: (naming: boolean) => void;
}) {
  return (
    <form
      className="architecture-import"
      aria-label="Name current version"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setError("");
        void api("architecture/checkpoint", {
          revision,
          label: versionName,
        })
          .then(async () => {
            await load();
            setNaming(false);
            setNotice(
              `Saved named version “${versionName}”. Its design documents are unchanged.`,
            );
          })
          .catch((error) => setError(String(error)))
          .finally(() => setBusy(false));
      }}
    >
      <h2>Save a named version</h2>
      <p>
        Keep a checkpoint of the currently saved architecture. Existing versions
        stay available and unchanged document content is stored only once.
      </p>
      <label>
        Version name
        <input
          className="text-input"
          autoFocus
          maxLength={160}
          value={versionName}
          onChange={(event) => setVersionName(event.target.value)}
          placeholder="For example: Ready for API review"
        />
      </label>
      <SaveButton
        look="primary"
        disabled={busy || !versionName.trim()}
        type="submit"
      >
        Save named version
      </SaveButton>
      <button
        className="button secondary"
        type="button"
        disabled={busy}
        onClick={() => setNaming(false)}
      >
        Cancel naming
      </button>
    </form>
  );
}
