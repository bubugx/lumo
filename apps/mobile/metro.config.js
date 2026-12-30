const { getDefaultConfig } = require("expo/metro-config");
const config = getDefaultConfig(__dirname);
config.resolver.assetExts.push("txt");
config.resolver.resolveRequest = (context, name, platform) => {
  // Expo can reuse an entry chunk's URL even when its dependent chunk URLs change.
  const moduleName =
    name === "mermaid" && platform === "web"
      ? require.resolve("./assets/mermaid-runtime.mjs")
      : name;
  return context.resolveRequest(context, moduleName, platform);
};
module.exports = config;
