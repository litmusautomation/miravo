import { type ComponentType, lazy, type ReactNode, ViewTransition } from "react";
import { Navigate, Route, useLocation } from "react-router-dom";
import { RouteErrorBoundary } from "@/components/route-error-boundary";
import { NAV_BACK, NAV_FORWARD } from "@/lib/transition-types";
import { CatalogPage } from "@/pages/catalog";
import { ControlPage } from "@/pages/control";
import { EventsPage } from "@/pages/events";
import { FactoryPage } from "@/pages/factory";
import { IntegrationsPage } from "@/pages/integrations";
import { ModelsPage } from "@/pages/models";
import { TagsPage } from "@/pages/tags";

const AssetDetailPage = lazy(async () => {
  const module = await import("@/pages/asset-detail");
  return { default: module.AssetDetailPage };
});

const FloorPage = lazy(async () => {
  const module = await import("@/floor/floor-page");
  return { default: module.FloorPage };
});

const NotFoundPage = lazy(async () => {
  const module = await import("@/pages/not-found");
  return { default: module.NotFoundPage };
});

/**
 * Wraps each page in a ViewTransition boundary.
 * - Lateral (sidebar) navigation: new page fades in; old stays put (no exit) to avoid opacity dip on dark bg.
 * - Hierarchical (Assets ↔ Asset Detail): directional slides driven by
 *   `addTransitionType('nav-forward' | 'nav-back')` at the call site.
 * Placed outside <Suspense> so it mounts on route match (not lazy-load resolve),
 * preventing enter from firing on hard refresh.
 * `default="none"` ensures no animation fires on Zustand/query updates.
 */
function PageTransition({ children }: { readonly children: ReactNode }) {
  return (
    <ViewTransition
      enter={{
        [NAV_FORWARD]: "slide-from-right",
        [NAV_BACK]: "slide-from-left",
        default: "fade-in",
      }}
      exit={{ [NAV_FORWARD]: "slide-to-left", [NAV_BACK]: "slide-to-right", default: "none" }}
      default="none"
    >
      {children}
    </ViewTransition>
  );
}

function AssetsRedirect() {
  const params = new URLSearchParams(useLocation().search);
  params.set("tab", "assets");
  return <Navigate to={`/?${params.toString()}`} replace />;
}

const AUTHENTICATED_ROUTE_ENTRIES: ReadonlyArray<{
  readonly path: string;
  readonly Page: ComponentType;
}> = [
  { path: "/", Page: FactoryPage },
  { path: "/assets", Page: AssetsRedirect },
  { path: "/catalog", Page: CatalogPage },
  { path: "/models", Page: ModelsPage },
  { path: "/events", Page: EventsPage },
  { path: "/control", Page: ControlPage },
  { path: "/tags", Page: TagsPage },
  { path: "/integrations", Page: IntegrationsPage },
  { path: "/asset/:id", Page: AssetDetailPage },
  { path: "/floor/:templateId", Page: FloorPage },
];

/**
 * Returns `<Route>` nodes wrapped in a Fragment for use inside `<Routes>`.
 * Do not wrap this output in a custom component — React Router only accepts
 * `<Route>` or `<React.Fragment>` as direct children of `<Routes>`.
 *
 * Called each `AppContent` render on purpose: avoids caching frozen element trees
 * at module scope (cleaner Vite HMR when page modules change). Cost is negligible.
 */
function buildAuthenticatedShellRoutes(): ReactNode {
  return (
    <>
      {AUTHENTICATED_ROUTE_ENTRIES.map(({ path, Page }) => (
        <Route
          key={path}
          path={path}
          element={
            <RouteErrorBoundary>
              <PageTransition>
                <Page />
              </PageTransition>
            </RouteErrorBoundary>
          }
        />
      ))}
      <Route
        key="*"
        path="*"
        element={
          <RouteErrorBoundary>
            <PageTransition>
              <NotFoundPage />
            </PageTransition>
          </RouteErrorBoundary>
        }
      />
    </>
  );
}

export { buildAuthenticatedShellRoutes };
