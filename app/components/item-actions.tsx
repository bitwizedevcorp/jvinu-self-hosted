import { ActionMenu } from "./action-menu";
import { ChevronDown } from "./icons";

/** The same commands are available in the inspector and for checked rows. */
export function ItemActions({
  single, onAction,
}: {
  single: boolean;
  onAction: (action: "rename" | "move" | "copy" | "metadata" | "delete") => void;
}) {
  return (
    <ActionMenu
      label="Item actions"
      trigger={<>Actions <ChevronDown size={14} /></>}
      className="flex h-9 items-center gap-1 rounded-lg px-2 text-[13px] font-medium text-ink hover:bg-surface-sunken aria-expanded:bg-surface-sunken"
      actions={[
        ...(single ? [{ label: "Rename", run: () => onAction("rename") }] : []),
        { label: "Move to…", run: () => onAction("move") },
        { label: "Copy to…", run: () => onAction("copy") },
        { label: "Edit metadata…", run: () => onAction("metadata"), separate: true },
        { label: "Delete…", run: () => onAction("delete"), danger: true },
      ]}
    />
  );
}
