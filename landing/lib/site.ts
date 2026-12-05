// Public origin from SITE_URL at build time (Vercel's domain is automatic). Unset: no canonical
// tag and an empty sitemap, rather than localhost URLs.
function resolveSiteUrl(): URL | null {
  const raw = process.env.SITE_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : undefined);
  if (!raw) return null;
  try {
    return new URL(raw);
  } catch {
    throw new Error(`SITE_URL is not a valid absolute URL: ${raw}`);
  }
}

export const siteUrl = resolveSiteUrl();
