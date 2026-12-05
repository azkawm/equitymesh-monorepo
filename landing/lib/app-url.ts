// Public URLs baked in at build time. NEXT_PUBLIC_ so client components (the navigation, the live
// panel) get the same value as the server HTML: Next inlines them, so set them before `npm run export`.
// A bad value fails the build instead of shipping a broken link.
function publicUrl(name: string, raw: string | undefined): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} is not a valid absolute URL: ${raw}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`${name} must be http(s): ${raw}`);
  return url.href;
}

// Where "Launch App" goes: the operator dashboard. Unset keeps every "Launch App" as "Coming soon".
export function resolveAppUrl(raw = process.env.NEXT_PUBLIC_APP_URL): string | null {
  return publicUrl("NEXT_PUBLIC_APP_URL", raw);
}

// The read-only EquityMesh API the live panel reads (docs/API.md). Defaults to the public deployment.
export const PUBLIC_API = "https://api-equitymesh.projectdeadwood.my.id";
export function resolveApiUrl(raw = process.env.NEXT_PUBLIC_API_URL): string {
  return (publicUrl("NEXT_PUBLIC_API_URL", raw) ?? PUBLIC_API).replace(/\/+$/, "");
}
