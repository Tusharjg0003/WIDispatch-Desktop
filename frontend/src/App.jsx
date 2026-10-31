import React, { Suspense, lazy } from "react";
import { Route, Routes } from "react-router-dom";
import { useAuth } from "./contexts/AuthContext";
import { useLayout } from "./contexts/LayoutContext";
import TopNavigationBar from "./components/TopNavigationBar";
import StatusBar from "./components/StatusBar";
import OutageNotificationToast from "./components/production/OutageNotificationToast";
import ErrorBoundary from "./components/ErrorBoundary";
import RouteLoading from "./components/RouteLoading";
import TabWindowHeader from "./windows/TabWindowHeader";
import AppDialogHost from "./components/dialog/AppDialogHost";
import { isTabWindow } from "./windows/tabWindows";
import "./App.css";

const HomePage = lazy(() => import("./pages/HomePage"));
const ProductionPage = lazy(() => import("./pages/ProductionPage"));
const DemandPage = lazy(() => import("./pages/DemandPage"));
const TransmissionPage = lazy(() => import("./pages/TransmissionPage"));
const EconomicsPage = lazy(() => import("./pages/EconomicsPage"));
const AssetRegistryPage = lazy(() => import("./pages/AssetRegistryPage"));
const NetworkBuilderPage = lazy(() => import("./pages/NetworkBuilderPage"));
const SimulationConfigPage = lazy(() => import("./pages/SimulationConfigPage"));
const NotFoundPage = lazy(() => import("./pages/NotFoundPage"));
const AuditLogsPage = lazy(() => import("./pages/AuditLogsPage"));
const LoginPage = lazy(() => import("./pages/LoginPage"));

// Nothing but the login page renders without a session: no navigation, toast or
// polling, and no page that could read stored data.
export default function App() {
  const { status } = useAuth();
  if (status === "authenticated") return <SignedInApp />;
  return (
    <ErrorBoundary>
      <Suspense fallback={<RouteLoading />}>
        {status === "loading" ? <RouteLoading /> : <LoginPage />}
      </Suspense>
    </ErrorBoundary>
  );
}

function SignedInApp() {
  const { toolbar, sidebar, sidebarVisible } = useLayout();

  return (
    <ErrorBoundary>
      {/* A tab taken out into its own window (windows/tabWindows.ts) shows just
          that tab: a slim header instead of the navigation, no tab strips. */}
      <div className={`app-shell${isTabWindow() ? " app-shell--tab-window" : ""}`}>
        {isTabWindow() ? <TabWindowHeader /> : <TopNavigationBar />}
        <OutageNotificationToast />

        {toolbar && <header className="app-toolbar">{toolbar}</header>}

        <div className="app-body">
          {sidebar.content && sidebarVisible && (
            <aside className="app-sidebar">
              {sidebar.title && <h2 className="app-sidebar-title">{sidebar.title}</h2>}
              {sidebar.content}
            </aside>
          )}

          <div className="app-content">
            <Suspense fallback={<RouteLoading />}>
              <Routes>
                <Route path="/" element={<HomePage />} />
                <Route path="/production" element={<ProductionPage />} />
                <Route path="/production/:plantId" element={<ProductionPage />} />
                <Route path="/demand" element={<DemandPage />} />
                <Route path="/demand/:cityGateId" element={<DemandPage />} />
                <Route path="/transmission" element={<TransmissionPage />} />
                <Route path="/transmission/pump-stations" element={<TransmissionPage />} />
                <Route path="/transmission/pump-stations/:pumpStationId" element={<TransmissionPage />} />
                <Route path="/transmission/systems" element={<TransmissionPage mode="systems" />} />
                <Route path="/transmission/systems/:systemId" element={<TransmissionPage mode="systems" />} />
                <Route path="/economics" element={<EconomicsPage />} />
                <Route path="/economics/:plantId" element={<EconomicsPage />} />
                <Route path="/network-builder" element={<NetworkBuilderPage />} />
                <Route path="/network-builder/:id" element={<NetworkBuilderPage />} />
                <Route path="/simulation-config" element={<SimulationConfigPage />} />
                <Route path="/simulation-config/:id" element={<SimulationConfigPage />} />
                <Route path="/asset-registry" element={<AssetRegistryPage mode="list" />} />
                <Route path="/asset-registry/create" element={<AssetRegistryPage mode="create" />} />
                <Route path="/asset-registry/edit/:id" element={<AssetRegistryPage mode="edit" />} />
                <Route path="/asset-registry/view/:id" element={<AssetRegistryPage mode="view" />} />
                <Route path="/audit-logs" element={<AuditLogsPage />} />
                <Route path="*" element={<NotFoundPage />} />
              </Routes>
            </Suspense>
          </div>
        </div>

        <StatusBar />
        <AppDialogHost />
      </div>
    </ErrorBoundary>
  );
}
