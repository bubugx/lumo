// xterm creates its own theme and cursor-animation style elements. Give those
// elements the packaged page's nonce before insertion, without changing the
// global Document or weakening the application's CSP.
export function cspDocument(document: Document): Document {
  const nonce = document.querySelector<HTMLMetaElement>(
    'meta[name="lumo-plugin-style-nonce"]',
  )?.content;
  if (!nonce) return document;
  return new Proxy(document, {
    get(target, key) {
      if (key === "createElement")
        return (name: string, options?: ElementCreationOptions) => {
          const element = target.createElement(name, options);
          if (name.toLowerCase() === "style") element.setAttribute("nonce", nonce);
          return element;
        };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
