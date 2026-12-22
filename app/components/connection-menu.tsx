"use client";

import { ActionMenu } from "./action-menu";
import { LockIcon, MoreIcon, SettingsIcon, TrashIcon } from "./icons";

/**
 * A connection's actions in the sidebar, behind one button that's always there (so it never
 * sits on top of the name): its settings, read-only on or off, and disconnecting.
 */
export function ConnectionMenu({
  name,
  readOnly,
  managed,
  onSettings,
  onToggleReadOnly,
  onDisconnect,
}: {
  name: string;
  readOnly: boolean;
  /** Bundled storage belongs to the server: it can't be disconnected. */
  managed: boolean;
  onSettings: () => void;
  onToggleReadOnly: () => void;
  onDisconnect: () => void;
}) {
  return (
    <ActionMenu
      label={`Settings and actions for ${name}`}
      trigger={<MoreIcon size={16} />}
      className="flex size-7 items-center justify-center rounded-md text-ink-faint transition hover:bg-canvas-deep hover:text-ink aria-expanded:bg-canvas-deep"
      actions={[
        { label: "Settings", icon: <SettingsIcon />, run: onSettings },
        { label: readOnly ? "Allow changes" : "Make read-only", icon: <LockIcon />, run: onToggleReadOnly },
        ...(managed ? [] : [
          { label: "Disconnect bucket…", icon: <TrashIcon />, run: onDisconnect, danger: true, separate: true },
        ]),
      ]}
    />
  );
}
