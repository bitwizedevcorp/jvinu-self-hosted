"use client";

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

type MenuAction = {
  label: string;
  icon?: ReactNode;
  run: () => void;
  title?: string;
  danger?: boolean;
  disabled?: boolean;
  separate?: boolean;
};

/** A short list of commands. Keep focus in the menu until a command or dismissal. */
export function ActionMenu({
  label, trigger, className, actions,
}: {
  label: string;
  trigger: ReactNode;
  className: string;
  actions: MenuAction[];
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const panel = menu.current;
    const anchor = button.current;
    if (!open || !panel || !anchor) return;
    // Keep commands reachable on narrow windows and near the bottom of the sidebar.
    function position() {
      if (!panel || !anchor) return;
      const rect = anchor.getBoundingClientRect();
      const bounds = anchor.closest(".scroll-quiet")?.getBoundingClientRect();
      const below = (bounds?.bottom ?? window.innerHeight) - rect.bottom;
      const availableAbove = rect.top - (bounds?.top ?? 0);
      const above = below < panel.scrollHeight + 16 && availableAbove > below;
      panel.style.top = above ? "auto" : "calc(100% + 6px)";
      panel.style.bottom = above ? "calc(100% + 6px)" : "auto";
      panel.style.right = Math.min(0, rect.right - (bounds?.left ?? 0) - panel.offsetWidth - 8) + "px";
      panel.style.maxHeight = Math.max(0, (above ? availableAbove : below) - 16) + "px";
    }
    function outside(event: PointerEvent | FocusEvent) {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    }
    position();
    panel.querySelector<HTMLElement>("button:enabled")?.focus({ preventScroll: true });
    window.addEventListener("resize", position);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      window.removeEventListener("resize", position);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  function dismiss() {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  }

  return (
    <div
      ref={wrapper}
      className="relative shrink-0"
      onKeyDown={(event) => {
        if (!open) return;
        event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault();
          dismiss();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const items = [...(menu.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? [])];
          const at = items.indexOf(document.activeElement as HTMLButtonElement);
          items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
        } else if (event.key === "Tab") {
          dismiss();
        }
      }}
    >
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        title={label}
        onClick={() => setOpen(!open)}
        className={className}
      >
        {trigger}
      </button>
      {open ? (
        <div
          ref={menu}
          id={id}
          role="menu"
          aria-label={label}
          className="material-thick pop-in absolute z-30 w-52 max-w-[calc(100vw-16px)] overflow-y-auto rounded-2xl border border-line p-1.5 shadow-pop"
        >
          {actions.map((action) => (
            <div key={action.label} role="none" className={action.separate ? "mt-1 border-t border-line pt-1" : undefined}>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                title={action.title}
                disabled={action.disabled}
                onClick={() => {
                  dismiss();
                  action.run();
                }}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition-colors disabled:opacity-50 ${
                  action.danger ? "text-danger hover:bg-danger/10 focus-visible:bg-danger/10" : "text-ink hover:bg-surface-sunken focus-visible:bg-surface-sunken"
                }`}
              >
                {action.icon}
                {action.label}
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
