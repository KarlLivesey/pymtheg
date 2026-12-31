// SPDX-License-Identifier: MIT
// The dialogs of the rail's foot: Studio's settings and the list of keys.
import { EditorSetting } from "./EditorSetting";
import { ThemePicker } from "./ThemePicker";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { keyList } from "./useStudioKeys";

function KeyList() {
  return (
    <dl className="key-list">
      {keyList.map(([what, keys]) => (
        <div key={what}>
          <dt>{what}</dt>
          <dd>
            <kbd>{keys}</kbd>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function KeysDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog
      title="Keys"
      light
      onClose={onClose}
      actions={
        <Button look="primary" onClick={onClose}>
          Got it
        </Button>
      }
    >
      <KeyList />
    </Dialog>
  );
}

export function SettingsDialog({
  isForEditor,
  root,
  file,
  trust,
  onSetup,
  onHistorySpace,
  onKeys,
  onClose,
}: {
  /** Opened to say what one's editor is. */
  isForEditor: boolean;
  /** Where the project is, and a file of it. */
  root: string | undefined;
  file: string | undefined;
  /** What was answered about running the project's build tools. */
  trust: string | undefined;
  /** Absent while no project is open. */
  onSetup: (() => void) | undefined;
  onHistorySpace: () => void;
  onKeys: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title="Settings"
      onClose={onClose}
      actions={<Button onClick={onClose}>Close</Button>}
    >
      <dl className="settings-list">
        <div>
          <dt>Colours</dt>
          <dd>
            <ThemePicker />
          </dd>
        </div>
        <div>
          <dt>Your editor</dt>
          <dd>
            <EditorSetting isWanted={isForEditor} root={root} file={file} />
          </dd>
        </div>
        <div>
          <dt>Project and trust</dt>
          <dd>
            <Button
              onClick={onSetup}
              reason={onSetup ? undefined : "No project is open yet."}
            >
              Project setup
            </Button>
            <small>
              {trust === "trusted"
                ? "Trusted: official build tools may run on this project."
                : trust === "source-only"
                  ? "Source only: none of the project’s code runs."
                  : onSetup
                    ? "Not answered: no build tool runs on this project yet."
                    : "Not known before the project is open."}
            </small>
          </dd>
        </div>
        <div>
          <dt>History</dt>
          <dd>
            <Button onClick={onHistorySpace}>History space</Button>
            <small>What the plan’s earlier versions take on the disk.</small>
          </dd>
        </div>
        <div>
          <dt>Keyboard</dt>
          <dd>
            <Button onClick={onKeys}>
              List of keys <kbd>?</kbd>
            </Button>
          </dd>
        </div>
      </dl>
    </Dialog>
  );
}
