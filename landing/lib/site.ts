// Public origin of the deployed site. Set SITE_URL (e.g. https://equitymesh.xyz)
// at build time; on Vercel the production domain is picked up automatically.
// Unset means "no confirmed domain": no canonical tag and an empty sitemap,
// rather than URLs that point at localhost.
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
