export const navigationItems = [
  { route: "dashboard" },
  { route: "accounts" },
  { route: "routing" },
  { route: "usage" },
  { route: "integration" },
  { route: "diagnostics" },
  { route: "settings" },
] as const;

export type AppRoute = (typeof navigationItems)[number]["route"];

const routes = new Set<string>(navigationItems.map(({ route }) => route));

export function readRouteFromHash(hash: string): AppRoute {
  const candidate = hash.replace(/^#\/?/, "").split(/[/?]/, 1)[0];
  return candidate && routes.has(candidate) ? (candidate as AppRoute) : "dashboard";
}

export function routeToHash(route: AppRoute): string {
  return `#/${route}`;
}
