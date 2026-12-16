import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import {
  initialSelectMenuState,
  openSelectMenu,
  selectMenuKeyDown,
  selectMenuTriggerKeyDown,
  type SelectMenuState,
} from "./dropdown";
import { quickPanelEscapeLayer } from "./escapeLayer";

export interface SelectMenuOption {
  value: string;
  label: string;
}

export interface SelectMenuViewProps {
  label: string;
  value: string;
  options: SelectMenuOption[];
  open: boolean;
  highlightedIndex: number;
  triggerId?: string;
  menuId?: string;
  rootRef?: RefObject<HTMLDivElement | null>;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  menuRef?: RefObject<HTMLDivElement | null>;
  setItemRef?: (index: number, node: HTMLButtonElement | null) => void;
  onTriggerClick?: () => void;
  onTriggerKeyDown?: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  onItemClick?: (value: string) => void;
  onItemKeyDown?: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  onItemHover?: (index: number) => void;
}

/**
 * Presentational themed select menu with the trigger and the open option list
 *
 * @param props Menu state, localized options and event handlers
 * @return The rendered select trigger and optional menu list
 */
export function SelectMenuView({
  label,
  value,
  options,
  open,
  highlightedIndex,
  triggerId,
  menuId,
  rootRef,
  triggerRef,
  menuRef,
  setItemRef,
  onTriggerClick,
  onTriggerKeyDown,
  onItemClick,
  onItemKeyDown,
  onItemHover,
}: SelectMenuViewProps) {
  const currentLabel = options.find((option) => option.value === value)?.label ?? value;
  return (
    <div className="qp-select" ref={rootRef} data-open={open ? "true" : "false"}>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className="qp-pick"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={label}
        onClick={onTriggerClick}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="qp-sr-only">{label}: </span>
        <span className="qp-pick-value">{currentLabel}</span>
        <span className="qp-pick-caret" aria-hidden="true" />
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          className="qp-menu"
          role="menu"
          aria-label={label}
        >
          {options.map((option, index) => {
            const checked = option.value === value;
            const classes = ["qp-menu-item"];
            if (checked) classes.push("qp-menu-item-checked");
            if (index === highlightedIndex) classes.push("qp-menu-item-active");
            return (
              <button
                key={option.value}
                ref={(node) => setItemRef?.(index, node)}
                type="button"
                role="menuitemradio"
                aria-checked={checked}
                tabIndex={-1}
                className={classes.join(" ")}
                data-value={option.value}
                onClick={() => onItemClick?.(option.value)}
                onKeyDown={onItemKeyDown}
                onPointerEnter={() => onItemHover?.(index)}
              >
                <span>{option.label}</span>
                {checked ? (
                  <span className="qp-menu-check" aria-hidden="true">
                    ✓
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export interface SelectMenuProps {
  label: string;
  value: string;
  options: SelectMenuOption[];
  onChange: (value: string) => void;
}

/**
 * Stateful themed dropdown: click or arrow keys open it, arrow keys move the
 * highlight, Enter selects and Escape closes only the menu through the shared
 * escape layer before the panel can collapse
 *
 * @param props Accessible label, current value, options and change callback
 * @return The interactive select menu
 */
export function SelectMenu({ label, value, options, onChange }: SelectMenuProps) {
  const baseId = useId();
  const triggerId = `${baseId}-trigger`;
  const menuId = `${baseId}-menu`;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const [menu, setMenu] = useState<SelectMenuState>(() => initialSelectMenuState(selectedIndex));
  const highlightedIndex = Math.min(
    Math.max(menu.highlighted, 0),
    Math.max(0, options.length - 1),
  );

  const closeMenu = useCallback(
    (focusTrigger = false) => {
      setMenu(initialSelectMenuState(selectedIndex));
      if (focusTrigger) triggerRef.current?.focus();
    },
    [selectedIndex],
  );

  useEffect(() => {
    if (!menu.open) return;
    return quickPanelEscapeLayer.push(() => closeMenu(true));
  }, [menu.open, closeMenu]);

  useEffect(() => {
    if (!menu.open) return;
    itemRefs.current[highlightedIndex]?.focus();
  }, [menu.open, highlightedIndex]);

  useEffect(() => {
    if (!menu.open) return;
    const onPointerDown = (event: PointerEvent) => {
      const root = rootRef.current;
      if (root && event.target instanceof Node && !root.contains(event.target)) {
        closeMenu();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [menu.open, closeMenu]);

  const choose = (nextValue: string) => {
    if (nextValue !== value) onChange(nextValue);
    const nextIndex = Math.max(
      0,
      options.findIndex((option) => option.value === nextValue),
    );
    setMenu(initialSelectMenuState(nextIndex));
    triggerRef.current?.focus();
  };

  const onTriggerClick = () => {
    setMenu((current) =>
      current.open
        ? initialSelectMenuState(selectedIndex)
        : openSelectMenu(selectedIndex, options.length),
    );
  };

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const result = selectMenuTriggerKeyDown(menu, event.key, options.length, selectedIndex);
    if (!result.handled) return;
    event.preventDefault();
    if (event.key === "Escape") event.stopPropagation();
    setMenu(result.state);
    if (result.focus === "trigger") triggerRef.current?.focus();
  };

  const onItemKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const result = selectMenuKeyDown(menu, event.key, options.length);
    if (!result.handled) return;
    event.preventDefault();
    if (event.key === "Escape") event.stopPropagation();
    if (result.selectIndex !== undefined) {
      const option = options[result.selectIndex];
      if (option) choose(option.value);
      return;
    }
    setMenu(result.state);
    if (result.focus === "trigger") triggerRef.current?.focus();
  };

  const onItemHover = (index: number) => {
    setMenu((current) =>
      current.open && current.highlighted !== index ? { ...current, highlighted: index } : current,
    );
  };

  return (
    <SelectMenuView
      label={label}
      value={value}
      options={options}
      open={menu.open}
      highlightedIndex={highlightedIndex}
      triggerId={triggerId}
      menuId={menuId}
      rootRef={rootRef}
      triggerRef={triggerRef}
      menuRef={menuRef}
      setItemRef={(index, node) => {
        itemRefs.current[index] = node;
      }}
      onTriggerClick={onTriggerClick}
      onTriggerKeyDown={onTriggerKeyDown}
      onItemClick={choose}
      onItemKeyDown={onItemKeyDown}
      onItemHover={onItemHover}
    />
  );
}
