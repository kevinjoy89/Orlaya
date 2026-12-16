// Client route table for the dashboard panel.
import { lazy, Suspense } from "react";
import { Routes, Route, Navigate, Outlet } from "react-router";
import DashboardLayout from "@/shared/components/layouts/DashboardLayout";

const EndpointPageClient = lazy(() => import("@/panel/pages/dashboard/endpoint/EndpointPageClient"));
const LiveLogClient = lazy(() => import("@/panel/pages/dashboard/live-log/LiveLogClient"));
const PxpipeClient = lazy(() => import("@/panel/pages/dashboard/pxpipe/PxpipeClient"));
const TokenOptimizerClient = lazy(() => import("@/panel/pages/dashboard/token-optimizer/TokenOptimizerClient"));
const LoginPage = lazy(() => import("@/panel/pages/login/page"));

const CombosPage = lazy(() => import("@/panel/pages/dashboard/combos/page"));
const ProfilePage = lazy(() => import("@/panel/pages/dashboard/profile/page"));
const ProvidersPage = lazy(() => import("@/panel/pages/dashboard/providers/page"));
const ProviderNewPage = lazy(() => import("@/panel/pages/dashboard/providers/new/page"));
const ProviderDetailPage = lazy(() => import("@/panel/pages/dashboard/providers/[id]/page"));
const QuotaQueryPage = lazy(() => import("@/panel/pages/dashboard/quota-query/page"));
const SpeedtestPage = lazy(() => import("@/panel/pages/dashboard/speedtest/page"));
const UsagePage = lazy(() => import("@/panel/pages/dashboard/usage/page"));

function DashboardFallback() {
  return (
    <div className="flex h-screen items-center justify-center">
      <div className="animate-pulse text-sm">Loading…</div>
    </div>
  );
}

export function PanelRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/dashboard" element={<DashboardLayout><Outlet /></DashboardLayout>}>
        <Route index element={<Suspense fallback={<DashboardFallback />}><EndpointPageClient /></Suspense>} />
        <Route path="combos" element={<Suspense fallback={<DashboardFallback />}><CombosPage /></Suspense>} />
        <Route path="endpoint" element={<Suspense fallback={<DashboardFallback />}><EndpointPageClient /></Suspense>} />
        <Route path="live-log" element={<Suspense fallback={<DashboardFallback />}><LiveLogClient /></Suspense>} />
        <Route path="profile" element={<Suspense fallback={<DashboardFallback />}><ProfilePage /></Suspense>} />
        <Route path="providers" element={<Suspense fallback={<DashboardFallback />}><ProvidersPage /></Suspense>} />
        <Route path="providers/new" element={<Suspense fallback={<DashboardFallback />}><ProviderNewPage /></Suspense>} />
        <Route path="providers/:id" element={<Suspense fallback={<DashboardFallback />}><ProviderDetailPage /></Suspense>} />
        <Route path="pxpipe" element={<Suspense fallback={<DashboardFallback />}><PxpipeClient /></Suspense>} />
        <Route path="quota-query" element={<Suspense fallback={<DashboardFallback />}><QuotaQueryPage /></Suspense>} />
        <Route path="speedtest" element={<Suspense fallback={<DashboardFallback />}><SpeedtestPage /></Suspense>} />
        <Route path="token-optimizer" element={<Suspense fallback={<DashboardFallback />}><TokenOptimizerClient /></Suspense>} />
        <Route path="usage" element={<Suspense fallback={<DashboardFallback />}><UsagePage /></Suspense>} />
      </Route>
      {/* Unmatched page paths: the gateway serves the panel shell for known
          page URLs and 404s everything else, so this only renders when the
          server decides it is a page URL the client does not know. */}
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  );
}
