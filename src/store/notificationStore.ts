/**
 * Notification Store — Zustand-based global toast notification system.
 * Centralized feedback for dashboard actions.
 */

import { create } from "zustand";
import { translate } from "@/i18n/runtime.js";

let idCounter = 0;

export const useNotificationStore = create((set, get) => ({
  notifications: [],

  addNotification: (notification) => {
    const id = ++idCounter;
    const rawMsg = notification.message;
    const rawTitle = notification.title;
    const message = typeof rawMsg === "string" ? translate(rawMsg) : rawMsg;
    const title = typeof rawTitle === "string" ? translate(rawTitle) : (rawTitle || null);
    const entry = {
      id,
      type: notification.type || "info",
      message,
      title,
      duration: notification.duration ?? 5000,
      dismissible: notification.dismissible ?? true,
      createdAt: Date.now(),
    };

    set((s) => ({ notifications: [...s.notifications, entry] }));

    // Auto-dismiss
    if (entry.duration > 0) {
      setTimeout(() => (get() as any).removeNotification(id), entry.duration);
    }

    return id;
  },

  removeNotification: (id) => {
    set((s) => ({ notifications: s.notifications.filter((n) => n.id !== id) }));
  },

  clearAll: () => set({ notifications: [] }),

  success: (message, title) => (get() as any).addNotification({ type: "success", message, title }),
  error: (message, title) => (get() as any).addNotification({ type: "error", message, title, duration: 8000 }),
  warning: (message, title) => (get() as any).addNotification({ type: "warning", message, title }),
  info: (message, title) => (get() as any).addNotification({ type: "info", message, title }),
}));

// Minimal typed facade for call sites that only need the toast helpers
export type NotificationToastApi = {
  success: (message: string, title?: string) => unknown;
  error: (message: string, title?: string) => unknown;
  warning: (message: string, title?: string) => unknown;
  info: (message: string, title?: string) => unknown;
};
