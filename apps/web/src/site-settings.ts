export const publicPlatformFeatures =
  (import.meta.env.VITE_LUMO_PUBLIC_PLATFORM_FEATURES ?? "true") === "true";

export const publicMarketplace =
  (import.meta.env.VITE_LUMO_PUBLIC_MARKETPLACE ?? "true") === "true";

export const publicSponsorLink =
  (import.meta.env.VITE_LUMO_PUBLIC_SPONSOR_LINK ?? "true") === "true";

export const adminUrl =
  import.meta.env.VITE_LUMO_ADMIN_URL ||
  (import.meta.env.DEV && ["localhost", "127.0.0.1"].includes(window.location.hostname)
    ? `${window.location.protocol}//${window.location.hostname}:1431/`
    : "/admin/");
