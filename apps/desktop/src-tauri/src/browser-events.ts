// The host pulls these notifications from the main frame. Reporting must never
// navigate the document: doing so cancels redirects and pending page loads.
(() => {
  const pending = [];
  window.__lumoBrowserEvents = {
    faviconUrls() {
      const icons = new Set<string>();
      const links = document.head?.querySelectorAll<HTMLLinkElement>('link[rel~="icon" i][href]');
      // When multiple declarations match, the last one takes precedence.
      for (const link of Array.from(links ?? []).reverse()) {
        if (icons.size === 3) break;
        if (!link.getAttribute("href")?.trim() || (link.media && !matchMedia(link.media).matches))
          continue;
        const url = link.href;
        if (url.length <= 16 * 1024) icons.add(url);
      }
      icons.add(new URL("/favicon.ico", location.href).href);
      return [...icons];
    },
    report(type, payload) {
      if (!["lumo-route", "lumo-pick", "lumo-cancel"].includes(type)) return;
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
      try {
        const text = JSON.stringify(payload);
        if (text.length > 30000) return;
        if (pending.length === 8) pending.shift();
        pending.push({ type, payload: JSON.parse(text) });
      } catch {
        /* A page cannot submit unserializable event data. */
      }
    },
    drain() {
      return pending.splice(0);
    },
  };
  addEventListener("pageshow", (event) => {
    if (event.persisted)
      window.__lumoBrowserEvents.report("lumo-route", {
        url: location.href,
        historyRestored: true,
      });
  });
})();
