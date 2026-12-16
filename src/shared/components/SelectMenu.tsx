import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/shared/utils/cn";

export type SelectMenuOption = {
  value: string;
  label: string;
};

type SelectMenuProps = {
  value: string;
  options: SelectMenuOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  title?: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  /** Visual tone of the trigger; dark is used on the dark bulk dock. */
  tone?: "default" | "dark";
  /**
   * Skip DOM translation for both the trigger and the portaled popup. Protocol
   * values such as reasoning-effort ids must stay literal, and the popup is
   * portaled outside the trigger subtree, so the opt-out has to be repeated there.
   */
  i18nSkip?: boolean;
};

// useLayoutEffect warns during SSR; fall back to useEffect on the server.
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const MENU_GAP = 6;
const VIEWPORT_MARGIN = 8;
const MIN_MENU_WIDTH = 128;
// Fallback height used before the popup has been measured.
const ITEM_HEIGHT_ESTIMATE = 30;
const MENU_PADDING_ESTIMATE = 10;

type MenuPosition = {
  left: number;
  top: number;
  width: number;
};

/**
 * Controlled dropdown rendered as a button plus a portaled listbox.
 * A native <select> paints its popup with OS styling, which does not follow the
 * dashboard theme, so this keeps the open list inside the app design.
 */
export default function SelectMenu({
  value,
  options,
  onChange,
  ariaLabel,
  title,
  placeholder,
  disabled = false,
  className,
  tone = "default",
  i18nSkip = false,
}: SelectMenuProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [position, setPosition] = useState<MenuPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const selectedIndex = options.findIndex((option) => option.value === value);
  const triggerLabel = selectedIndex >= 0 ? options[selectedIndex].label : value || placeholder || "";

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    setPosition(null);
    setActiveIndex(-1);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  // Keep the popup next to the trigger and flip it above when the viewport ends.
  const placeMenu = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const menuHeight =
      menuRef.current?.offsetHeight ??
      options.length * ITEM_HEIGHT_ESTIMATE + MENU_PADDING_ESTIMATE;
    const width = Math.max(rect.width, MIN_MENU_WIDTH);
    const availableBelow = window.innerHeight - rect.bottom - MENU_GAP - VIEWPORT_MARGIN;
    const availableAbove = rect.top - MENU_GAP - VIEWPORT_MARGIN;
    const openUpwards = availableBelow < menuHeight && availableAbove > availableBelow;
    const left = Math.min(
      Math.max(VIEWPORT_MARGIN, rect.left),
      Math.max(VIEWPORT_MARGIN, window.innerWidth - width - VIEWPORT_MARGIN)
    );
    const top = openUpwards
      ? Math.max(VIEWPORT_MARGIN, rect.top - MENU_GAP - menuHeight)
      : rect.bottom + MENU_GAP;
    setPosition({ left, top, width });
  }, [options.length]);

  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    placeMenu();
  }, [open, placeMenu]);

  const openMenu = useCallback(() => {
    if (disabled) return;
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    // Position is recomputed on the first layout pass, before the popup becomes visible.
    setPosition(null);
    setOpen(true);
  }, [disabled, selectedIndex]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      closeMenu();
    };
    // The trigger can sit inside a scrolling modal body, so any scroll closes the popup.
    const handleViewportChange = () => closeMenu();
    document.addEventListener("mousedown", handlePointerDown, true);
    document.addEventListener("touchstart", handlePointerDown, true);
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown, true);
      document.removeEventListener("touchstart", handlePointerDown, true);
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
    };
  }, [open, closeMenu]);

  // Escape closes only the popup: a capture-phase listener runs before a surrounding
  // Modal's document-level handler, so the dialog stays open until a second press.
  useEffect(() => {
    if (!open) return;
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    };
    window.addEventListener("keydown", handleGlobalKeyDown, true);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown, true);
  }, [open, closeMenu]);

  const commitOption = useCallback(
    (index: number) => {
      const option = options[index];
      if (!option) return;
      onChange(option.value);
      closeMenu(true);
    },
    [options, onChange, closeMenu]
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (
        event.key === "ArrowDown" ||
        event.key === "ArrowUp" ||
        event.key === "Enter" ||
        event.key === " "
      ) {
        event.preventDefault();
        event.stopPropagation();
        openMenu();
      }
      return;
    }
    if (options.length === 0) return;
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex((current) => (current + 1) % options.length);
        break;
      case "ArrowUp":
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex((current) => (current - 1 + options.length) % options.length);
        break;
      case "Home":
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex(0);
        break;
      case "End":
        event.preventDefault();
        event.stopPropagation();
        setActiveIndex(options.length - 1);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        event.stopPropagation();
        commitOption(activeIndex);
        break;
      case "Escape":
        // Stop propagation so a surrounding Modal keeps its own Escape handling for a later press.
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
        break;
      case "Tab":
        closeMenu();
        break;
      default:
        break;
    }
  };

  const menu =
    open && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            data-i18n-skip={i18nSkip ? "true" : undefined}
            style={{
              left: position?.left ?? 0,
              top: position?.top ?? 0,
              width: position?.width ?? MIN_MENU_WIDTH,
              visibility: position ? "visible" : "hidden",
            }}
            className="fixed z-[1000] rounded-[11px] border border-border-subtle bg-surface p-1 shadow-[0_14px_36px_rgba(8,13,18,0.16)]"
          >
            {options.map((option, index) => {
              const isSelected = index === selectedIndex;
              const isActive = index === activeIndex;
              return (
                <button
                  key={option.value || "__empty__"}
                  id={`${listboxId}-option-${index}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  tabIndex={-1}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => commitOption(index)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left font-mono text-[11.5px] leading-none transition-colors",
                    isSelected
                      ? "bg-primary/[0.06] font-semibold text-primary dark:bg-primary/10"
                      : "text-text-main",
                    isActive && !isSelected && "bg-black/[0.05] dark:bg-white/[0.08]",
                    isActive && isSelected && "ring-1 ring-primary/30"
                  )}
                >
                  <span className="truncate">{option.label}</span>
                  <span
                    className={cn(
                      "material-symbols-outlined ml-auto text-[13px]",
                      isSelected ? "opacity-100" : "opacity-0"
                    )}
                  >
                    check
                  </span>
                </button>
              );
            })}
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={
          open && activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined
        }
        aria-label={ariaLabel}
        title={title}
        data-i18n-skip={i18nSkip ? "true" : undefined}
        onClick={(event) => {
          // Keep the click away from a surrounding clickable card/row.
          event.stopPropagation();
          if (open) closeMenu();
          else openMenu();
        }}
        onKeyDown={handleKeyDown}
        className={cn(
          "inline-flex h-[26px] shrink-0 items-center gap-1 rounded-md border px-1.5 font-mono text-[11px] leading-none outline-none transition-colors",
          // Mutually exclusive border utilities: two border-color classes would be
          // resolved by stylesheet order instead of class order.
          tone === "dark"
            ? [
                "bg-white/10",
                open
                  ? "border-white/50 text-white ring-2 ring-white/15"
                  : "border-white/20 text-white/80 hover:border-white/40 hover:text-white",
              ]
            : [
                "bg-surface text-text-main",
                open
                  ? "border-primary/60 ring-2 ring-primary/15"
                  : "border-border text-text-muted hover:border-primary/40 hover:bg-surface-2 hover:text-text-main",
              ],
          disabled && "cursor-not-allowed opacity-50",
          className
        )}
      >
        <span className="truncate">{triggerLabel}</span>
        <span
          className={cn(
            "material-symbols-outlined text-[13px] transition-transform",
            open && "rotate-180"
          )}
        >
          expand_more
        </span>
      </button>
      {menu}
    </>
  );
}
