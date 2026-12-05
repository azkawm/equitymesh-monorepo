// Where "Launch App" goes: the operator dashboard. NEXT_PUBLIC_ so the navigation (a client
// component) gets the same value; it is inlined at build time, so set it before `npm run export`.
// Unset keeps every "Launch App" as an inert "Coming soon" label.
export function resolveAppUrl(raw = process.env.NEXT_PUBLIC_APP_URL): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`NEXT_PUBLIC_APP_URL is not a valid absolute URL: ${raw}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`NEXT_PUBLIC_APP_URL must be http(s): ${raw}`);
  return url.href;
}
