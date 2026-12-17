// Entry for the restricted quick panel window.
//
// Deliberately separate from main.tsx: it only pulls the tiny panel shell,
// BrandMark and the shared theme/i18n state, never the dashboard routes or the
// main-window IPC bridge.
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@/shared/components/ThemeProvider";
import { initRuntimeI18n } from "@/i18n/runtime";
import { QuickPanelPage } from "./pages/quick-panel/QuickPanelPage";
import "./pages/quick-panel/quick-panel.css";
import "./pages/quick-panel/quota/quota.css";
import "./pages/quick-panel/usage/usage.css";

const root = document.getElementById("root");

// Wait for the locale cookie lookup before the first render so the first
// paint already uses the application language.
initRuntimeI18n()
  .catch(() => {})
  .finally(() => {
    if (!root) return;
    createRoot(root).render(
      <ThemeProvider>
        <QuickPanelPage />
      </ThemeProvider>,
    );
  });
