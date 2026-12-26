// Existing behavior fixtures assert the Chinese interface. Browser locale
// behavior is exercised separately with independent locales and storage.
const navigator = globalThis.navigator;
Object.defineProperties(navigator, {
  language: { value: "zh-CN", configurable: true },
  languages: { value: ["zh-CN"], configurable: true },
});
