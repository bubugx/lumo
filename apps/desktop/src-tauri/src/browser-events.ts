// The host pulls these notifications from the main frame. Reporting must never
// navigate the document: doing so cancels redirects and pending page loads.
(() => {
  const pending = [];
  window.__lumoBrowserEvents = {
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
