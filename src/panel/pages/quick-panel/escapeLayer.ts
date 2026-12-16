// Escape layering for the quick panel
//
// Open transient menus register a handler here so the panel-level Escape
// listener closes the topmost menu first and collapses the panel only on the
// next Escape press

export interface EscapeLayer {
  /** Register a handler for the next Escape; returns an idempotent release */
  push(handler: () => void): () => void;
  /** Invoke and remove the topmost handler; true when one was consumed */
  consume(): boolean;
  size(): number;
}

/**
 * @return An isolated LIFO escape handler stack
 */
export function createEscapeLayer(): EscapeLayer {
  let nextId = 1;
  const handlers: Array<{ id: number; handler: () => void }> = [];
  return {
    push: (handler) => {
      const entry = { id: nextId++, handler };
      handlers.push(entry);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const index = handlers.findIndex((item) => item.id === entry.id);
        if (index >= 0) handlers.splice(index, 1);
      };
    },
    consume: () => {
      const top = handlers.pop();
      if (!top) return false;
      top.handler();
      return true;
    },
    size: () => handlers.length,
  };
}

/** Layer shared by the quick panel page and its dropdown menus */
export const quickPanelEscapeLayer = createEscapeLayer();
