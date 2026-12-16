import { useState, useEffect } from "react";
import { useLocation } from "react-router";
import { useNotificationStore } from "@/store/notificationStore";
import Sidebar from "../Sidebar";
import Header from "../Header";

function getToastStyle(type) {
  if (type === "success") {
    return {
      wrapper: "border-success-border bg-success-soft text-success",
      icon: "check_circle",
    };
  }
  if (type === "error") {
    return {
      wrapper: "border-danger-border bg-danger-soft text-danger",
      icon: "error",
    };
  }
  if (type === "warning") {
    return {
      wrapper: "border-warning-border bg-warning-soft text-warning",
      icon: "warning",
    };
  }
  return {
    wrapper: "border-info-border bg-info-soft text-info",
    icon: "info",
  };
}

export default function DashboardLayout({ children }: any) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const pathname = useLocation().pathname;
  const notifications = useNotificationStore((state) => (state as any).notifications);
  const removeNotification = useNotificationStore((state) => (state as any).removeNotification);

  // Preload heavy usage charts in background when browser is idle
  useEffect(() => {
    const preload = () => {
      import("@/shared/components/UsageStats").catch(() => {});
      import("@/panel/pages/dashboard/usage/components/UsageChart").catch(() => {});
      import("@/panel/pages/dashboard/usage/components/ProviderBarChart").catch(() => {});
      import("@/panel/pages/dashboard/usage/components/TopModelsChart").catch(() => {});
    };
    if (typeof window !== "undefined") {
      if ("requestIdleCallback" in window) {
        const id = window.requestIdleCallback(preload, { timeout: 4000 });
        return () => window.cancelIdleCallback(id);
      }
      const timer = setTimeout(preload, 2500);
      return () => clearTimeout(timer);
    }
  }, []);

  return (
    <div className="flex h-screen w-full overflow-hidden bg-bg">
      <div className="fixed top-4 right-4 z-[80] flex w-[min(92vw,380px)] flex-col gap-2">
        {notifications.map((n) => {
          const style = getToastStyle(n.type);
          return (
            <div
              key={n.id}
              className={`rounded-lg border px-3 py-2 shadow-lg backdrop-blur-sm ${style.wrapper}`}
            >
              <div className={`flex gap-2 ${n.title ? "items-start" : "items-center"}`}>
                <span className="material-symbols-outlined inline-flex h-5 shrink-0 items-center justify-center text-[18px] leading-none">
                  {style.icon}
                </span>
                <div className="min-w-0 flex-1">
                  {n.title ? <p className="text-xs leading-5 font-semibold mb-0.5">{n.title}</p> : null}
                  <p className="text-xs leading-5 whitespace-pre-wrap break-words">{n.message}</p>
                </div>
                {n.dismissible ? (
                  <button
                    type="button"
                    onClick={() => removeNotification(n.id)}
                    className="inline-flex h-5 w-5 shrink-0 items-center justify-center text-current/70 hover:text-current"
                    aria-label="Dismiss notification"
                  >
                    <span className="material-symbols-outlined text-[16px] leading-none">close</span>
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      {/* Mobile sidebar overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/20 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar - Desktop */}
      <div className="hidden lg:flex">
        <Sidebar />
      </div>

      {/* Sidebar - Mobile */}
      <div
        className={`fixed inset-y-0 left-0 z-50 transform lg:hidden transition-transform duration-300 ease-in-out ${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <Sidebar onClose={() => setSidebarOpen(false)} />
      </div>

      {/* Main content */}
      <main className="flex flex-col flex-1 h-full min-w-0 relative transition-colors duration-300 isolate">
        <Header key={pathname} onMenuClick={() => setSidebarOpen(true)} />
        {/* Full-height split-scroll pages manage their own internal scroll containers */}
        <div
          className={`flex-1 custom-scrollbar ${
            pathname === "/dashboard/live-log" || pathname === "/dashboard/quota-query"
              ? "flex flex-col overflow-hidden"
              : "overflow-y-auto"
          } ${pathname === "/dashboard/quota-query" ? "" : "p-6 lg:p-10"}`}
        >
          <div
            className={
              pathname === "/dashboard/live-log" || pathname === "/dashboard/quota-query"
                ? "flex-1 w-full min-h-0 flex flex-col"
                : "max-w-7xl mx-auto"
            }
          >
            {children}
          </div>
        </div>
      </main>
    </div>
  );
}
