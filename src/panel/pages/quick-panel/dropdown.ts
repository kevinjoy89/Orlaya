// Pure keyboard model for the quick panel's themed select menu
//
// The React component only translates key events into these results, which
// keeps arrow cycling, Enter selection and Escape-to-close verifiable without
// a browser DOM

export interface SelectMenuState {
  open: boolean;
  highlighted: number;
}

export interface SelectMenuKeyResult {
  state: SelectMenuState;
  handled: boolean;
  selectIndex?: number;
  focus?: "trigger" | "item";
}

function clampHighlight(index: number, count: number): number {
  if (count <= 0) return 0;
  const normalized = Number.isFinite(index) ? Math.trunc(index) : 0;
  return normalized >= 0 && normalized < count ? normalized : 0;
}

/**
 * @param selectedIndex Index of the currently selected option
 * @return A closed menu state highlighting the current option
 */
export function initialSelectMenuState(selectedIndex = 0): SelectMenuState {
  return { open: false, highlighted: Math.max(0, Math.trunc(selectedIndex) || 0) };
}

/**
 * @param selectedIndex Index of the currently selected option
 * @param count Number of options in the menu
 * @return An open menu state highlighting the current option
 */
export function openSelectMenu(selectedIndex: number, count: number): SelectMenuState {
  return { open: true, highlighted: clampHighlight(selectedIndex, count) };
}

/**
 * Reduce a key press inside the open menu list
 *
 * @param state Current menu state
 * @param key KeyboardEvent key value
 * @param count Number of options in the menu
 * @return Next state and the side effects the component should perform
 */
export function selectMenuKeyDown(
  state: SelectMenuState,
  key: string,
  count: number,
): SelectMenuKeyResult {
  if (!state.open) return { state, handled: false };
  if (count <= 0) {
    if (key === "Escape") {
      return { state: { ...state, open: false }, handled: true, focus: "trigger" };
    }
    return { state, handled: false };
  }
  switch (key) {
    case "ArrowDown":
      return {
        state: { ...state, highlighted: (state.highlighted + 1) % count },
        handled: true,
        focus: "item",
      };
    case "ArrowUp":
      return {
        state: { ...state, highlighted: (state.highlighted - 1 + count) % count },
        handled: true,
        focus: "item",
      };
    case "Home":
      return { state: { ...state, highlighted: 0 }, handled: true, focus: "item" };
    case "End":
      return { state: { ...state, highlighted: count - 1 }, handled: true, focus: "item" };
    case "Enter":
    case " ":
      return { state, handled: true, selectIndex: state.highlighted, focus: "trigger" };
    case "Escape":
      return { state: { ...state, open: false }, handled: true, focus: "trigger" };
    default:
      return { state, handled: false };
  }
}

/**
 * Reduce a key press on the menu trigger
 *
 * @param state Current menu state
 * @param key KeyboardEvent key value
 * @param count Number of options in the menu
 * @param selectedIndex Index of the currently selected option
 * @return Next state and the side effects the component should perform
 */
export function selectMenuTriggerKeyDown(
  state: SelectMenuState,
  key: string,
  count: number,
  selectedIndex: number,
): SelectMenuKeyResult {
  if (count <= 0) return { state, handled: false };
  if (!state.open) {
    if (key === "ArrowDown" || key === "ArrowUp") {
      return {
        state: openSelectMenu(selectedIndex, count),
        handled: true,
        focus: "item",
      };
    }
    return { state, handled: false };
  }
  if (key === "Escape") {
    return {
      state: { ...state, open: false, highlighted: clampHighlight(selectedIndex, count) },
      handled: true,
      focus: "trigger",
    };
  }
  if (key === "ArrowDown" || key === "ArrowUp") {
    const delta = key === "ArrowDown" ? 1 : -1;
    const current = clampHighlight(state.highlighted, count);
    return {
      state: { ...state, highlighted: (current + delta + count) % count },
      handled: true,
      focus: "item",
    };
  }
  return { state, handled: false };
}
