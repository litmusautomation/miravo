interface RoutePreloader {
  readonly test: (path: string) => boolean;
  readonly load: () => Promise<unknown>;
}

const ROUTE_PRELOADERS: readonly RoutePreloader[] = [
  { test: (path) => path === "/", load: () => import("@/pages/factory") },
  { test: (path) => path === "/catalog", load: () => import("@/pages/catalog") },
  { test: (path) => path === "/models", load: () => import("@/pages/models") },
  { test: (path) => path === "/events", load: () => import("@/pages/events") },
  { test: (path) => path === "/control", load: () => import("@/pages/control") },
  { test: (path) => path === "/tags", load: () => import("@/pages/tags") },
  { test: (path) => path === "/integrations", load: () => import("@/pages/integrations") },
  { test: (path) => path.startsWith("/asset/"), load: () => import("@/pages/asset-detail") },
  { test: (path) => path === "/login", load: () => import("@/pages/login") },
];

const loadedPaths = new Set<string>();

function extractPath(to: string): string | null {
  if (!to.startsWith("/")) return null;
  const q = to.indexOf("?");
  const h = to.indexOf("#");
  const cut = q === -1 ? (h === -1 ? to.length : h) : h === -1 ? q : Math.min(q, h);
  return to.slice(0, cut);
}

function preloadRoute(to: string): void {
  const path = extractPath(to);
  if (!path || loadedPaths.has(path)) return;
  const preloader = ROUTE_PRELOADERS.find((entry) => entry.test(path));
  if (!preloader) return;
  loadedPaths.add(path);
  void preloader.load().catch(() => {
    loadedPaths.delete(path);
  });
}

export { preloadRoute };
