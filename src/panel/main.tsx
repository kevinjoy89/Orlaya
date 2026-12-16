// Panel entry for the Vite-built console. Reuses the existing providers,
// i18n runtime and shell bridge; the router below maps the same page URLs.
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { ThemeProvider } from "@/shared/components/ThemeProvider";
import { RuntimeI18nProvider } from "@/i18n/RuntimeI18nProvider";
import ShellSettingsHost from "@/shared/components/ShellSettingsHost";
import { PanelRoutes } from "./routes";
import "@/panel/globals.css";

function PanelRoot() {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <RuntimeI18nProvider>
          <PanelRoutes />
          {/* Shell settings modal host: the desktop menu Cmd+, opens it even on
              the login page, so it lives above the routes like in the layout. */}
          <ShellSettingsHost />
        </RuntimeI18nProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}

createRoot(document.getElementById("root")).render(<PanelRoot />);
