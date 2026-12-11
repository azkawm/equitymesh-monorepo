// The dashboard is served under /app (https://kinko.projectdeadwood.my.id/app), next to the landing
// page on the same domain. next.config.ts sets it as Next's basePath: <Link>, the router and
// redirect() add it themselves, but plain fetch / EventSource URLs need withBase().
// The public API keeps its /api/* addresses: nginx maps them to /app/api/* (deploy/nginx).
export const BASE_PATH = "/app";

export const withBase = (path: string): string => `${BASE_PATH}${path}`;
