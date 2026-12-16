import { describe, it, expect, vi } from "vitest";
import { createEscapeLayer } from "@/panel/pages/quick-panel/escapeLayer";
import {
  initialSelectMenuState,
  openSelectMenu,
  selectMenuKeyDown,
  selectMenuTriggerKeyDown,
} from "@/panel/pages/quick-panel/dropdown";

describe("quick panel escape layering", () => {
  it("consumes only the top menu handler and falls through on the next Escape", () => {
    const layer = createEscapeLayer();
    let menuOpen = true;
    let collapsed = 0;
    const release = layer.push(() => {
      menuOpen = false;
      release();
    });

    // Mirrors the panel key handler: close an open menu first, otherwise collapse
    const pressEscape = () => {
      if (layer.consume()) return;
      collapsed += 1;
    };

    pressEscape();
    expect(menuOpen).toBe(false);
    expect(collapsed).toBe(0);
    expect(layer.size()).toBe(0);

    pressEscape();
    expect(collapsed).toBe(1);
  });

  it("closes layered menus one at a time and tolerates idempotent releases", () => {
    const layer = createEscapeLayer();
    const calls: string[] = [];
    const releaseFirst = layer.push(() => calls.push("first"));
    const releaseSecond = layer.push(() => calls.push("second"));
    expect(layer.size()).toBe(2);

    expect(layer.consume()).toBe(true);
    expect(calls).toEqual(["second"]);
    releaseSecond();
    releaseSecond();
    expect(layer.size()).toBe(1);

    expect(layer.consume()).toBe(true);
    expect(calls).toEqual(["second", "first"]);
    releaseFirst();
    expect(layer.size()).toBe(0);
    expect(layer.consume()).toBe(false);
  });

  it("reports whether a handler is registered so the page can collapse immediately", () => {
    const layer = createEscapeLayer();
    expect(layer.consume()).toBe(false);
    const handler = vi.fn();
    const release = layer.push(handler);
    expect(layer.consume()).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(layer.consume()).toBe(false);
    release();
  });
});

describe("themed select menu keyboard model", () => {
  it("opens on the selected option and clamps out-of-range selections", () => {
    expect(initialSelectMenuState(1)).toEqual({ open: false, highlighted: 1 });
    expect(openSelectMenu(1, 2)).toEqual({ open: true, highlighted: 1 });
    expect(openSelectMenu(9, 2)).toEqual({ open: true, highlighted: 0 });
    expect(openSelectMenu(-2, 2)).toEqual({ open: true, highlighted: 0 });
    expect(openSelectMenu(0, 0)).toEqual({ open: true, highlighted: 0 });
  });

  it("moves the highlight with arrow keys wrapping in both directions", () => {
    const open = { open: true, highlighted: 0 };
    expect(selectMenuKeyDown(open, "ArrowDown", 2)).toEqual({
      state: { open: true, highlighted: 1 },
      handled: true,
      focus: "item",
    });
    expect(selectMenuKeyDown({ open: true, highlighted: 1 }, "ArrowDown", 2)).toEqual({
      state: { open: true, highlighted: 0 },
      handled: true,
      focus: "item",
    });
    expect(selectMenuKeyDown(open, "ArrowUp", 2)).toEqual({
      state: { open: true, highlighted: 1 },
      handled: true,
      focus: "item",
    });
    expect(selectMenuKeyDown({ open: true, highlighted: 1 }, "ArrowUp", 2)).toEqual({
      state: { open: true, highlighted: 0 },
      handled: true,
      focus: "item",
    });
    expect(selectMenuKeyDown(open, "Home", 2).state.highlighted).toBe(0);
    expect(selectMenuKeyDown(open, "End", 2).state.highlighted).toBe(1);
  });

  it("selects the highlighted option with Enter or Space", () => {
    const state = { open: true, highlighted: 1 };
    expect(selectMenuKeyDown(state, "Enter", 2)).toEqual({
      state,
      handled: true,
      selectIndex: 1,
      focus: "trigger",
    });
    expect(selectMenuKeyDown(state, " ", 2)).toEqual({
      state,
      handled: true,
      selectIndex: 1,
      focus: "trigger",
    });
    expect(selectMenuKeyDown(state, "ArrowDown", 0)).toEqual({
      state,
      handled: false,
    });
  });

  it("closes only the menu on Escape and returns focus to the trigger", () => {
    expect(selectMenuKeyDown({ open: true, highlighted: 1 }, "Escape", 2)).toEqual({
      state: { open: false, highlighted: 1 },
      handled: true,
      focus: "trigger",
    });
  });

  it("leaves closed menus and unrelated keys untouched", () => {
    const closed = { open: false, highlighted: 0 };
    expect(selectMenuKeyDown(closed, "ArrowDown", 2)).toEqual({ state: closed, handled: false });
    expect(selectMenuKeyDown({ open: true, highlighted: 0 }, "Tab", 2).handled).toBe(false);
    expect(selectMenuKeyDown({ open: true, highlighted: 0 }, "x", 2).handled).toBe(false);
  });

  it("opens the menu from the trigger with arrow keys on the current option", () => {
    expect(
      selectMenuTriggerKeyDown({ open: false, highlighted: 0 }, "ArrowDown", 2, 1),
    ).toEqual({
      state: { open: true, highlighted: 1 },
      handled: true,
      focus: "item",
    });
    expect(
      selectMenuTriggerKeyDown({ open: false, highlighted: 0 }, "ArrowUp", 2, 1),
    ).toEqual({
      state: { open: true, highlighted: 1 },
      handled: true,
      focus: "item",
    });
    // Enter and Space on a closed trigger keep the native button click behavior
    expect(
      selectMenuTriggerKeyDown({ open: false, highlighted: 0 }, "Enter", 2, 1).handled,
    ).toBe(false);
    expect(
      selectMenuTriggerKeyDown({ open: false, highlighted: 0 }, " ", 2, 1).handled,
    ).toBe(false);
    // Escape on an open menu anchored to the trigger closes it, not the panel
    expect(
      selectMenuTriggerKeyDown({ open: true, highlighted: 1 }, "Escape", 2, 0),
    ).toEqual({
      state: { open: false, highlighted: 0 },
      handled: true,
      focus: "trigger",
    });
  });
});
