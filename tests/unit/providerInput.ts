import { act } from "react";

/**
 * Enter text through the browser input event
 * @param input Editable control
 * @param value Simulated user input
 */
export function enter(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
