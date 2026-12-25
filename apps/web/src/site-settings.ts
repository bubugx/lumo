// Rebuild with this enabled to restore the public publisher and team features.
export const publicPlatformFeatures = import.meta.env.VITE_LUMO_PUBLIC_PLATFORM_FEATURES === "true";

// The website catalog can be reopened independently of the developer console.
export const publicMarketplace = import.meta.env.VITE_LUMO_PUBLIC_MARKETPLACE === "true";

// The README can link to /sponsors while the site's navigation entry is hidden.
export const publicSponsorLink = import.meta.env.VITE_LUMO_PUBLIC_SPONSOR_LINK === "true";
